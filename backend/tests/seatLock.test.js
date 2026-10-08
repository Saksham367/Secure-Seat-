const seatLock = require('../src/services/seatLock');
const { resetDatabase, closeConnections, redisClient } = require('./helpers/fixtures');

beforeAll(() => resetDatabase({ seats: 5, users: 5 }));
beforeEach(() => redisClient.flushDb());
afterAll(closeConnections);

test('exactly one of 1,000 concurrent acquirers wins the same seat', async () => {
    const results = await Promise.all(
        Array.from({ length: 1000 }, (_, i) => seatLock.acquire(1, 1, i + 1))
    );
    expect(results.filter((r) => r.acquired)).toHaveLength(1);
});

test('the owner can resume its own lock', async () => {
    await seatLock.acquire(1, 2, 7);
    const again = await seatLock.acquire(1, 2, 7);
    expect(again).toMatchObject({ acquired: true, resumed: true });
});

test('only the owner can release or extend', async () => {
    await seatLock.acquire(1, 3, 1);
    expect(await seatLock.release(1, 3, 2)).toBe(false);
    expect(await seatLock.extend(1, 3, 2, 60000)).toBe(false);
    expect(await seatLock.isHeldBy(1, 3, 1)).toBe(true);
    expect(await seatLock.extend(1, 3, 1, 60000)).toBe(true);
    expect(await seatLock.release(1, 3, 1)).toBe(true);
    expect(await seatLock.isHeldBy(1, 3, 1)).toBe(false);
});

test('a stale owner cannot release a lock that expired and was re-acquired', async () => {
    await seatLock.acquire(1, 4, 1, 50);
    await new Promise((r) => setTimeout(r, 120)); // user 1's lock expires
    expect((await seatLock.acquire(1, 4, 2)).acquired).toBe(true);
    expect(await seatLock.release(1, 4, 1)).toBe(false); // must not delete user 2's lock
    expect(await seatLock.isHeldBy(1, 4, 2)).toBe(true);
});
