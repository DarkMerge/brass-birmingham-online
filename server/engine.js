'use strict';
// Runs the game's own browser scripts on the server, so that the rules exist
// in exactly one place (js/). Everything here is authoritative: a client only
// ever sends an intent, and performAction() checks it before applying it.

const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');

const ROOT = path.join(__dirname, '..');
const SCRIPTS = ['js/gameData.js', 'js/gameState.js', 'js/gameLogic.js', 'js/aiPlayer.js', 'js/turnSummary.js'];

const context = vm.createContext({ console });
for (const file of SCRIPTS) {
    vm.runInContext(fs.readFileSync(path.join(ROOT, file), 'utf8'), context, { filename: file });
}
const { GameState, GameLogic, AIPlayer, ACTIONS, CONNECTIONS, CITIES, BREWERY_FARMS, INDUSTRY_DISPLAY, LOAN_AMOUNT, summarizeTurn } =
    vm.runInContext(
        '({ GameState, GameLogic, AIPlayer, ACTIONS, CONNECTIONS, CITIES, BREWERY_FARMS, INDUSTRY_DISPLAY, LOAN_AMOUNT, summarizeTurn })',
        context);

// GameState.toJSON() is a short summary for debugging in the browser. Saving and
// copying a game need every field, so the server drops it from its own copy.
delete GameState.prototype.toJSON;

class RuleError extends Error {}

function reviveState(plain) {
    return Object.assign(Object.create(GameState.prototype), plain);
}

function cloneState(state) {
    return reviveState(JSON.parse(JSON.stringify(state)));
}

function createGame(players) {
    return {
        state: new GameState(
            players.length,
            players.map(p => p.name),
            players.map(p => ({ isAI: p.isAI, difficulty: p.difficulty }))),
        log: [
            { playerId: null, message: 'Епоха каналів', type: 'era', timestamp: Date.now() },
            { playerId: null, message: `Гра почалася, гравців: ${players.length}`, type: 'system', timestamp: Date.now() },
        ],
        pendingBonus: null, // { seat, count }: free develops the seller still has to pick
        turnDone: false,    // all actions taken, waiting for the player to confirm
        undo: [],           // the game as it was before each action of this turn
        turnActions: [],    // what was done in this turn: { text, spent }
        turns: [],          // summaries of the latest turns, newest first
        scoring: null,      // { id, title, scores } of the latest era scoring
    };
}

const isIndex = (value, length) => Number.isInteger(value) && value >= 0 && value < length;
const plainObject = value => (value && typeof value === 'object' && !Array.isArray(value) ? value : {});

function validateDevelop(state, logic, seat, type1, type2) {
    const developable = logic.getDevelopableTypes(seat).map(t => t.type);
    if (!developable.includes(type1)) throw new RuleError('Цей жетон не можна модернізувати');
    if (type2 === null) return;
    if (type2 === type1) {
        const second = state.players[seat].industryTiles[type1].filter(t => !t.used)[1];
        if (!second || !second.canDevelop) throw new RuleError('Другий жетон не можна модернізувати');
    } else if (!developable.includes(type2)) {
        throw new RuleError('Другий жетон не можна модернізувати');
    }
}

