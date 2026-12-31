const pool    = require("../database/db");
const Razorpay = require("razorpay");
const crypto  = require("crypto");

const razorpay = new Razorpay({
  key_id:     process.env.RAZORPAY_KEY_ID,
  key_secret: process.env.RAZORPAY_KEY_SECRET,
});

// ─── Helper: generate booking ref ─────────────────────────
function genBookingRef() {
  return "FAN-2026-" + Math.random().toString(36).toUpperCase().substr(2, 8);
}

// ══════════════════════════════════════════════════════════
// GET /booking/seats?matchId=1
// Returns all seats with their live status for this match
// ══════════════════════════════════════════════════════════
async function getSeats(req, res) {
  const { matchId } = req.query;
  if (!matchId) return res.status(400).json({ error: "matchId required" });

  try {
    // Auto-expire held seats before returning — so frontend always sees fresh state
    await pool.query(`
      UPDATE seats
      SET status = 'available', held_by = NULL, held_until = NULL
      WHERE status = 'held' AND held_until < NOW()
    `);

    const result = await pool.query(`
      SELECT
        s.id,
        s.seat_number,
        s.status,
        s.held_until,
        -- If held by THIS user treat as available so they can re-select
        CASE
          WHEN s.held_by = $2 THEN 'available'
          ELSE s.status
        END AS display_status
      FROM seats s
      WHERE s.match_id = $1
      ORDER BY s.seat_number
    `, [matchId, req.user.id]);

    res.json({ seats: result.rows });
  } catch (err) {
    console.error("getSeats error:", err);
    res.status(500).json({ error: "Failed to fetch seats" });
  }
}

// ══════════════════════════════════════════════════════════
// POST /booking/seat/hold
// Body: { seatNumbers: ["122","123"], matchId: 1 }
// Locks seats for 5 minutes for this user
// ══════════════════════════════════════════════════════════
async function holdSeat(req, res) {
  const { seatNumbers, matchId } = req.body;

  if (!seatNumbers || !Array.isArray(seatNumbers) || seatNumbers.length === 0) {
    return res.status(400).json({ error: "seatNumbers array required" });
  }
  if (seatNumbers.length > 2) {
    return res.status(400).json({ error: "Maximum 2 seats per booking" });
  }
  if (!matchId) {
    return res.status(400).json({ error: "matchId required" });
  }

  const client = await pool.connect();
  try {
    await client.query("BEGIN");

    // Expire any stale holds first
    await client.query(`
      UPDATE seats
      SET status = 'available', held_by = NULL, held_until = NULL
      WHERE status = 'held' AND held_until < NOW()
    `);

    // Lock rows to prevent race condition
    const seatCheck = await client.query(`
      SELECT id, seat_number, status, held_by
      FROM seats
      WHERE match_id = $1
        AND seat_number = ANY($2::text[])
      FOR UPDATE
    `, [matchId, seatNumbers]);

    if (seatCheck.rows.length !== seatNumbers.length) {
      await client.query("ROLLBACK");
      return res.status(404).json({ error: "One or more seats not found" });
    }

    // Check each seat is free
    for (const seat of seatCheck.rows) {
      if (seat.status === "booked") {
        await client.query("ROLLBACK");
        return res.status(409).json({
          error: `Section ${seat.seat_number} is already booked`,
          conflict: seat.seat_number,
        });
      }
      if (seat.status === "held" && seat.held_by !== req.user.id) {
        await client.query("ROLLBACK");
        return res.status(409).json({
          error: `Section ${seat.seat_number} is temporarily held by another user`,
          conflict: seat.seat_number,
        });
      }
    }

    // Hold for 5 minutes
    const holdUntil = new Date(Date.now() + 5 * 60 * 1000);

    await client.query(`
      UPDATE seats
      SET status     = 'held',
          held_by    = $1,
          held_until = $2
      WHERE match_id = $3
        AND seat_number = ANY($4::text[])
    `, [req.user.id, holdUntil, matchId, seatNumbers]);

    await client.query("COMMIT");

    res.json({
      success:   true,
      heldUntil: holdUntil,
      message:   `${seatNumbers.length} seat(s) held for 5 minutes`,
    });

  } catch (err) {
    await client.query("ROLLBACK");
    console.error("holdSeat error:", err);
    res.status(500).json({ error: "Failed to hold seats" });
  } finally {
    client.release();
  }
}

// ══════════════════════════════════════════════════════════
// POST /booking/payment/create
// Body: { seatNumbers: ["122","123"], matchId: 1 }
// Creates Razorpay order — only if seats are held by this user
// ══════════════════════════════════════════════════════════
async function createOrder(req, res) {
  const { seatNumbers, matchId } = req.body;

  if (!seatNumbers || !matchId) {
    return res.status(400).json({ error: "seatNumbers and matchId required" });
  }

  try {
    // Verify seats are still held by this user
    const check = await pool.query(`
      SELECT id, seat_number, status, held_by, held_until
      FROM seats
      WHERE match_id     = $1
        AND seat_number  = ANY($2::text[])
    `, [matchId, seatNumbers]);

    for (const seat of check.rows) {
      if (seat.status !== "held" || seat.held_by !== req.user.id) {
        return res.status(409).json({
          error: `Section ${seat.seat_number} is no longer held. Please reselect.`,
          conflict: seat.seat_number,
        });
      }
      if (new Date(seat.held_until) < new Date()) {
        return res.status(409).json({
          error: `Your hold on Section ${seat.seat_number} has expired. Please reselect.`,
          conflict: seat.seat_number,
        });
      }
    }

    // Get price from section
    const sectionRes = await pool.query(`
      SELECT price FROM sections WHERE match_id = $1 LIMIT 1
    `, [matchId]);

    if (sectionRes.rows.length === 0) {
      return res.status(404).json({ error: "Section not found for this match" });
    }

    const pricePerSeat = parseFloat(sectionRes.rows[0].price);
    const totalAmount  = pricePerSeat * seatNumbers.length;
    const amountPaise  = Math.round(totalAmount * 100); // Razorpay uses paise

    const order = await razorpay.orders.create({
      amount:   amountPaise,
      currency: "INR",
      notes: {
        matchId:     String(matchId),
        seatNumbers: seatNumbers.join(","),
        userId:      String(req.user.id),
      },
    });

    res.json({
      orderId:  order.id,
      amount:   amountPaise,
      currency: "INR",
      keyId:    process.env.RAZORPAY_KEY_ID,
    });

  } catch (err) {
    console.error("createOrder error:", err);
    res.status(500).json({ error: "Failed to create payment order" });
  }
}

