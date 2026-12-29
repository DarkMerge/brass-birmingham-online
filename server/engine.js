'use strict';
// Runs the game's own browser scripts on the server, so that the rules exist
// in exactly one place (js/). Everything here is authoritative: a client only
// ever sends an intent, and performAction() checks it before applying it.

const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');

const ROOT = path.join(__dirname, '..');
const SCRIPTS = ['js/gameData.js', 'js/gameState.js', 'js/gameLogic.js', 'js/aiPlayer.js'];

const context = vm.createContext({ console });
for (const file of SCRIPTS) {
    vm.runInContext(fs.readFileSync(path.join(ROOT, file), 'utf8'), context, { filename: file });
}
const { GameState, GameLogic, AIPlayer, ACTIONS, CITIES, BREWERY_FARMS, INDUSTRY_DISPLAY, LOAN_AMOUNT } =
    vm.runInContext(
        '({ GameState, GameLogic, AIPlayer, ACTIONS, CITIES, BREWERY_FARMS, INDUSTRY_DISPLAY, LOAN_AMOUNT })',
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
            { playerId: null, message: 'Canal Era', type: 'era', timestamp: Date.now() },
            { playerId: null, message: `Game started with ${players.length} players`, type: 'system', timestamp: Date.now() },
        ],
        pendingBonus: null, // { seat, count }: free develops the seller still has to pick
        scoring: null,      // { id, title, scores } of the latest era scoring
    };
}

const isIndex = (value, length) => Number.isInteger(value) && value >= 0 && value < length;
const plainObject = value => (value && typeof value === 'object' && !Array.isArray(value) ? value : {});

function validateDevelop(state, logic, seat, type1, type2) {
    const developable = logic.getDevelopableTypes(seat).map(t => t.type);
    if (!developable.includes(type1)) throw new RuleError('That tile cannot be developed');
    if (type2 === null) return;
    if (type2 === type1) {
        const second = state.players[seat].industryTiles[type1].filter(t => !t.used)[1];
        if (!second || !second.canDevelop) throw new RuleError('The second tile cannot be developed');
    } else if (!developable.includes(type2)) {
        throw new RuleError('The second tile cannot be developed');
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
            throw new RuleError('That card cannot be used for this action');
        }
    };
    let result;
    let message;

    switch (action) {
        case ACTIONS.BUILD: {
            const target = logic.getValidBuildTargets(seat).find(t =>
                t.cityId === data.cityId && t.slotIndex === data.slotIndex && t.industryType === data.industryType);
            if (!target) throw new RuleError('You cannot build there');
            checkCard(target);
            result = logic.executeBuild(seat, target.cityId, target.slotIndex, target.industryType, cardIndex);
            const place = (CITIES[target.cityId] || BREWERY_FARMS[target.cityId]).name;
            message = `built ${INDUSTRY_DISPLAY[target.industryType].name} in ${place}`;
            break;
        }
        case ACTIONS.NETWORK: {
            if (!logic.getValidNetworkTargets(seat).some(t => t.connectionId === data.connectionId)) {
                throw new RuleError('You cannot build that link');
            }
            checkCard();
            if (data.connectionId2 !== undefined && data.connectionId2 !== null) {
                if (!logic.getValidSecondRailLinks(seat, data.connectionId)
                    .some(t => t.connectionId === data.connectionId2)) {
                    throw new RuleError('You cannot build that second link');
                }
                result = logic.executeNetworkDouble(seat, data.connectionId, data.connectionId2, cardIndex);
            } else {
                result = logic.executeNetwork(seat, data.connectionId, cardIndex);
            }
            message = result.message.replace(/^Built /, 'built ');
            break;
        }
        case ACTIONS.DEVELOP: {
            const type2 = data.industryType2 || null;
            validateDevelop(state, logic, seat, data.industryType1, type2);
            checkCard();
            result = logic.executeDevelop(seat, data.industryType1, type2, cardIndex);
            message = result.message.toLowerCase();
            break;
        }
        case ACTIONS.SELL: {
            const plan = Array.isArray(data.sellPlan) ? data.sellPlan.map(plainObject) : [];
            const keys = plan.map(entry => entry.key);
            const sellable = logic.getValidSellTargets(seat).map(t => t.key);
            if (!keys.length || new Set(keys).size !== keys.length || !keys.every(k => sellable.includes(k))) {
                throw new RuleError('Those industries cannot be sold');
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
                throw new RuleError('Not enough beer to sell all of those at once');
            }
            message = result.message.toLowerCase();
            break;
        }
        case ACTIONS.LOAN:
            checkCard();
            result = logic.executeLoan(seat, cardIndex);
            message = `took £${LOAN_AMOUNT} loan`;
            break;
        case ACTIONS.SCOUT: {
            const cards = Array.isArray(data.scoutCards) ? data.scoutCards : [];
            if (!logic.canScout(seat)) throw new RuleError('You cannot scout now');
            if (cards.length !== 3 || new Set(cards).size !== 3 || !cards.every(c => isIndex(c, player.hand.length))) {
                throw new RuleError('Choose 3 different cards to discard');
            }
            result = logic.executeScout(seat, cards);
            message = 'scouted (gained wild cards)';
            break;
        }
        case ACTIONS.PASS:
            checkCard();
            result = logic.executePass(seat, cardIndex);
            message = 'passed';
            break;
        default:
            throw new RuleError('Unknown action');
    }

    if (!result.success) throw new RuleError(result.message);
    return { message, bonus: result.pendingDevelopBonuses || 0 };
}

