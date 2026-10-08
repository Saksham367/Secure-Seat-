// Loaded before every test file (jest setupFiles).
process.env.DATABASE_URL = process.env.TEST_DATABASE_URL || 'postgres://postgres@127.0.0.1:5440/secureseat_test';
process.env.REDIS_URL = process.env.TEST_REDIS_URL || 'redis://127.0.0.1:6390';
process.env.JWT_SECRET = 'test-secret';
process.env.PGSSL = 'false';
process.env.PG_POOL_MAX = '30';
