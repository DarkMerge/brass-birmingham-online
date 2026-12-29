// ============================================================================
// Brass: Birmingham - What the printed board cannot show by itself
// ============================================================================
// Ukrainian town names, market cubes, the card piles and the turn order.
// Positions are pixels of assets/board.jpg as a 1932x1932 picture, so all of
// this is drawn only when the board artwork is in use.
// ============================================================================

const BoardExtras = (() => {
    const SIZE = 1932;

    // Centre and width of each printed name banner.
    const NAMES = {
        warrington: [536, 131, 172], leek: [1070, 206, 112], belper: [1451, 233, 126],
        stokeOnTrent: [798, 345, 192], nottingham: [1745, 253, 180], uttoxeter: [1092, 516, 164],
        stone: [591, 550, 118], derby: [1471, 566, 136], stafford: [775, 732, 140],
        burtonOnTrent: [1320, 785, 226], cannock: [919, 928, 138], tamworth: [1351, 1030, 154],
        shrewsbury: [172, 1011, 178], wolverhampton: [714, 1108, 210], coalbrookdale: [448, 1192, 190],
        walsall: [1027, 1153, 128], nuneaton: [1527, 1227, 148], dudley: [807, 1345, 122],
        birmingham: [1221, 1416, 172], coventry: [1586, 1480, 142], kidderminster: [671, 1546, 188],
        redditch: [1130, 1647, 128], oxford: [1437, 1628, 150], gloucester: [987, 1776, 164],
        worcester: [697, 1795, 152],
    };

    // Market spaces, cheapest first: two per price.
    const MARKET_ROWS = [1001, 942, 884, 827, 771, 712, 653];
    const COAL_X = [1631, 1673];
    const IRON_X = [1737, 1779];

    // The three hanging boards, top to bottom.
    const PILES = [298, 559, 818];
    // The barrels numbered 1-4.
    const BARRELS = [1320, 1467, 1617, 1760];

    // The progress track: centres of the 100 numbered spaces round the edge.
    // 0-24 run up the left side, 25-48 along the top, 49-72 down the right
    // side and 73-99 back along the bottom.
    const TRACK = [
        ...[1794,1724,1656,1585,1515,1447,1379,1309,1240,1170,1098,1018,958,883,829,743,684,610,550,471,412,332,274,195,137].map(y => [29, y]),
        ...[126,181,261,316,401,456,560,615,671,784,839,896,1010,1065,1119,1231,1287,1342,1461,1516,1572,1681,1738,1793].map(x => [x, 31]),
        ...[159,215,270,384,437,492,604,660,722,831,889,940,1057,1112,1170,1228,1325,1387,1440,1498,1612,1663,1716,1774].map(y => [1901, y]),
        ...[1801,1746,1691,1636,1538,1483,1427,1372,1276,1221,1166,1111,1021,966,911,856,760,706,651,596,498,440,388,331,239,184,129].map(x => [x, 1901]),
    ];

    // Printed merchant spaces and the barrel space that belongs to each.
    const MERCHANT_SPACES = {
        warrington: { spaces: [[493, 248], [584, 248]], barrels: [[475, 315], [602, 315]] },
        nottingham: { spaces: [[1703, 370], [1794, 370]], barrels: [[1685, 442], [1812, 442]] },
        shrewsbury: { spaces: [[173, 1138]], barrels: [[245, 1117]] },
        gloucester: { spaces: [[1123, 1797], [1213, 1797]], barrels: [[1104, 1722], [1232, 1722]] },
        oxford: { spaces: [[1553, 1650], [1644, 1650]], barrels: [[1533, 1575], [1662, 1575]] },
    };

    return { SIZE, NAMES, MARKET_ROWS, COAL_X, IRON_X, PILES, BARRELS, TRACK, MERCHANT_SPACES };
})();

