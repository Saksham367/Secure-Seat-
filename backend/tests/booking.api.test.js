const request = require('supertest');
const app = require('../src/app');
const { resetDatabase, tokenFor, closeConnections, dbPool, redisClient } = require('./helpers/fixtures');
const { startFakeAiService } = require('./helpers/fakeAiService');

let ai;
beforeAll(async () => {
    ai = await startFakeAiService();
});
beforeEach(() => resetDatabase({ seats: 20, users: 600, basePrice: 1000 }));
afterAll(async () => {
    ai.close();
    await closeConnections();
});

const auth = (userId, role) => ({ Authorization: `Bearer ${tokenFor(userId, role)}` });

// Runs the whole happy path for one user and returns the ticket response.
async function buySeat(userId, seatId, { photo = 'face.jpg' } = {}) {
    const lock = await request(app).post('/api/bookings/lock-seat').set(auth(userId)).send({ matchId: 1, seatId });
    expect(lock.status).toBe(200);
    const quote = await request(app).get(`/api/matches/1/seat-price/${seatId}`);
    const order = await request(app).post('/api/payments/create-order').set(auth(userId))
        .send({ matchId: 1, seatId, amount: quote.body.price });
    expect(order.status).toBe(200);
    const paid = await request(app).post('/api/payments/verify-payment').set(auth(userId))
        .send({ orderId: order.body.orderId, paymentId: `pay_${userId}_${seatId}`, cardName: 'A', cardNumber: '4111 1111 1111 1111', cvv: '123' });
    expect(paid.status).toBe(200);
    const confirm = await request(app).post('/api/bookings/confirm').set(auth(userId))
        .send({ matchId: 1, seatId, paymentId: paid.body.paymentId, photoBase64: photo });
    return { confirm, paymentId: paid.body.paymentId };
}

test('500 users racing for one seat: exactly one gets it, the rest get 409', async () => {
    const responses = await Promise.all(
        Array.from({ length: 500 }, (_, i) =>
            request(app).post('/api/bookings/lock-seat').set(auth(i + 1)).send({ matchId: 1, seatId: 5 })
        )
    );
    const codes = responses.map((r) => r.status);
    expect(codes.filter((c) => c === 200)).toHaveLength(1);
    expect(codes.filter((c) => c === 409)).toHaveLength(499);
});

test('full checkout issues a ticket and the seat can no longer be locked', async () => {
    const { confirm } = await buySeat(1, 3);
    expect(confirm.status).toBe(201);
    expect(confirm.body.ticket).toMatchObject({ user_id: 1, seat_id: 3, status: 'Booked' });
    expect(await redisClient.get('seat_lock:1:3')).toBeNull(); // lock released

    const again = await request(app).post('/api/bookings/lock-seat').set(auth(2)).send({ matchId: 1, seatId: 3 });
    expect(again.status).toBe(409);
});

test('confirm fails without holding the lock', async () => {
    const res = await request(app).post('/api/bookings/confirm').set(auth(1))
        .send({ matchId: 1, seatId: 4, paymentId: 1, photoBase64: 'x' });
    expect(res.status).toBe(409);
});

test('one payment cannot be reused for a second seat', async () => {
    const { confirm, paymentId } = await buySeat(1, 6);
    expect(confirm.status).toBe(201);
    await request(app).post('/api/bookings/lock-seat').set(auth(1)).send({ matchId: 1, seatId: 7 });
    const reuse = await request(app).post('/api/bookings/confirm').set(auth(1))
        .send({ matchId: 1, seatId: 7, paymentId, photoBase64: 'face.jpg' });
    expect(reuse.status).toBe(400);
});

test("a user cannot confirm with someone else's payment", async () => {
    const { paymentId } = await buySeat(1, 8);
    await request(app).post('/api/bookings/lock-seat').set(auth(2)).send({ matchId: 1, seatId: 9 });
    const res = await request(app).post('/api/bookings/confirm').set(auth(2))
        .send({ matchId: 1, seatId: 9, paymentId, photoBase64: 'face.jpg' });
    expect(res.status).toBe(404);
});

test('checkout is rejected when no face is detected', async () => {
    const { confirm } = await buySeat(3, 10, { photo: 'no-face' });
    expect(confirm.status).toBe(400);
});

test('the database refuses a second active ticket for a seat even if two inserts race', async () => {
    const attempts = await Promise.allSettled(
        Array.from({ length: 50 }, (_, i) =>
            dbPool.query(`INSERT INTO Tickets (user_id, match_id, seat_id, status) VALUES ($1, 1, 11, 'Booked')`, [i + 1])
        )
    );
    expect(attempts.filter((a) => a.status === 'fulfilled')).toHaveLength(1);
    expect(attempts.filter((a) => a.status === 'rejected').every((a) => a.reason.code === '23505')).toBe(true);
});

test('tampered price is rejected', async () => {
    await request(app).post('/api/bookings/lock-seat').set(auth(1)).send({ matchId: 1, seatId: 12 });
    const res = await request(app).post('/api/payments/create-order').set(auth(1))
        .send({ matchId: 1, seatId: 12, amount: 1 });
    expect(res.status).toBe(409);
    expect(res.body.expectedPrice).toBe(1000);
});

test('price surges as the stand fills up', async () => {
    const quote = async () => (await request(app).get('/api/matches/1/seat-price/20')).body;
    expect((await quote()).price).toBe(1000); // empty stand

    // Sell 15 of 20 seats (75% occupancy): surge = 1 + (0.75-0.5)/0.5 * 0.5 = 1.25
    await dbPool.query(
        `INSERT INTO Tickets (user_id, match_id, seat_id, status)
         SELECT g, 1, g, 'Booked' FROM generate_series(1, 15) g`
    );
    const q = await quote();
    expect(q.occupancy).toBeCloseTo(0.75);
    expect(q.price).toBe(1250);
});

test('only Security/Admin can read biometric ticket data', async () => {
    const { confirm } = await buySeat(1, 2);
    const ticketId = confirm.body.ticket.id;
    const asUser = await request(app).get(`/api/security/ticket/${ticketId}`).set(auth(1));
    expect(asUser.status).toBe(403);
    const gate = await dbPool.query(`SELECT id FROM Users WHERE role = 'Security'`);
    const asGate = await request(app).get(`/api/security/ticket/${ticketId}`).set(auth(gate.rows[0].id, 'Security'));
    expect(asGate.status).toBe(200);
    expect(asGate.body.face_embedding).toBeTruthy();
});

test('card numbers are stored as last four digits only and CVV is never stored', async () => {
    await buySeat(4, 13);
    const { rows } = await dbPool.query('SELECT * FROM Bank');
    expect(rows[0].card_number).toBe('1111');
    expect(Object.keys(rows[0])).not.toContain('cvv');
});
