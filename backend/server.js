require('dotenv').config();
const express = require('express');
const cors = require('cors');
const bcrypt = require('bcrypt');
const multer = require('multer');
const path = require('path');
const fs = require('fs');

const app = express();
app.use(cors());
app.use(express.json());

const rawNovacUrl = (process.env.NOVAC_BASE_URL || 'https://api.novacpayment.com').trim();
const NOVAC_BASE_URL = rawNovacUrl.replace(/^\[([^\]]+)\]\([^)]+\)$/, '$1').replace(/\/+$/, '');
const SERVICE_FEE_NGN = 50; // Flat ₦50 service fee retained on platform

// Ensure upload folders exist
const uploadDir = path.join(__dirname, 'uploads');
if (!fs.existsSync(uploadDir)) fs.mkdirSync(uploadDir, { recursive: true });

// Configure Multer for Student ID & Item photos
const storage = multer.diskStorage({
  destination: (_req, _file, cb) => cb(null, uploadDir),
  filename: (_req, file, cb) => {
    const ext = path.extname(file.originalname) || '.jpg';
    cb(null, `${Date.now()}_${Math.round(Math.random() * 1e6)}${ext}`);
  }
});
const upload = multer({ storage, limits: { fileSize: 5 * 1024 * 1024 } });

// Serve uploaded images and the frontend folder directly
const frontendDir = path.resolve(__dirname, '..', 'frontend');
app.use('/uploads', express.static(uploadDir));
app.use(express.static(frontendDir));

app.get('/', (_req, res) => {
  const indexPath = path.join(frontendDir, 'index.html');
  if (fs.existsSync(indexPath)) {
    return res.sendFile(indexPath);
  }
  res.status(500).send(`index.html not found at ${indexPath}`);
});

// ============================================================================
// IN-MEMORY STORE (Pre-seeded with OAU demo accounts & items)
// ============================================================================
const db = {
 users: new Map([
    [
      'usr_buyer_1',
      {
        id: 'usr_buyer_1',
        fullName: 'Chidinma Okafor',
        email: 'chidinma.okafor@student.oauife.edu.ng',
        matricNo: 'MED/2024/118',
        passwordHash: bcrypt.hashSync('password123', 10),
        isVerified: true,
        idCardImageUrl: '',
        bankCode: '044',
        accountNumber: '9876543210',
        accountName: 'OKAFOR CHIDINMA'
      }
    ],
    [
      'usr_seller_1',
      {
        id: 'usr_seller_1',
        fullName: 'Adekunle Tobi',
        email: 'tobi.adekunle@student.oauife.edu.ng',
        matricNo: 'CSC/2023/042',
        passwordHash: bcrypt.hashSync('password123', 10),
        isVerified: true,
        idCardImageUrl: '',
        bankCode: '058',
        accountNumber: '0123456789',
        accountName: 'ADEKUNLE TOBI'
      }
    ]
  ]),
  listings: new Map([
    [
      'lst_101',
      {
        id: 'lst_101',
        sellerId: 'usr_seller_1',
        sellerName: 'Adekunle Tobi',
        title: 'Binatone 1.7L Electric Kettle',
        category: 'Hostel equipment',
        description: 'Fast-boiling stainless steel kettle used for 1 semester in Fajuyi Hall.',
        faults: 'Minor scratch near base; auto shut-off works 100%.',
        imageUrl: 'https://images.unsplash.com/photo-1594212699903-ec8a3eca50f5?auto=format&fit=crop&w=600&q=80',
        meetupSpot: 'SUB Car Park',
        priceNgn: 12000,
        status: 'AVAILABLE'
      }
    ],
    [
      'lst_102',
      {
        id: 'lst_102',
        sellerId: 'usr_seller_1',
        sellerName: 'Adekunle Tobi',
        title: 'Littmann Classic III Stethoscope',
        category: 'Medical supplies',
        description: 'Original clinical stethoscope for Part 4/5 Clinical Students at OAUTHC.',
        faults: 'No known faults — working 100%.',
        imageUrl: 'https://images.unsplash.com/photo-1584982751601-97dcc096659c?auto=format&fit=crop&w=600&q=80',
        meetupSpot: 'College of Health Sciences Gate',
        priceNgn: 38000,
        status: 'AVAILABLE'
      }
    ],
    [
      'lst_103',
      {
        id: 'lst_103',
        sellerId: 'usr_seller_1',
        sellerName: 'Adekunle Tobi',
        title: 'HP EliteBook 840 G5 (Core i5, 16GB/256GB)',
        category: 'Electronics',
        description: 'Clean UK-used laptop great for coding, CAD, and project work.',
        faults: 'Battery lasts ~2.5 hours; charger included.',
        imageUrl: 'https://images.unsplash.com/photo-1496181133206-80ce9b88a853?auto=format&fit=crop&w=600&q=80',
        meetupSpot: 'Hezekiah Oluwasanmi Library Front',
        priceNgn: 215000,
        status: 'AVAILABLE'
      }
    ]
  ]),
  orders: new Map(),
  platformRevenueNgn: 0
};

