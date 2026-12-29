'use strict';
// HTTP server without dependencies: the game's files plus a small JSON API.
// Live updates are newline-delimited JSON on one long GET response.

const crypto = require('node:crypto');
const fs = require('node:fs');
const http = require('node:http');
const path = require('node:path');
const engine = require('./engine');
const { RoomManager, RequestError } = require('./rooms');

const ROOT = path.join(__dirname, '..');
const PUBLIC = /^\/(index\.html|(css|js|assets)\/[\w./-]+)$/;
const TYPES = {
    '.html': 'text/html; charset=utf-8', '.css': 'text/css; charset=utf-8',
    '.js': 'text/javascript; charset=utf-8', '.jpg': 'image/jpeg', '.png': 'image/png',
};
const MAX_BODY = 16 * 1024;
const HEARTBEAT_MS = 15000;

function readJson(req) {
    return new Promise((resolve, reject) => {
        const chunks = [];
        let size = 0;
        req.on('data', chunk => {
            size += chunk.length;
            if (size > MAX_BODY) {
                reject(new RequestError(413, 'Завеликий запит'));
                req.destroy();
                return;
            }
            chunks.push(chunk);
        });
        req.on('error', reject);
        req.on('end', () => {
            try {
                const body = JSON.parse(Buffer.concat(chunks).toString('utf8') || '{}');
                if (!body || typeof body !== 'object' || Array.isArray(body)) throw new Error('not an object');
                resolve(body);
            } catch {
                reject(new RequestError(400, 'Некоректний запит'));
            }
        });
    });
}

function sendJson(res, status, body) {
    res.writeHead(status, { 'Content-Type': 'application/json; charset=utf-8', 'Cache-Control': 'no-store' });
    res.end(JSON.stringify(body));
}

function sendFile(req, res, pathname) {
    const wanted = pathname === '/' ? '/index.html' : pathname;
    const file = path.join(ROOT, wanted);
    if (!PUBLIC.test(wanted) || wanted.includes('..')) throw new RequestError(404, 'Not found');
    fs.stat(file, (error, stat) => {
        if (error || !stat.isFile()) return sendJson(res, 404, { error: 'Not found' });
        const etag = `"${stat.size}-${Math.floor(stat.mtimeMs)}"`;
        const headers = {
            'Content-Type': TYPES[path.extname(file)] || 'application/octet-stream',
            'Cache-Control': 'no-cache', ETag: etag,
        };
        if (req.headers['if-none-match'] === etag) {
            res.writeHead(304, headers);
            return res.end();
        }
        res.writeHead(200, { ...headers, 'Content-Length': stat.size });
        if (req.method === 'HEAD') return res.end();
        fs.createReadStream(file).on('error', () => res.destroy()).pipe(res);
    });
}

// Limits guessing of room codes and the access code, per address.
function createLimiter(limit, windowMs) {
    const hits = new Map();
    return key => {
        const now = Date.now();
        if (hits.size > 5000) for (const [k, h] of hits) if (h.until < now) hits.delete(k);
        let entry = hits.get(key);
        if (!entry || entry.until < now) hits.set(key, entry = { count: 0, until: now + windowMs });
        if (++entry.count > limit) throw new RequestError(429, 'Забагато спроб. Зачекайте хвилину');
    };
}

function sameSecret(a, b) {
    const digest = value => crypto.createHash('sha256').update(String(value ?? '')).digest();
    return crypto.timingSafeEqual(digest(a), digest(b));
}

