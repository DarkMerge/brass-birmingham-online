'use strict';
// Rooms: seats, secret seat tokens, live connections and saved games.

const crypto = require('node:crypto');
const fs = require('node:fs');
const path = require('node:path');
const engine = require('./engine');

const CODE_ALPHABET = 'ABCDEFGHJKMNPQRSTUVWXYZ23456789';
const CODE_PATTERN = /^[A-HJKMNP-Z2-9]{6}$/;
const DIFFICULTIES = ['easy', 'normal', 'hard'];
const ROOM_TTL_MS = 30 * 24 * 60 * 60 * 1000;

class RequestError extends Error {
    constructor(status, message) {
        super(message);
        this.status = status;
    }
}

const hash = token => crypto.createHash('sha256').update(token).digest('hex');

// Names are drawn into HTML by the game UI, so markup characters never get in.
function cleanName(value) {
    const name = String(value ?? '').replace(/[<>&"'`\u0000-\u001f\u007f]/g, '').trim().slice(0, 20);
    if (!name) throw new RequestError(400, 'Enter your name');
    return name;
}

class RoomManager {
    constructor({ dataDir = null, aiDelayMs = 1500, maxRooms = 100 } = {}) {
        this.dataDir = dataDir;
        this.aiDelayMs = aiDelayMs;
        this.maxRooms = maxRooms;
        this.rooms = new Map();
        if (dataDir) this.load();
    }

    create(name, playerCount) {
        const host = cleanName(name);
        if (![2, 3, 4].includes(playerCount)) throw new RequestError(400, 'Choose 2 to 4 players');
        this.removeExpired();
        if (this.rooms.size >= this.maxRooms) throw new RequestError(503, 'The server has too many games');

        let code;
        do {
            code = Array.from({ length: 6 }, () => CODE_ALPHABET[crypto.randomInt(CODE_ALPHABET.length)]).join('');
        } while (this.rooms.has(code));

        const room = {
            code, version: 1, updatedAt: Date.now(), game: null,
            seats: Array.from({ length: playerCount }, () => null),
            clients: new Set(), aiTimer: null,
        };
        this.rooms.set(code, room);
        return this.sit(room, 0, host);
    }

    get(code) {
        const key = String(code ?? '').toUpperCase();
        const room = CODE_PATTERN.test(key) ? this.rooms.get(key) : null;
        if (!room) throw new RequestError(404, 'There is no game with this code');
        return room;
    }

    sit(room, seat, name) {
        const token = crypto.randomBytes(24).toString('base64url');
        room.seats[seat] = { name, tokenHash: hash(token), isAI: false, difficulty: 'normal' };
        this.changed(room);
        return { code: room.code, seat, token };
    }

    join(code, name) {
        const room = this.get(code);
        const clean = cleanName(name);
        if (room.game) throw new RequestError(409, 'This game has already started. Open your personal link to return to it');
        const seat = room.seats.indexOf(null);
        if (seat === -1) throw new RequestError(409, 'This game is full');
        if (room.seats.some(s => s && s.name.toLowerCase() === clean.toLowerCase())) {
            throw new RequestError(409, 'This name is taken');
        }
        return this.sit(room, seat, clean);
    }

    authenticate(code, token) {
        const room = this.get(code);
        const wanted = hash(String(token ?? ''));
        const seat = room.seats.findIndex(s => s && s.tokenHash === wanted);
        if (seat === -1) throw new RequestError(401, 'You do not have a seat in this game');
        return { room, seat };
    }

    // The host can free any other seat before the start; a guest their own.
    removeFromLobby(room, bySeat, seat) {
        if (room.game) throw new RequestError(409, 'The game has already started');
        if (!Number.isInteger(seat) || !room.seats[seat] || seat === 0 || (bySeat !== 0 && bySeat !== seat)) {
            throw new RequestError(403, 'You cannot remove this player');
        }
        room.seats[seat] = null;
        for (const client of [...room.clients]) if (client.seat === seat) client.close();
        this.changed(room);
    }

    start(room, seat, { fillWithAI, difficulty }) {
        if (seat !== 0) throw new RequestError(403, 'Only the host can start the game');
        if (room.game) throw new RequestError(409, 'The game has already started');
        if (room.seats.includes(null) && fillWithAI !== true) throw new RequestError(409, 'Some seats are still empty');
        room.seats = room.seats.map((s, i) => s || {
            name: `AI ${i + 1}`, tokenHash: null, isAI: true,
            difficulty: DIFFICULTIES.includes(difficulty) ? difficulty : 'normal',
        });
        room.game = engine.createGame(room.seats);
        this.changed(room);
    }

    act(room, seat, version, change) {
        if (!room.game) throw new RequestError(409, 'The game has not started');
        // A double click or a stale tab must not play a second action.
        if (version !== room.version) throw new RequestError(409, 'The game has moved on. Try again');
        try {
            change(room.game, seat);
        } catch (error) {
            if (error instanceof engine.RuleError) throw new RequestError(422, error.message);
            throw error;
        }
        this.changed(room);
    }

    scheduleAI(room) {
        if (room.aiTimer || !room.game || !engine.isAITurn(room.game)) return;
        // Nobody is watching: wait for a player to come back.
        if (room.clients.size === 0) return;
        room.aiTimer = setTimeout(() => {
            room.aiTimer = null;
            if (this.rooms.get(room.code) !== room || !engine.isAITurn(room.game)) return;
            try {
                engine.performAITurn(room.game);
                this.changed(room);
            } catch (error) {
                console.error(`AI turn failed in ${room.code}`, error);
            }
        }, this.aiDelayMs);
        room.aiTimer.unref();
    }

    // ------------------------------------------------------------------
    // Live updates
    // ------------------------------------------------------------------

    connect(room, client) {
        room.clients.add(client);
        this.broadcast(room);
        this.scheduleAI(room);
        return () => {
            if (room.clients.delete(client)) this.broadcast(room);
        };
    }

    snapshot(room, seat) {
        const online = new Set([...room.clients].map(c => c.seat));
        return {
            code: room.code, version: room.version, seat,
            seats: room.seats.map((s, i) => s && { name: s.name, isAI: s.isAI, online: s.isAI || online.has(i) }),
            game: room.game && engine.viewFor(room.game, seat),
        };
    }

    broadcast(room) {
        for (const client of [...room.clients]) client.send(this.snapshot(room, client.seat));
    }

    changed(room) {
        room.version++;
        room.updatedAt = Date.now();
        this.save(room);
        this.broadcast(room);
        this.scheduleAI(room);
    }

    // ------------------------------------------------------------------
    // Saved games: one JSON file per room, replaced atomically
    // ------------------------------------------------------------------

    file(code) {
        return path.join(this.dataDir, `${code}.json`);
    }

    save(room) {
        if (!this.dataDir) return;
        const { code, version, updatedAt, seats, game } = room;
        const temporary = `${this.file(code)}.tmp`;
        fs.writeFileSync(temporary, JSON.stringify({ code, version, updatedAt, seats, game }), { mode: 0o600 });
        fs.renameSync(temporary, this.file(code));
    }

    load() {
        fs.mkdirSync(this.dataDir, { recursive: true });
        for (const name of fs.readdirSync(this.dataDir)) {
            if (!CODE_PATTERN.test(name.replace(/\.json$/, '')) || !name.endsWith('.json')) continue;
            try {
                const saved = JSON.parse(fs.readFileSync(path.join(this.dataDir, name), 'utf8'));
                this.rooms.set(saved.code, {
                    ...saved,
                    game: saved.game && engine.reviveGame(saved.game),
                    clients: new Set(), aiTimer: null,
                });
            } catch (error) {
                console.error(`Could not load saved game ${name}`, error);
            }
        }
        this.removeExpired();
    }

    removeExpired() {
        for (const room of this.rooms.values()) {
            if (room.clients.size > 0 || Date.now() - room.updatedAt < ROOM_TTL_MS) continue;
            this.rooms.delete(room.code);
            if (this.dataDir) fs.rmSync(this.file(room.code), { force: true });
        }
    }
}

module.exports = { RoomManager, RequestError };