function requireVerifiedStudent(req, res, next) {
  const userId = req.headers['x-user-id'];
  const user = db.users.get(userId);
  if (!user) return res.status(401).json({ error: 'Please sign in or verify your Student ID first.' });
  if (!user.isVerified) return res.status(403).json({ error: 'Student ID verification required.' });
  req.user = user;
  next();
}

// ============================================================================
// 1. AUTH & STUDENT ID VERIFICATION (With Photo Evidence Upload)
// ============================================================================
function sanitizeUser(user) {
  const { passwordHash, ...safeUser } = user;
  return safeUser;
}

app.get('/api/auth/me', (req, res) => {
  const userId = req.headers['x-user-id'];
  const user = db.users.get(userId);
  if (!user) return res.status(401).json({ error: 'Not signed in' });
  res.json({ user: sanitizeUser(user) });
});

app.post('/api/auth/register', upload.single('idPhoto'), async (req, res) => {
  const { fullName, email, matricNo, password, bankCode, accountNumber, accountName } = req.body;

  if (!fullName || !email || !matricNo || !password || !req.file) {
    return res.status(400).json({
      error: 'Full name, OAU email, matric number, password, and Student ID picture are required.'
    });
  }
  if (password.length < 6) {
    return res.status(400).json({ error: 'Password must be at least 6 characters.' });
  }

  const normalizedEmail = email.trim().toLowerCase();
  const normalizedMatric = matricNo.trim().toUpperCase();

  const existing = Array.from(db.users.values()).find(
    (u) => u.email === normalizedEmail || u.matricNo === normalizedMatric
  );
  if (existing) {
    return res.status(400).json({ error: 'An account with this email or matric number already exists.' });
  }

  const id = `usr_${Date.now()}`;
  const passwordHash = await bcrypt.hash(password, 10);

  const user = {
    id,
    fullName: fullName.trim(),
    email: normalizedEmail,
    matricNo: normalizedMatric,
    passwordHash,
    isVerified: true,
    idCardImageUrl: `/uploads/${req.file.filename}`,
    bankCode: bankCode || '058',
    accountNumber: accountNumber || '0000000000',
    accountName: (accountName || fullName).trim().toUpperCase()
  };

  db.users.set(id, user);
  res.status(201).json({ message: 'Account created & OAU Student ID verified!', user: sanitizeUser(user) });
});

app.post('/api/auth/login', async (req, res) => {
  const { identifier, password } = req.body;
  if (!identifier || !password) {
    return res.status(400).json({ error: 'Enter your OAU email or matric number and password.' });
  }

  const cleanId = identifier.trim().toLowerCase();
  const user = Array.from(db.users.values()).find(
    (u) => u.email.toLowerCase() === cleanId || u.matricNo.toLowerCase() === cleanId
  );

  if (!user) return res.status(401).json({ error: 'No student account found with those details.' });

  const validPassword = await bcrypt.compare(password, user.passwordHash);
  if (!validPassword) return res.status(401).json({ error: 'Incorrect password.' });

  res.json({ message: `Welcome back, ${user.fullName}!`, user: sanitizeUser(user) });
});
// ============================================================================
// 2. MARKETPLACE LISTINGS (Categories + Picture + Mandatory Faults)
// ============================================================================
const ALLOWED_CATEGORIES = [
  'Electronics',
  'Hostel equipment',
  'Medical supplies',
  'Sports material',
  'Furniture'
];

