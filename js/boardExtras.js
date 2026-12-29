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

    return { SIZE, NAMES, MARKET_ROWS, COAL_X, IRON_X, PILES, BARRELS };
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
        this.svg.appendChild(layer);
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
