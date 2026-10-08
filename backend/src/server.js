const app = require('./app');
const dbPool = require('./config/db');
const { connectRedis, redisClient } = require('./config/redisClient');

const PORT = process.env.PORT || 5000;

const startServer = async () => {
    try {
        await connectRedis();
        const client = await dbPool.connect();
        console.log('Connected to PostgreSQL successfully');
        client.release();

        const server = app.listen(PORT, () => console.log(`Server listening on port ${PORT}`));

        const shutdown = async (signal) => {
            console.log(`${signal} received, shutting down`);
            server.close(async () => {
                await Promise.allSettled([dbPool.end(), redisClient.quit()]);
                process.exit(0);
            });
        };
        process.on('SIGTERM', () => shutdown('SIGTERM'));
        process.on('SIGINT', () => shutdown('SIGINT'));
    } catch (error) {
        console.error('Failed to start server:', error);
        process.exit(1);
    }
};

startServer();