function createServer({ dataDir = null, accessCode = '', aiDelayMs, maxRooms, entryLimit = 30 } = {}) {
    const rooms = new RoomManager({ dataDir, aiDelayMs, maxRooms });
    const limitEntry = createLimiter(entryLimit, 60000);
    const token = req => (/^Bearer (\S+)$/.exec(req.headers.authorization || '') || [])[1];

    function stream(req, res, code) {
        const { room, seat } = rooms.authenticate(code, token(req));
        res.writeHead(200, {
            'Content-Type': 'application/x-ndjson; charset=utf-8',
            'Cache-Control': 'no-store', 'X-Accel-Buffering': 'no',
        });
        const client = {
            seat,
            send: snapshot => res.write(`${JSON.stringify(snapshot)}\n`),
            close: () => res.end(`${JSON.stringify({ closed: true })}\n`),
        };
        const heartbeat = setInterval(() => res.write('\n'), HEARTBEAT_MS);
        const disconnect = rooms.connect(room, client);
        res.on('close', () => {
            clearInterval(heartbeat);
            disconnect();
        });
        res.on('error', () => {});
    }

    async function handle(req, res) {
        const { pathname } = new URL(req.url, 'http://localhost');
        if (!pathname.startsWith('/api/')) {
            if (req.method !== 'GET' && req.method !== 'HEAD') throw new RequestError(405, 'Method not allowed');
            return sendFile(req, res, pathname);
        }
        if (req.method === 'GET' && pathname === '/api/info') {
            return sendJson(res, 200, { online: true, accessCodeRequired: Boolean(accessCode) });
        }
        const [, code, command] = /^\/api\/rooms(?:\/(\w+)\/(\w+))?$/.exec(pathname) || [];
        if (req.method === 'GET' && command === 'events') return stream(req, res, code);
        if (req.method !== 'POST') throw new RequestError(404, 'Not found');

        const body = await readJson(req);
        if (pathname === '/api/rooms') {
            limitEntry(req.socket.remoteAddress);
            if (accessCode && !sameSecret(body.accessCode, accessCode)) throw new RequestError(403, 'Неправильний код доступу');
            return sendJson(res, 201, rooms.create(body.name, body.playerCount));
        }
        if (command === 'join') {
            limitEntry(req.socket.remoteAddress);
            return sendJson(res, 201, rooms.join(code, body.name));
        }

        const { room, seat } = rooms.authenticate(code, token(req));
        switch (command) {
            case 'start': rooms.start(room, seat, body); break;
            case 'remove': rooms.removeFromLobby(room, seat, body.seat); break;
            case 'action': rooms.act(room, seat, body.version, game => engine.performAction(game, seat, body)); break;
            case 'bonus': rooms.act(room, seat, body.version, game => engine.resolveBonus(game, seat, body.type)); break;
            case 'confirm': rooms.act(room, seat, body.version, game => engine.confirmTurn(game, seat)); break;
            case 'undo': rooms.act(room, seat, body.version, game => engine.undoAction(game, seat)); break;
            default: throw new RequestError(404, 'Not found');
        }
        return sendJson(res, 200, { ok: true });
    }

    const server = http.createServer((req, res) => {
        res.setHeader('X-Content-Type-Options', 'nosniff');
        res.setHeader('Referrer-Policy', 'no-referrer');
        res.setHeader('X-Frame-Options', 'DENY');
        handle(req, res).catch(error => {
            if (!(error instanceof RequestError)) console.error(error);
            if (res.headersSent) return res.destroy();
            const known = error instanceof RequestError;
            sendJson(res, known ? error.status : 500, { error: known ? error.message : 'Server error' });
        });
    });
    server.rooms = rooms;
    return server;
}

if (require.main === module) {
    const port = Number(process.env.PORT || 8080);
    const server = createServer({
        dataDir: process.env.DATA_DIR || path.join(ROOT, 'data'),
        accessCode: process.env.ACCESS_CODE || '',
    });
    server.listen(port, process.env.HOST || '0.0.0.0', () => console.log(`Brass is running on port ${port}`));
    for (const signal of ['SIGINT', 'SIGTERM']) {
        process.on(signal, () => {
            server.close(() => process.exit(0));
            server.closeAllConnections();
        });
    }
}

module.exports = { createServer };
