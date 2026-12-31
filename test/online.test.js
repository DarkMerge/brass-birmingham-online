'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const engine = require('../server/engine');
const { createServer } = require('../server');

const humans = n => Array.from({ length: n }, (_, i) => ({ name: `P${i}`, isAI: false, difficulty: 'normal' }));
const pass = { action: 'pass', data: {}, cardIndex: 0 };

for (const count of [2, 3, 4]) {
    test(`${count} seats play full games through the validated path, with a save after every move`, () => {
        for (let round = 0; round < 4; round++) {
            let game = engine.createGame(humans(count));
            let moves = 0;
            while (!game.state.gameOver) {
                assert.ok(++moves < 400, 'game does not end');
                const seat = game.state.currentPlayerId;
                if (game.pendingBonus) {
                    const [first] = new engine.GameLogic(game.state).getDevelopableTypes(seat);
                    engine.resolveBonus(game, seat, first.type);
                } else {
                    const d = engine.AIPlayer.chooseAction(game.state, new engine.GameLogic(game.state), seat, 'normal');
                    try {
                        engine.performAction(game, seat, { action: d.action, data: d.pendingData, cardIndex: d.cardIndex });
                    } catch (error) {
                        assert.ok(error instanceof engine.RuleError, error.stack);
                        engine.performAction(game, seat, pass);
                    }
                }
                if (game.turnDone) engine.confirmTurn(game, game.state.currentPlayerId);
                for (const p of game.state.players) {
                    assert.ok(p.money >= 0 && p.hand.length <= 8, JSON.stringify([p.money, p.hand.length]));
                }
                game = engine.reviveGame(JSON.parse(JSON.stringify(game)));
            }
            assert.equal(game.state.era, 'rail');
            assert.equal(game.scoring.id, 2);
        }
    });
}

test('rejected actions change nothing', () => {
    const game = engine.createGame(humans(4));
    const seat = game.state.currentPlayerId;
    const before = JSON.stringify(game);
    const attempts = [
        [(seat + 1) % 4, pass],
        [seat, { ...pass, cardIndex: 99 }],
        [seat, { ...pass, cardIndex: '0' }],
        [seat, { action: 'constructor', data: {}, cardIndex: 0 }],
        [seat, { action: 'build', data: { cityId: '__proto__', slotIndex: 0, industryType: 'brewery' }, cardIndex: 0 }],
        [seat, { action: 'build', data: null, cardIndex: 0 }],
        [seat, { action: 'network', data: { connectionId: 'nowhere' }, cardIndex: 0 }],
        [seat, { action: 'develop', data: { industryType1: 'pottery' }, cardIndex: 0 }],
        [seat, { action: 'sell', data: { sellPlan: [{ key: 'derby_0' }] }, cardIndex: 0 }],
        [seat, { action: 'scout', data: { scoutCards: [0, 0, 1] }, cardIndex: 0 }],
    ];
    for (const [who, move] of attempts) {
        assert.throws(() => engine.performAction(game, who, move), engine.RuleError, JSON.stringify(move));
    }
    assert.equal(JSON.stringify(game), before);
});

test('actions can be taken back until the turn is confirmed, and cards come only then', () => {
    let game = engine.createGame(humans(2));
    const first = game.state.currentPlayerId;
    engine.performAction(game, first, pass);
    engine.confirmTurn(game, first);
    const seat = game.state.currentPlayerId;
    engine.performAction(game, seat, pass);
    engine.confirmTurn(game, seat);

    // Second round: two actions a turn
    const who = game.state.currentPlayerId;
    const hand = JSON.stringify(game.state.players[who].hand);
    const money = game.state.players[who].money;
    const deck = game.state.drawDeck.length;
    const lines = game.log.length;
    assert.throws(() => engine.confirmTurn(game, who), engine.RuleError);
    engine.performAction(game, who, { action: 'loan', data: {}, cardIndex: 0 });
    engine.performAction(game, who, pass);
    assert.equal(game.turnDone, true);
    assert.equal(game.state.currentPlayerId, who);
    assert.equal(game.state.players[who].hand.length, 6);
    assert.equal(game.state.drawDeck.length, deck);
    assert.throws(() => engine.performAction(game, who, pass), engine.RuleError);
    assert.throws(() => engine.undoAction(game, 1 - who), engine.RuleError);

    game = engine.reviveGame(JSON.parse(JSON.stringify(game)));
    engine.undoAction(game, who);
    assert.equal(game.turnDone, false);
    assert.equal(game.state.players[who].hand.length, 7);
    engine.undoAction(game, who);
    assert.equal(JSON.stringify(game.state.players[who].hand), hand);
    assert.equal(game.state.players[who].money, money);
    assert.equal(game.log.length, lines);
    assert.throws(() => engine.undoAction(game, who), engine.RuleError);

    engine.performAction(game, who, pass);
    engine.performAction(game, who, pass);
    engine.confirmTurn(game, who);
    assert.equal(game.state.players[who].hand.length, 8);
    assert.notEqual(game.state.currentPlayerId, who);
    assert.throws(() => engine.undoAction(game, who), engine.RuleError);
});