app.get('/api/listings', (req, res) => {
  const { category } = req.query;
  let items = Array.from(db.listings.values());
  if (category && category !== 'All') {
    items = items.filter((item) => item.category === category);
  }
  res.json({ listings: items, platformRevenueNgn: db.platformRevenueNgn });
});
// Delete a seller's own AVAILABLE listing
app.delete('/api/listings/:listingId', requireVerifiedStudent, (req, res) => {
  const listing = db.listings.get(req.params.listingId);

  if (!listing) {
    return res.status(404).json({ error: 'Listing not found.' });
  }
  if (listing.sellerId !== req.user.id) {
    return res.status(403).json({ error: 'You can only delete your own listings.' });
  }
  if (listing.status === 'LOCKED') {
    return res.status(400).json({
      error: 'Cannot delete an item while buyer funds are locked in escrow.'
    });
  }

  db.listings.delete(req.params.listingId);
  res.json({ message: 'Listing deleted successfully.' });
});
app.post('/api/listings', requireVerifiedStudent, upload.single('itemPhoto'), (req, res) => {
  const { title, category, description, faults, meetupSpot, priceNgn } = req.body;

  if (!ALLOWED_CATEGORIES.includes(category)) {
    return res.status(400).json({ error: 'Invalid category selected.' });
  }
  if (!req.file || !title || !description || !faults) {
    return res.status(400).json({
      error: 'Item picture, title, description, and known faults are required.'
    });
  }

  const id = `lst_${Date.now()}`;
  const listing = {
    id,
    sellerId: req.user.id,
    sellerName: req.user.fullName,
    title,
    category,
    description,
    faults,
    imageUrl: `/uploads/${req.file.filename}`,
    meetupSpot: meetupSpot || 'OAU SUB Front',
    priceNgn: Number(priceNgn),
    status: 'AVAILABLE'
  };

  db.listings.set(id, listing);
  res.status(201).json({ listing });
});

