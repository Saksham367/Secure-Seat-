// Demand-based dynamic pricing.
//
// price = base_price x admin_factor x surge(occupancy)
//
// occupancy is the share of a stand's seats already sold or reserved for this
// match. Below SURGE_START the price is unchanged; above it the multiplier
// rises linearly to MAX_SURGE at a sold-out stand. Prices are rounded to the
// nearest rupee so the client and server always agree on the amount.
const dbPool = require('../config/db');

const SURGE_START = Number(process.env.PRICING_SURGE_START || 0.5);
const MAX_SURGE = Number(process.env.PRICING_MAX_SURGE || 1.5);

/** Pure function: surge multiplier for an occupancy ratio in [0, 1]. */
function surgeMultiplier(occupancy, start = SURGE_START, max = MAX_SURGE) {
    const o = Math.min(Math.max(Number(occupancy) || 0, 0), 1);
    if (o <= start) return 1;
    return 1 + ((o - start) / (1 - start)) * (max - 1);
}

/** Pure function: final price from its inputs, rounded to whole rupees. */
function computePrice({ basePrice, adminFactor = 1, occupancy = 0 }) {
    const raw = Number(basePrice) * (Number(adminFactor) || 1) * surgeMultiplier(occupancy);
    return Math.round(raw);
}

/**
 * Looks up everything needed to price one seat for one match.
 * @returns {Promise<null | {price, basePrice, adminFactor, occupancy, surge, standId}>}
 */
async function quoteSeat(matchId, seatId, db = dbPool) {
    const { rows } = await db.query(
        `SELECT s.stand_id,
                msc.base_price,
                COALESCE(msc.dynamic_pricing_factor, 1.0) AS admin_factor,
                (SELECT COUNT(*) FROM Seats s2 WHERE s2.stand_id = s.stand_id) AS total_seats,
                (SELECT COUNT(*) FROM Tickets t
                   JOIN Seats s3 ON s3.id = t.seat_id
                  WHERE t.match_id = $2 AND s3.stand_id = s.stand_id
                    AND t.status IN ('Locked', 'Booked', 'verified')) AS taken_seats
           FROM Seats s
           JOIN Match_Stands_Config msc ON msc.stand_id = s.stand_id AND msc.match_id = $2
          WHERE s.id = $1`,
        [seatId, matchId]
    );
    if (rows.length === 0) return null;
    const r = rows[0];
    const total = Number(r.total_seats);
    const occupancy = total > 0 ? Number(r.taken_seats) / total : 0;
    const surge = surgeMultiplier(occupancy);
    return {
        standId: r.stand_id,
        basePrice: Number(r.base_price),
        adminFactor: Number(r.admin_factor),
        occupancy: Number(occupancy.toFixed(4)),
        surge: Number(surge.toFixed(4)),
        price: computePrice({ basePrice: r.base_price, adminFactor: r.admin_factor, occupancy }),
    };
}

module.exports = { surgeMultiplier, computePrice, quoteSeat, SURGE_START, MAX_SURGE };
