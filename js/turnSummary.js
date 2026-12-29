// ============================================================================
// What one turn changed, in words. Shared by the game page and the server, so
// it only ever reads public information: no hands, no deck.
// ============================================================================

// A plain copy of a state that can be compared later. (GameState.toJSON() is
// only a debugging summary, hence the spread.)
function copyGameState(state) {
    return Object.assign(Object.create(GameState.prototype), JSON.parse(JSON.stringify({ ...state })));
}

function placeOfKey(key) {
    const id = key.split('_')[0];
    return (CITIES[id] || BREWERY_FARMS[id] || MERCHANTS[id])?.name || id;
}

function allTiles(state) {
    const farms = Object.entries(state.breweryFarmTiles).filter(([, tile]) => tile);
    return new Map([...Object.entries(state.boardIndustries), ...farms]);
}

function playerChanges(before, after) {
    const lines = [];
    after.players.forEach((player, id) => {
        const old = before.players[id];
        const parts = [];
        if (old.money !== player.money) parts.push(`гроші £${old.money} → £${player.money}`);
        const [from, to] = [before.getIncomeLevel(id), after.getIncomeLevel(id)];
        if (from !== to) parts.push(`прибуток ${from} → ${to}`);
        if (old.vp !== player.vp) parts.push(`ПО ${old.vp} → ${player.vp}`);
        if (parts.length) lines.push(`${player.name}: ${parts.join(', ')}`);
    });
    return lines;
}

function boardChanges(before, after) {
    const lines = [];
    const [was, now] = [allTiles(before), allTiles(after)];
    const title = (key, tile) =>
        `${INDUSTRY_DISPLAY[tile.type].name} рів. ${tile.tileData.level} (${after.players[tile.playerId].name}, ${placeOfKey(key)})`;

    for (const [key, tile] of now) {
        const old = was.get(key);
        const fresh = !old || old.playerId !== tile.playerId || old.type !== tile.type ||
            old.tileData.level !== tile.tileData.level;
        if (fresh) {
            if (old) lines.push(`Замінено: ${title(key, old)}`);
            lines.push(`Збудовано: ${title(key, tile)}` +
                (tile.resourceCubes ? `, на жетоні ${tile.resourceCubes}` : ''));
        } else if (old.resourceCubes !== tile.resourceCubes) {
            const what = tile.type === INDUSTRY_TYPES.BREWERY ? 'пиво'
                : tile.type === INDUSTRY_TYPES.COAL_MINE ? 'вугілля' : 'залізо';
            lines.push(`${title(key, tile)}: ${what} ${old.resourceCubes} → ${tile.resourceCubes}`);
        }
        if (tile.flipped && (fresh || !old.flipped)) lines.push(`Перевернуто: ${title(key, tile)}`);
    }
    return lines;
}

function marketChanges(before, after) {
    const lines = [];
    for (const [name, cubes, price] of [['Вугілля', 'coalMarket', 'getCoalPrice'], ['Залізо', 'ironMarket', 'getIronPrice']]) {
        if (before[cubes] === after[cubes]) continue;
        const [from, to] = [before[price](), after[price]()];
        lines.push(`${name} на ринку: ${before[cubes]} → ${after[cubes]}` +
            (from === to ? ` (ціна £${to})` : ` (ціна £${from} → £${to})`));
    }
    return lines;
}

// `start`: before the first action; `done`: after the last one; `end`: after
// the turn has passed, which may have closed the round or the era.
function summarizeTurn(start, done, end, seat, actions) {
    const roundOver = end.round !== done.round || end.era !== done.era || end.gameOver;
    return {
        seat,
        round: start.round,
        actions,
        changes: [...playerChanges(start, done), ...boardChanges(start, done), ...marketChanges(start, done)],
        roundEnd: roundOver ? playerChanges(done, end) : [],
    };
}