// ══════════════════════════════════════════════════════════
// POST /booking/payment/verify
// Body: { razorpay_order_id, razorpay_payment_id,
//         razorpay_signature, seatNumbers, matchId }
// Verifies signature → books seats in one transaction
// ══════════════════════════════════════════════════════════
async function verifyPayment(req, res) {
  const {
    razorpay_order_id,
    razorpay_payment_id,
    razorpay_signature,
    seatNumbers,
    matchId,
  } = req.body;

  // 1. Verify Razorpay signature — NEVER trust frontend
  const body      = razorpay_order_id + "|" + razorpay_payment_id;
  const expected  = crypto
    .createHmac("sha256", process.env.RAZORPAY_KEY_SECRET)
    .update(body)
    .digest("hex");

  if (expected !== razorpay_signature) {
    return res.status(400).json({ error: "Payment verification failed — invalid signature" });
  }

  const client = await pool.connect();
  try {
    await client.query("BEGIN");

    // 2. Get section id and price
    const sectionRes = await client.query(`
      SELECT id, price FROM sections WHERE match_id = $1 LIMIT 1
    `, [matchId]);
    const sectionId    = sectionRes.rows[0].id;
    const pricePerSeat = parseFloat(sectionRes.rows[0].price);
    const totalAmount  = pricePerSeat * seatNumbers.length;

    // 3. Verify seats still held by this user (FOR UPDATE = row lock)
    const seatRes = await client.query(`
      SELECT id, seat_number, status, held_by
      FROM seats
      WHERE match_id    = $1
        AND seat_number = ANY($2::text[])
      FOR UPDATE
    `, [matchId, seatNumbers]);

    for (const seat of seatRes.rows) {
      if (seat.status === "booked") {
        await client.query("ROLLBACK");
        return res.status(409).json({ error: `Section ${seat.seat_number} was already booked` });
      }
      if (seat.held_by !== req.user.id) {
        await client.query("ROLLBACK");
        return res.status(409).json({ error: `Section ${seat.seat_number} hold mismatch` });
      }
    }

    const bookingRefs = [];

    // 4. For each seat: mark booked + create booking + create payment — all in one transaction
    for (const seat of seatRes.rows) {
      // Mark seat as booked
      await client.query(`
        UPDATE seats
        SET status     = 'booked',
            held_by    = NULL,
            held_until = NULL
        WHERE id = $1
      `, [seat.id]);

      // Insert booking
      const bookingRef = genBookingRef();
      const bookingRes = await client.query(`
        INSERT INTO bookings
          (user_id, match_id, section_id, seat_id, booking_ref, total_amount)
        VALUES ($1, $2, $3, $4, $5, $6)
        RETURNING id
      `, [req.user.id, matchId, sectionId, seat.id, bookingRef, pricePerSeat]);

      const bookingId = bookingRes.rows[0].id;

      // Insert payment record
      await client.query(`
        INSERT INTO payments
          (booking_id, user_id, razorpay_order_id, razorpay_payment_id,
           razorpay_signature, amount, status)
        VALUES ($1, $2, $3, $4, $5, $6, 'success')
      `, [bookingId, req.user.id, razorpay_order_id, razorpay_payment_id,
          razorpay_signature, pricePerSeat]);

      bookingRefs.push(bookingRef);
    }

    await client.query("COMMIT");

    res.json({
      success:     true,
      bookingRefs,
      totalAmount,
      message:     "Booking confirmed!",
    });

  } catch (err) {
    await client.query("ROLLBACK");
    console.error("verifyPayment error:", err);
    res.status(500).json({ error: "Booking failed — please contact support" });
  } finally {
    client.release();
  }
}

// ══════════════════════════════════════════════════════════
// GET /booking/my
// Returns all bookings for the logged-in user
// ══════════════════════════════════════════════════════════
async function getBookings(req, res) {
  try {
    const result = await pool.query(`
      SELECT
        b.booking_ref,
        b.total_amount,
        b.booked_at,
        b.status,
        s.seat_number  AS section,
        m.team1,
        m.team2,
        m.match_date,
        m.venue,
        m.city,
        sec.name       AS category
      FROM bookings b
      JOIN seats    s   ON s.id   = b.seat_id
      JOIN matches  m   ON m.id   = b.match_id
      JOIN sections sec ON sec.id = b.section_id
      WHERE b.user_id = $1
      ORDER BY b.booked_at DESC
    `, [req.user.id]);

    res.json({ bookings: result.rows });
  } catch (err) {
    console.error("getBookings error:", err);
    res.status(500).json({ error: "Failed to fetch bookings" });
  }
}

module.exports = { getSeats, holdSeat, createOrder, verifyPayment, getBookings };