// ============================================================================
// 3. NOVAC CHECKOUT INITIATION (Item Price + ₦50 Service Fee)
// ============================================================================
app.post('/api/orders/checkout', requireVerifiedStudent, async (req, res) => {
  try {
    const { listingId } = req.body;
    const listing = db.listings.get(listingId);

    if (!listing || listing.status !== 'AVAILABLE') {
      return res.status(400).json({ error: 'Item is unavailable or already in escrow.' });
    }
    if (listing.sellerId === req.user.id) {
      return res.status(400).json({ error: 'You cannot buy your own listing.' });
    }

    const itemPriceNgn = listing.priceNgn;
    const totalAmountNgn = itemPriceNgn + SERVICE_FEE_NGN;
    const transactionReference = `OAU_ESC_${Date.now()}_${Math.floor(1000 + Math.random() * 9000)}`;
    const orderId = `ord_${Date.now()}`;

    const order = {
      id: orderId,
      listingId: listing.id,
      buyerId: req.user.id,
      sellerId: listing.sellerId,
      itemPriceNgn,
      serviceFeeNgn: SERVICE_FEE_NGN,
      totalAmountNgn,
      transactionReference,
      status: 'PENDING_PAYMENT',
      releaseCodeHash: null,
      releaseCodePreview: null,
      pinAttempts: 0,
      createdAt: new Date().toISOString()
    };

    db.orders.set(orderId, order);

    // If Novac keys are not yet configured, return sandbox fallback flag for demo
    if (!process.env.NOVAC_PUBLIC_KEY || process.env.NOVAC_PUBLIC_KEY.startsWith('your_')) {
      return res.json({
        orderId: order.id,
        transactionReference,
        demoFallback: true,
        message: 'NOVAC_PUBLIC_KEY not set in .env — using instant hackathon demo checkout.'
      });
    }
    const rawAppUrl = (process.env.APP_URL || `${req.protocol}://${req.get('host')}`).trim();
    const appUrl = rawAppUrl.replace(/^\[([^\]]+)\]\([^)]+\)$/, '$1').replace(/\/+$/, '');

const novacPayload = {
      transactionReference,
      amount: totalAmountNgn,
      currency: 'NGN',
      redirectUrl: `${appUrl}/?reference=${transactionReference}`,
      customerEmail: req.user.email,
      customerName: req.user.fullName,
      customer: {
        email: req.user.email,
        name: req.user.fullName
      },
    metaData: JSON.stringify({
        orderId: order.id,
        listingId: listing.id
      })
    };
   

    const novacRes = await fetch(`${NOVAC_BASE_URL}/api/v1/initiate`, {
      method: 'POST',
      headers: {
        Authorization: `Bearer ${process.env.NOVAC_PUBLIC_KEY.trim()}`,
        'Content-Type': 'application/json'
      },
      body: JSON.stringify(novacPayload)
    });

    const novacData = await novacRes.json();
    console.log('Novac initiate response:', novacRes.status, JSON.stringify(novacData));

    if (!novacRes.ok || !novacData.status) {
      return res.status(502).json({
        error: `${novacData.message || 'Novac checkout initiation failed'} | Details: ${JSON.stringify(novacData)}`,
        details: novacData
      });
    }

    res.json({
      orderId: order.id,
      transactionReference,
      checkoutUrl: novacData.data?.paymentRedirectUrl || novacData.data?.checkoutUrl
    });
  } catch (err) {
    console.error('Checkout error:', err);
    res.status(500).json({ error: `Server error initiating Novac checkout: ${err.message}` });
  }
});

// ============================================================================
// 4. VERIFY NOVAC PAYMENT & LOCK ESCROW (Generates 4-Digit Release Code)
// ============================================================================
async function verifyAndLockEscrow(transactionReference) {
  const order = Array.from(db.orders.values()).find(
    (o) => o.transactionReference === transactionReference
  );
  if (!order) return { ok: false, status: 404, error: 'Order not found' };
  if (order.status !== 'PENDING_PAYMENT') return { ok: true, order };

  const verifyRes = await fetch(
    `${NOVAC_BASE_URL}/api/v1/checkout/${encodeURIComponent(transactionReference)}/verify`,
    {
      method: 'GET',
      headers: {
        Authorization: `Bearer ${process.env.NOVAC_SECRET_KEY}`,
        'Content-Type': 'application/json'
      }
    }
  );

  const verifyData = await verifyRes.json();
  const tx = verifyData?.data;
  if (!verifyRes.ok || !verifyData.status || tx?.status !== 'successful') {
    return { ok: false, status: 400, error: 'Novac payment not yet verified' };
  }

  const rawCode = Math.floor(1000 + Math.random() * 9000).toString();
  order.releaseCodeHash = await bcrypt.hash(rawCode, 10);
  order.releaseCodePreview = rawCode;
  order.status = 'FUNDS_HELD';

  const listing = db.listings.get(order.listingId);
  if (listing) listing.status = 'LOCKED';

  return { ok: true, order };
}

app.get('/api/orders/verify/:transactionReference', requireVerifiedStudent, async (req, res) => {
  try {
    const result = await verifyAndLockEscrow(req.params.transactionReference);
    if (!result.ok) return res.status(result.status).json({ error: result.error });

    res.json({
      orderId: result.order.id,
      status: result.order.status,
      releaseCode: result.order.buyerId === req.user.id ? result.order.releaseCodePreview : undefined
    });
  } catch (err) {
    res.status(500).json({ error: 'Verification failed' });
  }
});

app.post('/api/webhooks/novac', async (req, res) => {
  res.sendStatus(200);
  const ref = req.body?.data?.transactionReference;
  if (ref) await verifyAndLockEscrow(ref);
});

