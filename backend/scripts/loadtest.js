// Load test for the seat-locking path, run against real PostgreSQL + Redis.
//
//   TEST_DATABASE_URL=... TEST_REDIS_URL=... npm run loadtest
//
// WARNING: it recreates the schema in the target database. Point it at a
// scratch database only.
//
// Scenario 1 (hot seat): 10,000 different users try to lock the SAME seat.
//   Correct result: exactly 1 x 200 and 9,999 x 409.
// Scenario 2 (whole stadium): 10,000 different users lock random seats among
//   2,000. Correct result: number of 200s == number of distinct seats hit,
//   and Redis holds exactly that many locks: no seat ever has two owners.
require('../tests/helpers/env');
const autocannon = require('autocannon');
const app = require('../src/app');
const { resetDatabase, tokenFor, closeConnections, redisClient } = require('../tests/helpers/fixtures');

const REQUESTS = Number(process.env.LOAD_REQUESTS || 10000);
const SEATS = Number(process.env.LOAD_SEATS || 2000);
const CONNECTIONS = Number(process.env.LOAD_CONNECTIONS || 200);

let TOKENS = [];

function run(url, pickSeat) {
    let n = 0;
    const statuses = {};
    const seatsHit = new Set();
    return new Promise((resolve, reject) => {
        const inst = autocannon({
            url,
            connections: CONNECTIONS,
            amount: REQUESTS,
            requests: [{
                method: 'POST',
                path: '/api/bookings/lock-seat',
                setupRequest: (req) => {
                    const user = ++n; // every request is a different user
                    const seatId = pickSeat(user);
                    seatsHit.add(seatId);
                    return {
                        ...req,
                        headers: { 'content-type': 'application/json', authorization: `Bearer ${TOKENS[user]}` },
                        body: JSON.stringify({ matchId: 1, seatId }),
                    };
                },
            }],
        }, (err, result) => (err ? reject(err) : resolve({ result, statuses, seatsHit })));
        inst.on('response', (_c, status) => { statuses[status] = (statuses[status] || 0) + 1; });
    });
}

function report(name, { result, statuses }) {
    console.log(`\n== ${name} ==`);
    console.log(`requests:    ${result.requests.total} over ${CONNECTIONS} connections in ${(result.duration).toFixed(2)} s`);
    console.log(`throughput:  ${Math.round(result.requests.average)} req/s (avg)`);
    console.log(`latency:     p50 ${result.latency.p50} ms, p99 ${result.latency.p99} ms`);
    console.log(`statuses:    ${JSON.stringify(statuses)}  errors: ${result.errors}, timeouts: ${result.timeouts}`);
}

(async () => {
    await resetDatabase({ seats: SEATS, users: REQUESTS });
    TOKENS = Array.from({ length: REQUESTS + 1 }, (_, i) => tokenFor(i)); // sign outside the timed run
    // By default the API runs in this process. Set LOAD_TARGET_URL to hit a
    // separately started server instead (recommended: keeps the load
    // generator from competing with the API for the same CPU).
    const server = process.env.LOAD_TARGET_URL ? null : app.listen(0);
    const url = process.env.LOAD_TARGET_URL || `http://127.0.0.1:${server.address().port}`;
    let ok = true;

    const hot = await run(url, () => 1);
    report('Scenario 1: 10K users, one seat', hot);
    if (hot.statuses[200] !== 1 || hot.statuses[409] !== REQUESTS - 1) ok = false;

    await redisClient.flushDb();
    const spread = await run(url, () => 1 + Math.floor(Math.random() * SEATS));
    report(`Scenario 2: 10K users, ${SEATS} seats`, spread);
    const locks = (await redisClient.keys('seat_lock:*')).length;
    console.log(`distinct seats requested: ${spread.seatsHit.size}, successful locks: ${spread.statuses[200]}, locks in Redis: ${locks}`);
    if (spread.statuses[200] !== spread.seatsHit.size || locks !== spread.seatsHit.size) ok = false;

    console.log(ok ? '\nRESULT: PASS - zero duplicate seat allocations' : '\nRESULT: FAIL - duplicate or lost allocations');
    if (server) server.close();
    await closeConnections();
    process.exit(ok ? 0 : 1);
})().catch((e) => { console.error(e); process.exit(1); });