test('a finished turn is summed up without revealing cards', () => {
    const game = engine.createGame(humans(2));
    const seat = game.state.currentPlayerId;
    engine.performAction(game, seat, { action: 'loan', data: {}, cardIndex: 0 });
    assert.equal(engine.viewFor(game, 0).turns.length, 0);
    engine.confirmTurn(game, seat);
    const [turn] = engine.viewFor(game, 1 - seat).turns;
    assert.equal(turn.seat, seat);
    assert.equal(turn.actions.length, 1);
    assert.match(turn.changes.join('\n'), /гроші £17 → £47, прибуток 0 → -3/);
    assert.doesNotMatch(JSON.stringify(turn), /hand|drawDeck|location/);
});

test('two railways may be apart, or join only through each other', () => {
    const game = engine.createGame(humans(2));
    const { state } = game;
    const seat = state.currentPlayerId;
    state.era = 'rail';
    state.players[seat].money = 100;
    // two own tiles far apart, one of them a brewery for the beer
    const tile = (type, extra) => ({ type, playerId: seat, flipped: false, resourceCubes: 0, tileData: { level: 2 }, ...extra });
    state.boardIndustries.stoke_0 = tile('cottonMill');
    state.boardIndustries.coventry_0 = tile('brewery', { resourceCubes: 2 });
    state.boardIndustries.cannock_1 = tile('coalMine', { resourceCubes: 4 });
    state.boardLinks['cannock-stafford'] = state.boardLinks['stafford-stone'] = { playerId: seat, type: 'rail' };
    const snapshot = JSON.stringify(engine.viewFor(game, seat).state);
    const { pairs } = new engine.GameLogic(state).getRailPairs(seat);
    assert.equal(JSON.stringify(engine.viewFor(game, seat).state), snapshot, 'planning changes nothing');
    const cities = id => engine.CONNECTIONS.find(c => c.id === id).cities;
    const touch = (a, b) => cities(a).some(c => cities(b).includes(c));
    const apart = pairs.find(p => !touch(p.first, p.second));
    const chain = pairs.find(p => touch(p.first, p.second));
    assert.ok(apart && chain);
    engine.performAction(game, seat, { action: 'network', cardIndex: 0,
        data: { connectionId: apart.first, connectionId2: apart.second } });
    assert.equal(game.state.boardLinks[apart.second].playerId, seat);
});

test('a player sees only their own hand', () => {
    const game = engine.createGame(humans(4));
    const view = JSON.parse(JSON.stringify(engine.viewFor(game, 2)));
    view.state.players.forEach((p, i) => {
        assert.equal(p.hand.length, 8);
        assert.equal(p.hand.every(c => c.type === 'hidden'), i !== 2);
    });
    assert.ok(view.state.drawDeck.every(c => c.type === 'hidden'));
});