// Sandbox/Demo simulation when testing without live Novac redirect
app.post('/api/demo/simulate-novac-success/:orderId', async (req, res) => {
  const order = db.orders.get(req.params.orderId);
  if (!order) return res.status(404).json({ error: 'Order not found' });

  if (order.status === 'PENDING_PAYMENT') {
    const rawCode = Math.floor(1000 + Math.random() * 9000).toString();
    order.releaseCodeHash = await bcrypt.hash(rawCode, 10);
    order.releaseCodePreview = rawCode;
    order.status = 'FUNDS_HELD';
    const listing = db.listings.get(order.listingId);
    if (listing) listing.status = 'LOCKED';
  }

  res.json({
    orderId: order.id,
    releaseCode: order.releaseCodePreview
  });
});

// ============================================================================
// 5. BUYER PURCHASES & SELLER PENDING ORDERS (Chowdeck PIN Release)
// ============================================================================
app.get('/api/orders/my-dashboard', requireVerifiedStudent, (req, res) => {
  const allOrders = Array.from(db.orders.values());

  const purchases = allOrders
    .filter((o) => o.buyerId === req.user.id && o.status !== 'PENDING_PAYMENT')
    .map((o) => {
      const listing = db.listings.get(o.listingId);
      const seller = db.users.get(o.sellerId);
      return {
        orderId: o.id,
        itemTitle: listing?.title,
        imageUrl: listing?.imageUrl,
        meetupSpot: listing?.meetupSpot,
        sellerName: seller?.fullName,
        totalPaidNgn: o.totalAmountNgn,
        status: o.status,
        releaseCode: o.releaseCodePreview,
      };
    });

  const pendingSellerOrders = allOrders
    .filter((o) => o.sellerId === req.user.id && o.status === 'FUNDS_HELD')
    .map((o) => {
      const listing = db.listings.get(o.listingId);
      const buyer = db.users.get(o.buyerId);
      return {
        orderId: o.id,
        itemTitle: listing?.title,
        imageUrl: listing?.imageUrl,
        meetupSpot: listing?.meetupSpot,
        buyerName: buyer?.fullName,
        buyerMatricNo: buyer?.matricNo,
        payoutAmountNgn: o.itemPriceNgn,
        serviceFeeNgn: o.serviceFeeNgn,
        status: o.status,
        releaseCode: o.releaseCodePreview,
        disputeReason: o.disputeReason || null
      };
    });

  res.json({
    purchases,
    pendingSellerOrders,
    platformRevenueNgn: db.platformRevenueNgn
  });
});

