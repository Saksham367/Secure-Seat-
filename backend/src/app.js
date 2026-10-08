// Express app, separate from startup so tests can import it without
// binding a port.
const express = require('express');
const cors = require('cors');
const cookieParser = require('cookie-parser');
require('dotenv').config();

const dbPool = require('./config/db');
const { redisClient } = require('./config/redisClient');

const app = express();

const allowedOrigins = (process.env.CORS_ORIGINS || 'http://localhost:5173,http://localhost:5174,http://localhost:5175')
    .split(',')
    .map((o) => o.trim());
app.use(cors({ origin: allowedOrigins, credentials: true }));
app.use(express.json({ limit: '5mb' })); // checkout photos are sent as base64
app.use(cookieParser());

// Liveness plus dependency checks, for load balancers and docker-compose.
app.get('/api/health', async (req, res) => {
    const checks = {};
    try { await dbPool.query('SELECT 1'); checks.postgres = 'ok'; } catch { checks.postgres = 'down'; }
    try { await redisClient.ping(); checks.redis = 'ok'; } catch { checks.redis = 'down'; }
    const healthy = Object.values(checks).every((v) => v === 'ok');
    res.status(healthy ? 200 : 503).json({ status: healthy ? 'OK' : 'DEGRADED', checks });
});

app.use('/api/auth', require('./routes/authRoutes'));
app.use('/api/matches', require('./routes/matchRoutes'));
app.use('/api/bookings', require('./routes/bookingRoutes'));
app.use('/api/stadiums', require('./routes/stadiumRoutes'));
app.use('/api/security', require('./routes/securityRoutes'));
app.use('/api/payments', require('./routes/paymentRoutes'));

module.exports = app;
