// Minimal stand-in for the Python face service: returns a deterministic
// 128-d embedding, or 400 when the "photo" is the string "no-face".
const http = require('http');

function startFakeAiService() {
    return new Promise((resolve) => {
        const server = http.createServer((req, res) => {
            let body = '';
            req.on('data', (c) => (body += c));
            req.on('end', () => {
                const { image_base64: img } = JSON.parse(body || '{}');
                res.setHeader('Content-Type', 'application/json');
                if (img === 'no-face') {
                    res.statusCode = 400;
                    return res.end(JSON.stringify({ detail: 'No face detected in the image.' }));
                }
                res.end(JSON.stringify({ embedding: Array.from({ length: 128 }, (_, i) => (i % 7) / 10) }));
            });
        });
        server.listen(0, '127.0.0.1', () => {
            process.env.AI_SERVICE_URL = `http://127.0.0.1:${server.address().port}`;
            resolve(server);
        });
    });
}

module.exports = { startFakeAiService };