// Validates and applies one action to `state`. Returns { message, bonus }.
function applyAction(state, seat, action, rawData, cardIndex) {
    const logic = new GameLogic(state);
    const player = state.players[seat];
    const data = plainObject(rawData);
    const checkCard = (target = null) => {
        if (!isIndex(cardIndex, player.hand.length) ||
            !logic.getValidCardsForAction(seat, action, target).includes(cardIndex)) {
            throw new RuleError('Ця карта не підходить для дії');
        }
    };
    let result;
    let message;

    switch (action) {
        case ACTIONS.BUILD: {
            const target = logic.getValidBuildTargets(seat).find(t =>
                t.cityId === data.cityId && t.slotIndex === data.slotIndex && t.industryType === data.industryType);
            if (!target) throw new RuleError('Тут не можна будувати');
            checkCard(target);
            result = logic.executeBuild(seat, target.cityId, target.slotIndex, target.industryType, cardIndex);
            const place = (CITIES[target.cityId] || BREWERY_FARMS[target.cityId]).name;
            message = `будує: ${INDUSTRY_DISPLAY[target.industryType].name} — ${place}`;
            break;
        }
        case ACTIONS.NETWORK: {
            const double = data.connectionId2 !== undefined && data.connectionId2 !== null;
            if (double) {
                const plan = logic.executeNetworkDouble(seat, data.connectionId, data.connectionId2, null, true);
                if (!plan.success) throw new RuleError(plan.message);
                checkCard();
                result = logic.executeNetworkDouble(seat, data.connectionId, data.connectionId2, cardIndex);
            } else {
                if (!logic.getValidNetworkTargets(seat).some(t => t.connectionId === data.connectionId)) {
                    throw new RuleError('Це сполучення збудувати не можна');
                }
                checkCard();
                result = logic.executeNetwork(seat, data.connectionId, cardIndex);
            }
            message = result.message;
            break;
        }
        case ACTIONS.DEVELOP: {
            const type2 = data.industryType2 || null;
            validateDevelop(state, logic, seat, data.industryType1, type2);
            checkCard();
            result = logic.executeDevelop(seat, data.industryType1, type2, cardIndex);
            message = result.message;
            break;
        }
        case ACTIONS.SELL: {
            const plan = Array.isArray(data.sellPlan) ? data.sellPlan.map(plainObject) : [];
            const keys = plan.map(entry => entry.key);
            const sellable = logic.getValidSellTargets(seat).map(t => t.key);
            if (!keys.length || new Set(keys).size !== keys.length || !keys.every(k => sellable.includes(k))) {
                throw new RuleError('Ці підприємства зараз не продати');
            }
            checkCard();
            result = logic.executeSell(
                seat,
                plan.map(entry => ({ key: entry.key, useMerchantBeer: entry.useMerchantBeer === true })),
                cardIndex,
                { autoResolveDevelop: player.isAI });
            // executeSell skips a tile it cannot pay beer for, after possibly
            // spending a merchant barrel on it. Refuse the whole sale instead.
            if (result.success && !keys.every(k => state.boardIndustries[k].flipped)) {
                throw new RuleError('Бракує пива, щоб продати все одразу');
            }
            message = result.message;
            break;
        }
        case ACTIONS.LOAN:
            checkCard();
            result = logic.executeLoan(seat, cardIndex);
            message = `бере позику £${LOAN_AMOUNT}`;
            break;
        case ACTIONS.SCOUT: {
            const cards = Array.isArray(data.scoutCards) ? data.scoutCards : [];
            if (!logic.canScout(seat)) throw new RuleError('Зараз розвідка недоступна');
            if (cards.length !== 3 || new Set(cards).size !== 3 || !cards.every(c => isIndex(c, player.hand.length))) {
                throw new RuleError('Виберіть 3 різні карти');
            }
            result = logic.executeScout(seat, cards);
            message = 'проводить розвідку (отримує джокерів)';
            break;
        }
        case ACTIONS.PASS:
            checkCard();
            result = logic.executePass(seat, cardIndex);
            message = 'пасує';
            break;
        default:
            throw new RuleError('Невідома дія');
    }

    if (!result.success) throw new RuleError(result.message);
    return { message, bonus: result.pendingDevelopBonuses || 0 };
}

function addLog(game, playerId, message, type = 'action') {
    game.log.unshift({ playerId, message, type, timestamp: Date.now() });
    game.log.length = Math.min(game.log.length, 100);
}

// After an action: the turn only passes once the player confirms it, so that
// it can still be taken back and no new cards are seen before that.
function endAction(game) {
    const { state } = game;
    const turnEnds = state.actionsThisTurn + 1 >= state.actionsPerTurn || state.currentPlayer.hand.length === 0;
    if (turnEnds) game.turnDone = true;
    else finishAction(game);
}

function confirmTurn(game, seat) {
    assertTurn(game, seat);
    if (!game.turnDone) throw new RuleError('У вас ще є дії');
    game.turnDone = false;
    const start = game.undo?.[0]?.state;
    const actions = game.turnActions || [];
    const done = cloneState(game.state);
    game.undo = [];
    game.turnActions = [];
    finishAction(game);
    // A turn saved by an older version has no starting point to compare with
    if (!start) return;
    game.turns ||= [];
    const id = (game.turns[0]?.id || 0) + 1;
    game.turns.unshift({ id, ...summarizeTurn(start, done, game.state, seat, actions) });
    game.turns.length = Math.min(game.turns.length, 12);
}

function undoAction(game, seat) {
    assertTurn(game, seat);
    const before = (game.undo || []).pop();
    if (!before) throw new RuleError('Нічого скасовувати');
    game.state = before.state;
    game.turnActions?.splice(before.actionCount ?? 0);
    game.log = before.log;
    game.pendingBonus = null;
    game.turnDone = false;
}

// Same sequence as UIManager.finishTurnStep() in the one-device game.
function finishAction(game) {
    const { state } = game;
    const before = state.currentPlayerId;
    const turnResult = state.advanceTurn();
    for (const event of state.lastRoundEvents || []) addLog(game, event.playerId, event.message);
    state.lastRoundEvents = [];

    if (turnResult === 'endCanalEra') {
        addLog(game, null, 'Підрахунок епохи каналів', 'era');
        game.scoring = { id: 1, title: 'Епоху каналів завершено', scores: state.endCanalEra() };
        addLog(game, null, 'Епоха залізниць', 'era');
    } else if (turnResult === 'endGame') {
        addLog(game, null, 'Фінальний підрахунок', 'era');
        game.scoring = { id: 2, title: 'Епоху залізниць завершено', scores: state.endGame() };
    } else if (state.currentPlayerId !== before) {
        addLog(game, null, `Хід: ${state.currentPlayer.name}`, 'system');
    }
}