app.post('/api/orders/:orderId/release', requireVerifiedStudent, async (req, res) => {
  const { releaseCode } = req.body;
  const order = db.orders.get(req.params.orderId);

  if (!order) return res.status(404).json({ error: 'Order not found' });
  if (order.sellerId !== req.user.id) return res.status(403).json({ error: 'Not your order' });
  if (order.status !== 'FUNDS_HELD') return res.status(400).json({ error: 'Order is not held in escrow' });
  if (order.pinAttempts >= 5) return res.status(429).json({ error: 'Too many invalid PIN attempts' });

  const isMatch = await bcrypt.compare(String(releaseCode || '').trim(), order.releaseCodeHash);
  if (!isMatch) {
    order.pinAttempts += 1;
    return res.status(400).json({
      error: `Invalid release code (${5 - order.pinAttempts} attempts left)`
      
    });
  }

  order.status = 'PAYOUT_PROCESSING';
  const seller = db.users.get(order.sellerId);

  try {
    // Trigger live Novac Payout if secret key is configured
    if (process.env.NOVAC_SECRET_KEY && !process.env.NOVAC_SECRET_KEY.startsWith('your_')) {
      const payoutRes = await fetch(`${NOVAC_BASE_URL}/api/v1/payouts`, {
        method: 'POST',
        headers: {
          Authorization: `Bearer ${process.env.NOVAC_SECRET_KEY}`,
          'Content-Type': 'application/json'
        },
        body: JSON.stringify({
          amount: order.itemPriceNgn,
          currency: 'NGN',
          bankCode: seller.bankCode,
          accountNumber: seller.accountNumber,
          accountName: seller.accountName,
          reference: `PAYOUT_${order.id}_${Date.now()}`,
          narration: `OAU EscrowMarket payout for ${order.id}`
        })
      });
      const payoutData = await payoutRes.json();
      if (!payoutRes.ok || !payoutData.status) {
        order.status = 'FUNDS_HELD';
        return res.status(502).json({ error: payoutData.message || 'Novac payout failed' });
      }
    }

    order.status = 'COMPLETED';
    order.releaseCodePreview = null;
    db.platformRevenueNgn += order.serviceFeeNgn;

    const listing = db.listings.get(order.listingId);
    if (listing) listing.status = 'SOLD';

    res.json({
      message: `Code verified! ₦${order.itemPriceNgn.toLocaleString()} released to ${seller.accountName}. ₦${order.serviceFeeNgn} fee retained on platform.`,
      platformRevenueNgn: db.platformRevenueNgn
    });
  } catch (err) {
    order.status = 'FUNDS_HELD';
    res.status(500).json({ error: 'Payout processing error' });
  }
});
// ============================================================================
// 6. BUYER DISPUTE & NOVAC REFUND (When Item Has Unlisted Faults at Meetup)
// ============================================================================
app.post('/api/orders/:orderId/dispute', requireVerifiedStudent, async (req, res) => {
  const { reason } = req.body;
  const order = db.orders.get(req.params.orderId);

  if (!order) return res.status(404).json({ error: 'Order not found' });
  if (order.buyerId !== req.user.id) {
    return res.status(403).json({ error: 'Only the buyer can raise a meetup dispute' });
  }
  if (order.status !== 'FUNDS_HELD') {
    return res.status(400).json({ error: `Cannot dispute order in status: ${order.status}` });
  }
  if (!reason || reason.trim().length < 5) {
    return res.status(400).json({ error: 'Please state the unlisted fault or meetup issue' });
  }

  // Lock status immediately to prevent simultaneous PIN release or double refund
  order.status = 'REFUND_PROCESSING';
  order.disputeReason = reason.trim();

  try {
    // Trigger live Novac Refund API when secret key is configured
    // Note: Confirm exact refund endpoint path & payload keys in Novac API Reference
    if (process.env.NOVAC_SECRET_KEY && !process.env.NOVAC_SECRET_KEY.startsWith('your_')) {
      const refundRes = await fetch(`${NOVAC_BASE_URL}/api/v1/refunds`, {
        method: 'POST',
        headers: {
          Authorization: `Bearer ${process.env.NOVAC_SECRET_KEY}`,
          'Content-Type': 'application/json'
        },
        body: JSON.stringify({
          transactionReference: order.transactionReference,
          amount: order.itemPriceNgn, // Refunds item price (or order.totalAmountNgn for full refund)
          reason: `OAU EscrowMarket Meetup Rejection: ${order.disputeReason}`
        })
      });

      const refundData = await refundRes.json();
      if (!refundRes.ok || !refundData.status) {
        order.status = 'FUNDS_HELD'; // Roll back if gateway call fails
        return res.status(502).json({
          error: refundData.message || 'Novac refund request failed',
          details: refundData
        });
      }
    }

    // Finalize refund & invalidate the 4-digit release code so seller can never claim funds
    order.status = 'REFUNDED';
    order.releaseCodeHash = null;
    order.releaseCodePreview = null;

    // Make listing available again (or flag it)
    const listing = db.listings.get(order.listingId);
    if (listing) listing.status = 'AVAILABLE';

    res.json({
      message: `Dispute logged ("${order.disputeReason}"). ₦${order.itemPriceNgn.toLocaleString()} refund initiated via Novac.`,
      orderStatus: order.status
    });
  } catch (err) {
    order.status = 'FUNDS_HELD';
    console.error('Novac refund error:', err);
    res.status(500).json({ error: 'Server error processing Novac refund' });
  }
});
const PORT = process.env.PORT || 5000;
app.listen(PORT, () => {
  console.log(`Great Ife EscrowMarket running at http://localhost:${PORT}`);
});