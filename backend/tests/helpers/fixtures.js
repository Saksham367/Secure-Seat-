const fs = require('fs');
const path = require('path');
const jwt = require('jsonwebtoken');
const dbPool = require('../../src/config/db');
const { redisClient, connectRedis } = require('../../src/config/redisClient');

const SCHEMA = fs.readFileSync(path.join(__dirname, '../../database.sql'), 'utf8');

/**
 * Recreates the schema and seeds one stadium with one stand of `seats`
 * seats, one match priced at `basePrice`, and `users` users.
 */
async function resetDatabase({ seats = 20, users = 600, basePrice = 1000 } = {}) {
    await connectRedis();
    await redisClient.flushDb();
    await dbPool.query(SCHEMA);
    await dbPool.query(`INSERT INTO Stadiums (id, name) VALUES ('test', 'Test Stadium')`);
    await dbPool.query(`INSERT INTO Stands (id, stadium_id, name, capacity, tier, category)
                        VALUES ('vip', 'test', 'VIP', $1, 'Lower', 'VIP')`, [seats]);
    await dbPool.query(`INSERT INTO Blocks (id, stand_id, stadium_id, name) VALUES (1, 'vip', 'test', 'Block A')`);
    await dbPool.query(
        `INSERT INTO Seats (block_id, stand_id, stadium_id, row_id, seat_number)
         SELECT 1, 'vip', 'test', 'R' || ((g - 1) / 50 + 1), g FROM generate_series(1, $1) g`,
        [seats]
    );
    await dbPool.query(`INSERT INTO Matches (id, team_a, team_b, stadium_id, date)
                        VALUES (1, 'MI', 'CSK', 'test', NOW() + interval '7 days')`);
    await dbPool.query(`INSERT INTO Match_Stands_Config (match_id, stand_id, base_price, dynamic_pricing_factor)
                        VALUES (1, 'vip', $1, 1.0)`, [basePrice]);
    await dbPool.query(
        `INSERT INTO Users (name, email, password_hash, role)
         SELECT 'user' || g, 'user' || g || '@test.dev', 'x', 'User' FROM generate_series(1, $1) g`,
        [users]
    );
    await dbPool.query(`INSERT INTO Users (name, email, password_hash, role)
                        VALUES ('gate', 'gate@test.dev', 'x', 'Security')`);
}

const tokenFor = (id, role = 'User') => jwt.sign({ id, role }, process.env.JWT_SECRET);

async function closeConnections() {
    await Promise.allSettled([dbPool.end(), redisClient.quit()]);
}

module.exports = { resetDatabase, tokenFor, closeConnections, dbPool, redisClient };