async function serve(options) {
    const server = createServer({ aiDelayMs: 5, ...options });
    await new Promise(resolve => server.listen(0, '127.0.0.1', resolve));
    const base = `http://127.0.0.1:${server.address().port}`;
    const post = async (url, body = {}, token) => {
        const res = await fetch(`${base}/api/${url}`, {
            method: 'POST', body: JSON.stringify(body), headers: token ? { Authorization: `Bearer ${token}` } : {},
        });
        return { status: res.status, ...(await res.json()) };
    };
    // Opens the live stream and returns a function that reads the next snapshot
    const watch = async (code, token) => {
        const res = await fetch(`${base}/api/rooms/${code}/events`, { headers: { Authorization: `Bearer ${token}` } });
        const reader = res.body.getReader();
        let buffer = '';
        return async () => {
            while (!buffer.includes('\n')) buffer += Buffer.from((await reader.read()).value).toString();
            const line = buffer.slice(0, buffer.indexOf('\n'));
            buffer = buffer.slice(line.length + 1);
            return JSON.parse(line);
        };
    };
    const close = () => {
        server.closeAllConnections();
        return new Promise(resolve => server.close(resolve));
    };
    return { base, post, watch, close };
}

test('four players join, play and return after a server restart', async () => {
    const dataDir = fs.mkdtempSync(path.join(os.tmpdir(), 'brass-'));
    let app = await serve({ dataDir, accessCode: 'secret' });
    assert.equal((await app.post('rooms', { name: 'Ann', playerCount: 4, accessCode: 'x' })).status, 403);
    const host = await app.post('rooms', { name: '<b>Ann</b>', playerCount: 4, accessCode: 'secret' });
    const { code } = host;
    const players = [host];
    for (const name of ['Bo', 'Cy', 'Di']) players.push(await app.post(`rooms/${code}/join`, { name }));
    assert.deepEqual(players.map(p => p.seat), [0, 1, 2, 3]);
    assert.equal((await app.post(`rooms/${code}/join`, { name: 'Ed' })).status, 409);
    assert.equal((await app.post(`rooms/${code}/start`, {}, players[1].token)).status, 403);
    assert.equal((await app.post(`rooms/${code}/start`, {}, host.token)).status, 200);

    const first = await (await app.watch(code, host.token))();
    assert.equal(first.seats[0].name, 'bAnn/b');
    const turn = first.game.state.turnOrder[0];
    const move = { ...pass, version: first.version };
    assert.equal((await app.post(`rooms/${code}/action`, move, players[(turn + 1) % 4].token)).status, 422);
    assert.equal((await app.post(`rooms/${code}/action`, move, 'wrong')).status, 401);
    const both = await Promise.all([1, 2].map(() => app.post(`rooms/${code}/action`, move, players[turn].token)));
    assert.deepEqual(both.map(r => r.status).sort(), [200, 409]);
    await app.close();

    app = await serve({ dataDir });
    const restored = await (await app.watch(code, players[2].token))();
    assert.equal(restored.seat, 2);
    assert.equal(restored.version, first.version + 1);
    // The turn waits for its confirmation, even across a restart
    assert.equal(restored.game.state.currentPlayerIndex, 0);
    const mine = await (await app.watch(code, players[turn].token))();
    assert.deepEqual([mine.game.turnDone, mine.game.canUndo], [true, true]);
    assert.equal((await app.post(`rooms/${code}/confirm`, { version: mine.version }, players[turn].token)).status, 200);
    const passed = await (await app.watch(code, players[2].token))();
    assert.equal(passed.game.state.currentPlayerIndex, 1);
    await app.close();
    fs.rmSync(dataDir, { recursive: true });
});

test('AI seats play until it is a human turn', async () => {
    const app = await serve();
    const host = await app.post('rooms', { name: 'Ann', playerCount: 4 });
    await app.post(`rooms/${host.code}/start`, { fillWithAI: true }, host.token);
    const next = await app.watch(host.code, host.token);
    let snapshot;
    do snapshot = await next(); while (snapshot.game.state.turnOrder[snapshot.game.state.currentPlayerIndex] !== 0);
    assert.ok(snapshot.seats.slice(1).every(s => s.isAI));
    await app.close();
});

test('only the game files are served', async () => {
    const app = await serve();
    for (const [url, status] of [
        ['/', 200], ['/js/online.js', 200], ['/assets/board.jpg', 200],
        ['/server/index.js', 404], ['/package.json', 404], ['/js/%2e%2e/package.json', 404],
        ['/js/..%2fpackage.json', 404], ['/js', 404],
    ]) assert.equal((await fetch(app.base + url)).status, status, url);
    await app.close();
});
