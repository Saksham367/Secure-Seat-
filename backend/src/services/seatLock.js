// Seat locks held in Redis during checkout.
//
// Acquire uses SET key owner NX PX ttl, a single atomic command, so when
// thousands of users click the same seat at once exactly one wins. Release
// and extend are Lua scripts that compare the owner before acting, so a user
// whose lock expired can never delete or extend a lock that now belongs to
// someone else (the classic "unlock someone else's lock" race).
const { redisClient } = require('../config/redisClient');

const DEFAULT_TTL_MS = Number(process.env.SEAT_LOCK_TTL_MS || 10 * 60 * 1000);

const RELEASE_IF_OWNER = `
if redis.call('GET', KEYS[1]) == ARGV[1] then
  return redis.call('DEL', KEYS[1])
end
return 0`;

const EXTEND_IF_OWNER = `
if redis.call('GET', KEYS[1]) == ARGV[1] then
  return redis.call('PEXPIRE', KEYS[1], ARGV[2])
end
return 0`;

const lockKey = (matchId, seatId) => `seat_lock:${matchId}:${seatId}`;

/**
 * Tries to lock a seat for a user.
 * @returns {Promise<{acquired: boolean, resumed: boolean, ttlMs: number}>}
 *   acquired: this call (or an earlier one by the same user) holds the lock
 *   resumed:  the user already held it (e.g. page refresh); TTL is unchanged
 */
async function acquire(matchId, seatId, ownerId, ttlMs = DEFAULT_TTL_MS) {
    const key = lockKey(matchId, seatId);
    const owner = String(ownerId);
    const ok = await redisClient.set(key, owner, { NX: true, PX: ttlMs });
    if (ok) return { acquired: true, resumed: false, ttlMs };

    const current = await redisClient.get(key);
    if (current === owner) {
        const ttl = await redisClient.pTTL(key);
        return { acquired: true, resumed: true, ttlMs: Math.max(ttl, 0) };
    }
    return { acquired: false, resumed: false, ttlMs: 0 };
}

/** Releases the lock only if ownerId still holds it. */
async function release(matchId, seatId, ownerId) {
    const n = await redisClient.eval(RELEASE_IF_OWNER, {
        keys: [lockKey(matchId, seatId)],
        arguments: [String(ownerId)],
    });
    return n === 1;
}

/** Extends the lock only if ownerId still holds it. */
async function extend(matchId, seatId, ownerId, ttlMs = DEFAULT_TTL_MS) {
    const n = await redisClient.eval(EXTEND_IF_OWNER, {
        keys: [lockKey(matchId, seatId)],
        arguments: [String(ownerId), String(ttlMs)],
    });
    return n === 1;
}

async function isHeldBy(matchId, seatId, ownerId) {
    return (await redisClient.get(lockKey(matchId, seatId))) === String(ownerId);
}

module.exports = { acquire, release, extend, isHeldBy, lockKey, DEFAULT_TTL_MS };
