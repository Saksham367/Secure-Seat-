const dbPool = require('../config/db');
const seatLock = require('../services/seatLock');

const AI_TIMEOUT_MS = Number(process.env.AI_TIMEOUT_MS || 5000);
// Only for local demos without the Python service. Never enable in production:
// a random embedding would bind the ticket to nobody's face.
const ALLOW_FAKE_EMBEDDINGS = process.env.ALLOW_FAKE_EMBEDDINGS === 'true';

const toId = (v) => {
    const n = Number(v);
    return Number.isInteger(n) && n > 0 ? n : null;
};

// @desc    Lock a seat for checkout (default 10 minutes)
// @route   POST /api/bookings/lock-seat
// @access  Private
const lockSeat = async (req, res) => {
    const matchId = toId(req.body.matchId);
    const seatId = toId(req.body.seatId);
    const userId = req.user.id;
    if (!matchId || !seatId) {
        return res.status(400).json({ message: 'matchId and seatId must be positive integers.' });
    }

    try {
        // Cheap check first: a permanently booked seat never needs Redis.
        const sold = await dbPool.query(
            `SELECT 1 FROM Tickets
              WHERE match_id = $1 AND seat_id = $2 AND status IN ('Booked', 'verified')
              LIMIT 1`,
            [matchId, seatId]
        );
        if (sold.rowCount > 0) {
            return res.status(409).json({ message: 'Seat is already booked.' });
        }

        // Atomic SET NX PX: exactly one concurrent caller wins.
        const lock = await seatLock.acquire(matchId, seatId, userId);
        if (!lock.acquired) {
            return res.status(409).json({
                message: 'Seat is currently locked by another user. Try again in a few minutes.',
            });
        }
        return res.status(200).json({
            message: lock.resumed ? 'Seat lock resumed.' : 'Seat locked successfully.',
            lockExpiresIn: `${Math.ceil(lock.ttlMs / 1000)} seconds`,
            matchId,
            seatId,
        });
    } catch (error) {
        console.error('Error locking seat:', error);
        return res.status(500).json({ message: 'Internal server error during seat locking.' });
    }
};

// @desc    Release a seat the user locked but no longer wants
// @route   POST /api/bookings/release-seat
// @access  Private
const releaseSeat = async (req, res) => {
    const matchId = toId(req.body.matchId);
    const seatId = toId(req.body.seatId);
    if (!matchId || !seatId) {
        return res.status(400).json({ message: 'matchId and seatId must be positive integers.' });
    }
    try {
        const released = await seatLock.release(matchId, seatId, req.user.id);
        return res.status(released ? 200 : 404).json({
            message: released ? 'Seat released.' : 'You do not hold a lock on this seat.',
        });
    } catch (error) {
        console.error('Error releasing seat:', error);
        return res.status(500).json({ message: 'Internal server error during seat release.' });
    }
};

async function generateEmbedding(photoBase64) {
    if (!photoBase64) throw Object.assign(new Error('A face photo is required.'), { status: 400 });
    try {
        const response = await fetch(`${process.env.AI_SERVICE_URL}/generate-embedding`, {
            method: 'POST',
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify({ image_base64: photoBase64 }),
            signal: AbortSignal.timeout(AI_TIMEOUT_MS),
        });
        if (response.status === 400) {
            const body = await response.json().catch(() => ({}));
            throw Object.assign(new Error(body.detail || 'No face detected in the photo.'), { status: 400 });
        }
        if (!response.ok) throw new Error(`AI service returned ${response.status}`);
        const { embedding } = await response.json();
        if (!Array.isArray(embedding) || embedding.length !== 128) {
            throw new Error('AI service returned a malformed embedding');
        }
        return embedding;
    } catch (err) {
        if (err.status === 400) throw err;
        if (ALLOW_FAKE_EMBEDDINGS) {
            console.warn('AI service unavailable; using a placeholder embedding (ALLOW_FAKE_EMBEDDINGS=true)');
            return Array.from({ length: 128 }, () => Math.random() * 0.1);
        }
        throw Object.assign(new Error('Face verification service is unavailable. Please try again.'), {
            status: 503,
            cause: err,
        });
    }
}