function addLog(game, playerId, message, type = 'action') {
    game.log.unshift({ playerId, message, type, timestamp: Date.now() });
    game.log.length = Math.min(game.log.length, 100);
}

// Same sequence as UIManager.completeAction() in the one-device game.
function finishAction(game) {
    const { state } = game;
    const before = state.currentPlayerId;
    const turnResult = state.advanceTurn();
    for (const event of state.lastRoundEvents || []) addLog(game, event.playerId, event.message);
    state.lastRoundEvents = [];

    if (turnResult === 'endCanalEra') {
        addLog(game, null, 'Canal Era Scoring', 'era');
        game.scoring = { id: 1, title: 'Canal Era Complete', scores: state.endCanalEra() };
        addLog(game, null, 'Rail Era', 'era');
    } else if (turnResult === 'endGame') {
        addLog(game, null, 'Final Scoring', 'era');
        game.scoring = { id: 2, title: 'Rail Era Complete', scores: state.endGame() };
    } else if (state.currentPlayerId !== before) {
        addLog(game, null, `${state.currentPlayer.name}'s turn`, 'system');
    }
}

function assertTurn(game, seat) {
    if (game.state.gameOver) throw new RuleError('The game is over');
    if (game.state.currentPlayerId !== seat) throw new RuleError('It is not your turn');
}

function performAction(game, seat, { action, data, cardIndex }) {
    assertTurn(game, seat);
    if (game.pendingBonus) throw new RuleError('Choose your merchant bonus first');

    // Work on a copy, so a rejected action leaves no trace.
    const next = cloneState(game.state);
    const { message, bonus } = applyAction(next, seat, action, data, cardIndex);
    game.state = next;
    addLog(game, seat, message);

    if (bonus > 0 && new GameLogic(next).getDevelopableTypes(seat).length > 0) {
        game.pendingBonus = { seat, count: bonus };
        return;
    }
    finishAction(game);
}

// type: an industry type to remove from the mat for free, or 'skip'.
function resolveBonus(game, seat, type) {
    assertTurn(game, seat);
    if (!game.pendingBonus) throw new RuleError('There is no bonus to use');
    const logic = new GameLogic(game.state);
    if (type === 'skip') {
        game.pendingBonus = null;
    } else {
        if (!logic.getDevelopableTypes(seat).some(t => t.type === type)) {
            throw new RuleError('That tile cannot be developed');
        }
        const [removed] = logic.applyFreeDevelop(seat, 1, type);
        addLog(game, seat, `used merchant bonus: developed ${removed}`);
        game.pendingBonus.count--;
        if (game.pendingBonus.count <= 0 || logic.getDevelopableTypes(seat).length === 0) game.pendingBonus = null;
    }
    if (!game.pendingBonus) finishAction(game);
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
    };
}

function reviveGame(plain) {
    return { ...plain, state: reviveState(plain.state) };
}

module.exports = {
    RuleError, GameLogic, AIPlayer, ACTIONS,
    createGame, performAction, resolveBonus, isAITurn, performAITurn, viewFor, reviveGame,
};