function assertTurn(game, seat) {
    if (game.state.gameOver) throw new RuleError('Гру завершено');
    if (game.state.currentPlayerId !== seat) throw new RuleError('Зараз не ваш хід');
}

function performAction(game, seat, { action, data, cardIndex }) {
    assertTurn(game, seat);
    if (game.pendingBonus) throw new RuleError('Спершу виберіть бонус комерсанта');
    if (game.turnDone) throw new RuleError('Підтвердіть або скасуйте свій хід');

    // Work on a copy, so a rejected action leaves no trace.
    const next = cloneState(game.state);
    const { message, bonus } = applyAction(next, seat, action, data, cardIndex);
    // `game.state` itself is left untouched, so it can serve as the undo point.
    (game.turnActions ||= []);
    (game.undo ||= []).push({ state: game.state, log: game.log.slice(), actionCount: game.turnActions.length });
    const spent = (next.moneySpentThisRound[seat] || 0) - (game.state.moneySpentThisRound[seat] || 0);
    game.turnActions.push({ text: message, spent });
    game.state = next;
    addLog(game, seat, message);

    if (bonus > 0 && new GameLogic(next).getDevelopableTypes(seat).length > 0) {
        game.pendingBonus = { seat, count: bonus };
        return;
    }
    endAction(game);
}

// type: an industry type to remove from the mat for free, or 'skip'.
function resolveBonus(game, seat, type) {
    assertTurn(game, seat);
    if (!game.pendingBonus) throw new RuleError('Немає бонусу');
    const logic = new GameLogic(game.state);
    if (type === 'skip') {
        game.pendingBonus = null;
    } else {
        if (!logic.getDevelopableTypes(seat).some(t => t.type === type)) {
            throw new RuleError('Цей жетон не можна модернізувати');
        }
        const [removed] = logic.applyFreeDevelop(seat, 1, type);
        addLog(game, seat, `бонус комерсанта: модернізує ${removed}`);
        (game.turnActions ||= []).push({ text: `бонус комерсанта: модернізує ${removed}`, spent: 0 });
        game.pendingBonus.count--;
        if (game.pendingBonus.count <= 0 || logic.getDevelopableTypes(seat).length === 0) game.pendingBonus = null;
    }
    if (!game.pendingBonus) endAction(game);
}

function isAITurn(game) {
    return !game.state.gameOver && game.state.currentPlayer.isAI;
}

function performAITurn(game) {
    const seat = game.state.currentPlayerId;
    let move = { action: ACTIONS.PASS, data: {}, cardIndex: 0 };
    try {
        const d = AIPlayer.chooseAction(game.state, new GameLogic(game.state), seat, game.state.currentPlayer.aiDifficulty);
        move = { action: d.action, data: d.pendingData, cardIndex: d.cardIndex };
        performAction(game, seat, move);
    } catch (error) {
        if (!(error instanceof RuleError)) console.error('AI move failed', error);
        performAction(game, seat, { action: ACTIONS.PASS, data: {}, cardIndex: 0 });
    }
    // Bots have nothing to reconsider.
    if (game.turnDone) confirmTurn(game, seat);
}

// What one seat may see: other hands and the deck are reduced to their size.
function viewFor(game, seat) {
    const hidden = count => Array.from({ length: count }, () => ({ type: 'hidden', name: '' }));
    return {
        state: {
            ...game.state,
            drawDeck: hidden(game.state.drawDeck.length),
            players: game.state.players.map(p => (p.id === seat ? p : { ...p, hand: hidden(p.hand.length) })),
        },
        log: game.log,
        pendingBonus: game.pendingBonus && game.pendingBonus.seat === seat ? game.pendingBonus : null,
        scoring: game.scoring,
        turns: game.turns || [],
        turnDone: Boolean(game.turnDone) && game.state.currentPlayerId === seat,
        canUndo: Boolean(game.undo?.length) && game.state.currentPlayerId === seat,
    };
}

function reviveGame(plain) {
    const undo = (plain.undo || []).map(step => ({ ...step, state: reviveState(step.state) }));
    return { ...plain, state: reviveState(plain.state), undo };
}

module.exports = {
    RuleError, GameLogic, AIPlayer, ACTIONS, CONNECTIONS,
    createGame, performAction, resolveBonus, confirmTurn, undoAction, isAITurn, performAITurn, viewFor, reviveGame,
};