// @desc    Confirm a booking: check lock + payment, bind face embedding, issue ticket
// @route   POST /api/bookings/confirm
// @access  Private
const confirmBooking = async (req, res) => {
    const matchId = toId(req.body.matchId);
    const seatId = toId(req.body.seatId);
    const paymentId = toId(req.body.paymentId);
    const { photoBase64 } = req.body;
    const userId = req.user.id;

    if (!matchId || !seatId) {
        return res.status(400).json({ message: 'matchId and seatId must be positive integers.' });
    }
    if (!paymentId) {
        return res.status(400).json({ message: 'Payment ID is required. Please complete payment first.' });
    }

    try {
        // 1. The user must still hold the checkout lock.
        if (!(await seatLock.isHeldBy(matchId, seatId, userId))) {
            return res.status(409).json({
                message: 'Booking time expired or lock invalid. Please lock the seat again.',
            });
        }

        // 2. The payment must be completed, belong to this user, and have been
        //    created for this exact match and seat.
        const payment = await dbPool.query(
            'SELECT status, amount, order_id FROM Payments WHERE id = $1 AND user_id = $2',
            [paymentId, userId]
        );
        if (payment.rowCount === 0) {
            return res.status(404).json({ message: 'Payment record not found.' });
        }
        const { status, amount, order_id: orderId } = payment.rows[0];
        if (status !== 'completed') {
            return res.status(402).json({ message: `Payment not completed. Current status: ${status}` });
        }
        if (!String(orderId).startsWith(`order_${matchId}_${seatId}_`)) {
            return res.status(400).json({ message: 'This payment was made for a different seat.' });
        }

        // 3. Turn the checkout photo into a 128-d SFace embedding.
        const embedding = await generateEmbedding(photoBase64);

        // 4. Issue the ticket. The partial unique indexes on (match_id, seat_id)
        //    and on payment_id are the final guard: even if a lock expired at
        //    the worst moment, the database refuses a second active ticket for
        //    the seat or a second ticket for the same payment.
        let ticket;
        try {
            const result = await dbPool.query(
                `INSERT INTO Tickets (user_id, match_id, seat_id, payment_id, status, face_embedding, ticket_price)
                 VALUES ($1, $2, $3, $4, 'Booked', $5::vector, $6)
                 RETURNING id, user_id, match_id, seat_id, payment_id, status, ticket_price, created_at`,
                [userId, matchId, seatId, paymentId, `[${embedding.join(',')}]`, amount]
            );
            ticket = result.rows[0];
        } catch (dbError) {
            if (dbError.code === '23505') {
                return res.status(409).json({ message: 'This seat or payment is already used by another ticket.' });
            }
            throw dbError;
        }

        // 5. Release the lock (owner-checked).
        await seatLock.release(matchId, seatId, userId);

        return res.status(201).json({ message: 'Ticket booked successfully with biometric lock!', ticket });
    } catch (error) {
        if (error.status) {
            return res.status(error.status).json({ message: error.message });
        }
        console.error('Checkout error:', error);
        return res.status(500).json({ message: 'Checkout failed.' });
    }
};

// @desc    Get logged in user's tickets (for the "My Tickets" page)
// @route   GET /api/bookings/my-tickets
// @access  Private
const getMyTickets = async (req, res) => {
    const userId = req.user.id;
    try {
        const tickets = await dbPool.query(
            `SELECT t.id as ticket_id, t.status, t.created_at, t.ticket_price,
                    s.row_id, s.seat_number,
                    b.name as block_name,
                    st.name as stand_name, st.tier as tier_name,
                    m.team_a, m.team_b, m.date as match_date,
                    stadium.name as stadium_name
               FROM Tickets t
               JOIN Seats s ON t.seat_id = s.id
               JOIN Blocks b ON s.block_id = b.id
               JOIN Stands st ON s.stand_id = st.id
               JOIN Matches m ON t.match_id = m.id
               JOIN Stadiums stadium ON m.stadium_id = stadium.id
              WHERE t.user_id = $1
              ORDER BY m.date ASC`,
            [userId]
        );
        return res.status(200).json(tickets.rows);
    } catch (error) {
        console.error('Failed to fetch tickets:', error);
        return res.status(500).json({ message: 'Failed to fetch tickets' });
    }
};

module.exports = { lockSeat, releaseSeat, confirmBooking, getMyTickets };