Object.assign(BoardRenderer.prototype, {
    // From artwork pixels to board units.
    ax(x) { return x * this.W / BoardExtras.SIZE; },
    ay(y) { return y * this.H / BoardExtras.SIZE; },

    drawExtras() {
        this.svg.querySelector('#extras-layer')?.remove();
        if (!this.assetURL || !this.state) return;
        const layer = this.createGroup({ id: 'extras-layer', 'pointer-events': 'none' });
        this.drawTownNames(layer);
        this.drawMarketCubes(layer);
        this.drawCardPiles(layer);
        this.drawTurnOrder(layer);
        this.drawProgressMarkers(layer);
        this.svg.appendChild(layer);
    },

    // Frames whole locations (spaces and name) while a card is hovered.
    showLocations(ids) {
        this.clearLocations();
        if (!this.assetURL || !ids.length) return;
        const layer = this.createGroup({ id: 'hover-layer', 'pointer-events': 'none' });
        const S = this.citySlotSize, SH = this.citySlotH;
        for (const id of ids) {
            const spaces = isBreweryFarm(id)
                ? [[this.pos(id).x, this.pos(id).y]]
                : (BoardAssets.slotPositions(id, this.layout) || []).map(([x, y]) => [x * this.W, y * this.H]);
            const xs = [], ys = [];
            for (const [x, y] of spaces) { xs.push(x - S / 2, x + S / 2); ys.push(y - SH / 2, y + SH / 2); }
            const name = BoardExtras.NAMES[id];
            if (name) {
                const [x, y, width] = name;
                xs.push(this.ax(x - width / 2), this.ax(x + width / 2));
                ys.push(this.ay(y + 17));
            }
            if (!xs.length) continue;
            const left = Math.min(...xs) - 6, top = Math.min(...ys) - 6;
            layer.appendChild(this.createElement('rect', {
                x: left, y: top, width: Math.max(...xs) + 6 - left, height: Math.max(...ys) + 6 - top,
                rx: 9, class: 'location-hover', 'data-location': id,
            }));
        }
        this.svg.appendChild(layer);
    },

    clearLocations() {
        this.svg.querySelector('#hover-layer')?.remove();
    },

    drawTownNames(layer) {
        for (const [id, [x, y, width]] of Object.entries(BoardExtras.NAMES)) {
            const place = CITIES[id] || MERCHANTS[id];
            if (!place) continue;
            const colors = CITIES[id] && REGION_COLORS[CITIES[id].region];
            const w = this.ax(width), h = this.ay(33);
            layer.appendChild(this.createElement('rect', {
                x: this.ax(x) - w / 2, y: this.ay(y) - h / 2, width: w, height: h, rx: 1.5,
                fill: colors ? colors.fill : '#d9d3c4',
                stroke: colors ? colors.border : '#6d6658', 'stroke-width': 0.8,
            }));
            const size = Math.min(10.5, w / (place.name.length * 0.66));
            layer.appendChild(this.text(place.name.toUpperCase(), {
                x: this.ax(x), y: this.ay(y) + 0.4, class: 'board-name',
                'text-anchor': 'middle', 'dominant-baseline': 'central',
                'font-size': size.toFixed(1), fill: colors ? '#f4ead0' : '#221c12',
            }));
        }
    },

    drawCube(layer, x, y, kind) {
        const [top, left, right] = kind === 'coal'
            ? ['#77777c', '#37373b', '#19191c'] : ['#ffb253', '#dd7f1f', '#98540c'];
        const r = 8;
        const face = (points, fill) => layer.appendChild(this.createElement('polygon', {
            points: points.map(([dx, dy]) => `${x + dx * r},${y + dy * r}`).join(' '),
            fill, stroke: '#e8d9ae', 'stroke-width': 0.4,
        }));
        face([[0, -1], [1, -0.5], [0, 0], [-1, -0.5]], top);
        face([[-1, -0.5], [0, 0], [0, 1], [-1, 0.5]], left);
        face([[1, -0.5], [0, 0], [0, 1], [1, 0.5]], right);
    },

    drawMarketCubes(layer) {
        for (const [kind, prices, count, columns] of [
            ['coal', COAL_MARKET_PRICES, this.state.coalMarket, BoardExtras.COAL_X],
            ['iron', IRON_MARKET_PRICES, this.state.ironMarket, BoardExtras.IRON_X],
        ]) {
            // Cubes leave the cheapest spaces first.
            for (let i = prices.length - count; i < prices.length; i++) {
                this.drawCube(layer, this.ax(columns[i % 2]), this.ay(BoardExtras.MARKET_ROWS[Math.floor(i / 2)]), kind);
            }
        }
    },

    drawCardPiles(layer) {
        const piles = [
            ['Джокери-локації', this.state.wildLocationPile, 'assets/cards/wild-location.jpg'],
            ['Джокери-підприємства', this.state.wildIndustryPile, 'assets/cards/wild-industry.jpg'],
            ['Колода', this.state.drawDeck.length, BoardAssets.cardBackUrl()],
        ];
        piles.forEach(([label, count, art], i) => {
            const cx = this.ax(266), cy = this.ay(BoardExtras.PILES[i]);
            const h = this.ay(176), w = h * 500 / 702;
            // A few offset cards underneath read as a stack.
            for (let k = Math.min(3, count) - 1; k >= 0; k--) {
                layer.appendChild(this.createElement('image', {
                    x: cx - w / 2 + k * 2, y: cy - h / 2 - 6 - k * 2, width: w, height: h,
                    href: art, preserveAspectRatio: 'none',
                }));
            }
            layer.appendChild(this.text(`${label}: ${count}`, {
                x: cx, y: cy + h / 2 + 4, class: 'board-name',
                'text-anchor': 'middle', 'dominant-baseline': 'central',
                'font-size': '9.5', fill: '#f0e2bc',
            }));
        });
    },

    // Victory point markers are hexagons and income markers are discs marked £,
    // as both kinds share the same spaces.
    drawProgressMarkers(layer) {
        const spaces = new Map();
        const put = (space, marker) => {
            const at = Math.max(0, Math.floor(space)) % BoardExtras.TRACK.length;
            if (!spaces.has(at)) spaces.set(at, []);
            spaces.get(at).push(marker);
        };
        for (const player of this.state.players) put(player.incomeSpace, { player, income: true });
        for (const player of this.state.players) put(player.vp, { player, income: false });

        for (const [at, markers] of spaces) {
            const [px, py] = BoardExtras.TRACK[at];
            // Markers sharing a space sit side by side, so that all stay visible.
            const columns = markers.length === 1 ? 1 : markers.length <= 4 ? 2 : 3;
            const r = [11, 7.2, 5.6][columns - 1];
            const rows = Math.ceil(markers.length / columns);
            markers.forEach(({ player, income }, i) => {
                const x = this.ax(px) + (i % columns - (columns - 1) / 2) * r * 1.85;
                const y = this.ay(py) + (Math.floor(i / columns) - (rows - 1) / 2) * r * 1.85;
                const g = this.createGroup({
                    class: `track-marker ${income ? 'income' : 'vp'}-marker`, filter: 'url(#tileShadow)',
                    'pointer-events': 'visiblePainted',
                });
                const title = this.createElement('title', {});
                title.textContent = income
                    ? `${player.name}: прибуток ${this.state.getIncomeLevel(player.id)} (поділка ${player.incomeSpace})`
                    : `${player.name}: ${player.vp} ПО`;
                g.appendChild(title);
                const style = { fill: player.color, stroke: '#14110c', 'stroke-width': r > 6 ? 1.6 : 1.1 };
                const points = [...Array(6).keys()]
                    .map(k => `${x + r * 1.08 * Math.cos(k * Math.PI / 3)},${y + r * 1.08 * Math.sin(k * Math.PI / 3)}`);
                g.appendChild(income
                    ? this.createElement('circle', { cx: x, cy: y, r, ...style })
                    : this.createElement('polygon', { points: points.join(' '), ...style }));
                const ink = player.colorName === 'White' ? '#221c12' : '#fff';
                const label = this.text(income ? '£' : [...player.name][0].toUpperCase(), {
                    x, y: y + 0.5, 'text-anchor': 'middle', 'dominant-baseline': 'central',
                    'font-size': String(Math.round(r * 1.25)), 'font-weight': '700', fill: ink,
                });
                label.style.fontFamily = "'Source Sans 3', sans-serif";
                g.appendChild(label);
                layer.appendChild(g);
            });
        }
    },

    drawTurnOrder(layer) {
        this.state.turnOrder.forEach((playerId, i) => {
            const player = this.state.players[playerId];
            const x = this.ax(190), y = this.ay(BoardExtras.BARRELS[i]) - 8;
            const active = i === this.state.currentPlayerIndex;
            layer.appendChild(this.createElement('circle', {
                cx: x, cy: y, r: 18, fill: player.color,
                stroke: active ? '#ffe28a' : '#14110c', 'stroke-width': active ? 4 : 2,
            }));
            const ink = player.colorName === 'White' ? '#221c12' : '#fff';
            layer.appendChild(this.text([...player.name][0].toUpperCase(), {
                x, y: y + 1, class: 'board-name', 'text-anchor': 'middle',
                'dominant-baseline': 'central', 'font-size': '19', fill: ink,
            }));
            const spent = this.state.moneySpentThisRound[playerId] || 0;
            layer.appendChild(this.createElement('rect', {
                x: x - 56, y: y + 16, width: 112, height: 31, rx: 5,
                fill: 'rgba(15,12,8,0.92)', stroke: player.color, 'stroke-width': 2,
            }));
            const name = player.name.length > 12 ? `${player.name.slice(0, 11)}…` : player.name;
            for (const [line, dy, size, fill] of [
                [name, 24, 13, '#f4ead0'],
                [`${player.vp} ПО · £${spent}`, 39, 13, '#ffd86b'],
            ]) {
                const label = this.text(line, {
                    x, y: y + dy, class: 'board-name', 'text-anchor': 'middle',
                    'dominant-baseline': 'central', 'font-size': String(size), fill,
                });
                // Plain digits: in small capitals a zero reads as the letter o.
                if (dy > 30) label.style.fontFamily = "'Source Sans 3', sans-serif";
                layer.appendChild(label);
            }
        });
    },
});
