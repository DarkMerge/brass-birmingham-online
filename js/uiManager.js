// ============================================================================
// Brass: Birmingham - UI Manager
// Enhanced with phase bar, game log, turn transitions, card selection mode
// ============================================================================

class UIManager {
    constructor() {
        this.state = null;
        this.logic = null;
        this.renderer = null;
        this.selectedAction = null;
        this.selectedCard = null;
        this.actionStep = 0; // Multi-step action tracking
        this.pendingData = {}; // Data accumulated during multi-step actions
        this.gameLog = []; // Game log entries
        this.previousPlayerId = null; // Track player changes for transitions
        this.turnDone = false; // all actions taken, waiting for "confirm"
        this.undoStack = []; // the game before each action of this turn
        this.turnActions = []; // what was done in this turn: { text, spent }
        this.turnStart = null;
        this.turns = []; // summaries of the latest turns, newest first
    }

    init(gameState, gameLogic, boardRenderer) {
        this.state = gameState;
        this.logic = gameLogic;
        this.renderer = boardRenderer;

        this.bindEvents();
        this.addLogEntry(null, `Гра почалася, гравців: ${this.state.numPlayers}`, 'system');
        this.addLogEntry(null, `Епоха каналів`, 'era');
        this.previousPlayerId = this.state.currentPlayerId;
        this.refresh();
        this.runAITurnLoop(); // in case the first seat is AI-controlled
    }

    // Whose hand and mat are on screen, and may they act now? On one device
    // that is always the current player; OnlineUIManager overrides both.
    get viewerId() {
        return this.state.currentPlayerId;
    }

    canAct() {
        if (this.turnDone) return false;
        return !this.state.currentPlayer.isAI;
    }

    turnSubtitle(player) {
        return player.isAI ? 'Хід бота' : 'Ваш хід';
    }

    // ========================================================================
    // Event Binding
    // ========================================================================

    bindEvents() {
        // Action buttons
        document.querySelectorAll('.action-btn').forEach(btn => {
            btn.addEventListener('click', (e) => {
                const action = btn.dataset.action;
                this.onActionSelected(action);
            });
        });

        // Modal close
        document.getElementById('modal-close').addEventListener('click', () => this.closeModal());

        // Board click events (delegated)
        document.getElementById('game-board').addEventListener('click', (e) => {
            this.onBoardClick(e);
        });

        document.querySelectorAll('#zoom-controls button').forEach(btn => {
            btn.onclick = () => {
                const factor = Number(btn.dataset.zoom);
                if (!factor) return this.renderer.resetView();
                const box = this.renderer.svg.getBoundingClientRect();
                this.renderer.zoomAt(box.left + box.width / 2, box.top + box.height / 2, factor);
            };
        });

        // Phase bar cancel button
        if (typeof ActionIcons !== 'undefined') ActionIcons.mount();

        // Artwork is detected asynchronously; redraw the panels that use it.
        window.addEventListener('boardassets:ready', () => {
            if (!this.state) return;
            this.updateHand();
            this.updatePlayerMat();
            this.updateMarkets();
        });

        // The online subclass overrides these two to ask the server
        document.getElementById('undo-turn-btn').onclick = () => this.undoAction();
        document.getElementById('confirm-turn-btn').onclick = () => this.confirmTurn();

        document.getElementById('phase-cancel-btn').addEventListener('click', () => {
            this.cancelAction();
        });

        // Escape key to cancel action
        document.addEventListener('keydown', (e) => {
            if (e.key === 'Escape') {
                if (this.selectedAction) {
                    this.cancelAction();
                }
            }
        });
    }

    // ========================================================================
    // Refresh UI
    // ========================================================================

    refresh() {
        this.updateTopBar();
        this.updatePlayerPanels();
        this.updateHand();
        this.updateActionButtons();
        this.updatePlayerMat();
        this.updateMarkets();
        this.updatePhaseBar();
        this.renderTurns();
        this.renderer.fullUpdate(this.state);
    }

    updateTopBar() {
        const player = this.state.currentPlayer;
        document.getElementById('era-label').textContent =
            this.state.era === ERA.CANAL ? 'Епоха каналів' : 'Епоха залізниць';
        document.getElementById('round-label').textContent =
            `Раунд ${this.state.round} | Колода: ${this.state.drawDeck.length}`;

        const playerLabel = document.getElementById('current-player-label');
        playerLabel.textContent = `Хід: ${player.name}`;
        playerLabel.style.backgroundColor = player.color;
        playerLabel.style.color = player.colorName === 'White' ? '#1a1510' : 'white';

        const actionsLeft = this.turnDone ? 0 : this.state.actionsPerTurn - this.state.actionsThisTurn;
        document.getElementById('actions-remaining-label').textContent =
            `Дій лишилося: ${actionsLeft}`;

        // Market prices
        const coalPrice = this.state.getCoalPrice();
        const ironPrice = this.state.getIronPrice();
        document.getElementById('coal-price').textContent =
            coalPrice === Infinity ? 'Порожньо' : `£${coalPrice}`;
        document.getElementById('iron-price').textContent =
            ironPrice === Infinity ? 'Порожньо' : `£${ironPrice}`;
    }

    updatePlayerPanels() {
        const container = document.getElementById('player-panels');
        container.innerHTML = '';

        for (const player of this.state.players) {
            const isActive = player.id === this.state.currentPlayerId;
            const panel = document.createElement('div');
            panel.className = `player-panel${isActive ? ' active' : ''}`;
            // Set the left border color via the panel itself (CSS uses border-left)
            panel.style.borderLeftColor = player.color;

            panel.innerHTML = `
                <div class="player-panel-header">
                    <span class="player-panel-name" style="color: ${player.color}">${player.name}${player.isAI ? ' <span class="ai-chip">бот</span>' : ''}</span>
                    <span class="player-panel-vp">${player.vp} <span style="font-size:10px;font-weight:400;color:var(--text-muted)">ПО</span></span>
                </div>
                <div class="player-panel-stats">
                    <span class="player-panel-stat" title="Гроші" style="color:#c9a84c">£${player.money}</span>
                    <span class="player-panel-stat" title="Рівень прибутку">&#8679; ${this.state.getIncomeLevel(player.id)}</span>
                    <span class="player-panel-stat" title="Карти">${player.hand.length} карт</span>
                    <span class="player-panel-stat" title="Жетони сполучення">
                        ${this.state.era === ERA.CANAL ? player.linksRemaining.canal : player.linksRemaining.rail} спол.
                    </span>
                </div>
            `;
            container.appendChild(panel);
        }
    }

    cardTitle(card) {
        if (card.type === CARD_TYPES.WILD_LOCATION) return 'Джокер-локація';
        if (card.type === CARD_TYPES.WILD_INDUSTRY) return 'Джокер-підприємство';
        if (card.type === CARD_TYPES.LOCATION) return CITIES[card.location]?.name || card.name;
        return card.industryTypes.map(t => INDUSTRY_DISPLAY[t].name).join(' / ');
    }

    // Where a hovered card points: its own town, or, for wild and industry
    // cards, every place where that card can be used to build right now.
    cardLocations(idx) {
        const playerId = this.viewerId;
        const card = this.state.players[playerId].hand[idx];
        if (!card) return [];
        if (card.type === CARD_TYPES.LOCATION) return [card.location];
        const usable = this.logic.getValidBuildTargets(playerId).filter(target =>
            this.logic.getValidCardsForAction(playerId, ACTIONS.BUILD, target).includes(idx));
        return [...new Set(usable.map(target => target.cityId))];
    }

    bindCardHover(cardEl, idx) {
        cardEl.addEventListener('mouseenter', () => this.renderer.showLocations(this.cardLocations(idx)));
        cardEl.addEventListener('mouseleave', () => this.renderer.clearLocations());
    }

    updateHand() {
        const container = document.getElementById('player-hand');
        container.innerHTML = '';
        this.renderer?.clearLocations();

        const playerId = this.viewerId;
        const player = this.state.players[playerId];
        const inCardSelectMode = this.actionStep > 0 && this.selectedAction;

        // Get valid card indices for current action
        let validCardIndices = null;
        if (inCardSelectMode) {
            const target = this.selectedAction === ACTIONS.BUILD ? this.pendingData : null;
            validCardIndices = this.logic.getValidCardsForAction(playerId, this.selectedAction, target);
        }

        const cardArt = typeof BoardAssets !== 'undefined' && BoardAssets.cardsReady();

        player.hand.forEach((card, idx) => {
            const cardEl = document.createElement('div');
            cardEl.className = 'card';
            cardEl.dataset.index = idx;

            // With the printed card faces supplied locally, the card IS the
            // artwork — no drawn type/icon/name layout on top of it.
            const art = cardArt ? BoardAssets.cardUrl(card) : null;
            if (art) {
                cardEl.classList.add('card-art');
                if (card.type === CARD_TYPES.LOCATION) cardEl.classList.add('location-card');
                else if (card.type === CARD_TYPES.INDUSTRY) cardEl.classList.add('industry-card');
                else cardEl.classList.add('wild-card');
                const title = this.cardTitle(card);
                const artLabel = `<span class="card-art-label">${title}</span>`;
                cardEl.innerHTML = `<img src="${art}" alt="${title}" draggable="false">${artLabel}`;
                if (this.selectedCard === idx) cardEl.classList.add('selected');
                if (this.selectedAction === ACTIONS.SCOUT &&
                        this.pendingData.scoutCards && this.pendingData.scoutCards.includes(idx)) {
                    cardEl.classList.add('scout-queued');
                }
                if (inCardSelectMode && validCardIndices) {
                    cardEl.classList.add(validCardIndices.includes(idx) ? 'valid-discard' : 'invalid-discard');
                }
                cardEl.addEventListener('click', () => this.onCardClicked(idx));
                this.bindCardHover(cardEl, idx);
                container.appendChild(cardEl);
                return;
            }

            if (card.type === CARD_TYPES.LOCATION) {
                cardEl.classList.add('location-card');
                const city = CITIES[card.location];
                const regionColor = city ? REGION_COLORS[city.region]?.fill : '#4a4a4a';

                // Apply region color as background tint so cards are visually distinct by
                // region, matching the same region tint used on the board itself.
                if (regionColor) {
                    cardEl.style.borderColor = regionColor;
                    cardEl.style.boxShadow = `0 0 6px ${regionColor}55`;
                    cardEl.style.setProperty('--region-tint', `${regionColor}30`);
                }

                cardEl.innerHTML = `
                    <div class="card-type">Локація</div>
                    <div style="font-size:20px;margin:4px 0;">📍</div>
                    <div class="card-name">${this.cardTitle(card)}</div>
                `;
            } else if (card.type === CARD_TYPES.INDUSTRY) {
                cardEl.classList.add('industry-card');
                const isDual = card.industryTypes.length > 1;
                const display = INDUSTRY_DISPLAY[card.industryTypes[0]];
                cardEl.style.setProperty('--industry-ribbon-color', display.color);
                let iconHtml;
                if (isDual) {
                    // Dual "Cotton Mill or Manufacturer" card — show both icons
                    const icons = card.industryTypes
                        .map(t => IndustryIcons.renderMarkup(t, 20, 'full') || INDUSTRY_DISPLAY[t].icon)
                        .join('');
                    iconHtml = `<div style="display:flex;justify-content:center;gap:2px;">${icons}</div>`;
                } else {
                    const svgIcon = IndustryIcons.renderMarkup(card.industryTypes[0], 30, 'full');
                    iconHtml = svgIcon || `<div class="card-icon">${display.icon}</div>`;
                }
                cardEl.innerHTML = `
                    <div class="card-type">Підприємство</div>
                    ${iconHtml}
                    <div class="card-name">${this.cardTitle(card)}</div>
                `;
            } else if (card.type === CARD_TYPES.WILD_LOCATION) {
                cardEl.classList.add('wild-card');
                cardEl.innerHTML = `
                    <div class="card-type">Джокер</div>
                    <div class="card-icon">&#10038;</div>
                    <div class="card-name">Локація</div>
                `;
            } else if (card.type === CARD_TYPES.WILD_INDUSTRY) {
                cardEl.classList.add('wild-card');
                cardEl.innerHTML = `
                    <div class="card-type">Джокер</div>
                    <div class="card-icon">&#10040;</div>
                    <div class="card-name">Підприємство</div>
                `;
            }

            if (this.selectedCard === idx) {
                cardEl.classList.add('selected');
            }

            // Mark cards already queued for scout discard
            if (this.selectedAction === ACTIONS.SCOUT &&
                    this.pendingData.scoutCards && this.pendingData.scoutCards.includes(idx)) {
                cardEl.classList.add('scout-queued');
            }

            // Card selection mode visual states
            if (inCardSelectMode && validCardIndices) {
                if (validCardIndices.includes(idx)) {
                    cardEl.classList.add('valid-discard');
                } else {
                    cardEl.classList.add('invalid-discard');
                }
            }

            cardEl.addEventListener('click', () => this.onCardClicked(idx));
                this.bindCardHover(cardEl, idx);
            container.appendChild(cardEl);
        });

        // Toggle card-select-mode class on bottom panel
        const bottomPanel = document.getElementById('bottom-panel');
        if (inCardSelectMode) {
            bottomPanel.classList.add('card-select-mode');
        } else {
            bottomPanel.classList.remove('card-select-mode');
        }
    }

    updateActionButtons() {
        const playerId = this.viewerId;
        this.updateTurnControls();

        document.querySelectorAll('.action-btn').forEach(btn => {
            const action = btn.dataset.action;
            const canDo = !this.turnDone && this.logic.canPerformAction(action, playerId);
            btn.disabled = !canDo;
            btn.classList.toggle('active', this.selectedAction === action);

            // Disabled tooltips
            if (!canDo) {
                const reason = this.turnDone ? 'Підтвердіть або скасуйте хід'
                    : this.logic.getDisabledReason(action, playerId);
                btn.title = reason || 'Дія недоступна';
            } else {
                // Restore default tooltips
                const defaultTitles = {
                    build: 'Збудувати підприємство',
                    network: 'Прокласти канал або залізницю',
                    develop: 'Прибрати жетони нижчих рівнів',
                    sell: 'Продати тканину, товари або посуд',
                    loan: 'Взяти позику £30',
                    scout: 'Обміняти 3 карти на 2 джокери',
                    pass: 'Пас (скинути карту)',
                };
                btn.title = defaultTitles[action] || '';
            }
        });
    }

    updatePlayerMat() {
        const container = document.getElementById('player-mat');
        container.innerHTML = '';
        this.hideTilePreview();

        const remaining = this.state.getRemainingTiles(this.viewerId);

        for (const [type, data] of Object.entries(remaining)) {
            const display = INDUSTRY_DISPLAY[type];
            const div = document.createElement('div');
            div.className = 'mat-industry';

            let tilesHtml = '';
            const allTiles = this.state.players[this.viewerId].industryTiles[type];
            const chips = typeof BoardAssets !== 'undefined' && BoardAssets.tilesReady();
            const iconMarkup = chips ? null : IndustryIcons.renderMarkup(type, 24, 'full');
            const levels = [...new Set(allTiles.map(t => t.level))];
            const next = allTiles.find(t => !t.used);
            levels.forEach(level => {
                const group = allTiles.filter(t => t.level === level);
                const left = group.filter(t => !t.used).length;
                const tile = group[0];
                const cls = 'mat-tile ' + (left ? 'available' : 'used') +
                            (next && next.level === level ? ' next' : '');
                const badge = left > 1 ? `<span class="mat-tile-count">×${left}</span>` : '';
                if (chips) {
                    // The chip face already carries its level and industry.
                    const art = BoardAssets.tileUrl(type, tile.level, false);
                    tilesHtml += `<div class="${cls} mat-tile-art" data-type="${type}" data-level="${level}">
                        <img src="${art}" alt="" draggable="false">${badge}
                    </div>`;
                } else {
                    tilesHtml += `<div class="${cls}" data-type="${type}" data-level="${level}">
                        <div class="mat-tile-icon">${iconMarkup}</div>
                        <div class="mat-tile-level">${tile.level}</div>${badge}
                    </div>`;
                }
            });

            div.innerHTML = `
                <div class="mat-industry-label">${display.shortName} (${data.count})</div>
                <div class="mat-tiles">${tilesHtml}</div>
            `;
            div.querySelectorAll('.mat-tile').forEach(chip => {
                const level = Number(chip.dataset.level);
                chip.addEventListener('mouseenter', () => this.showTilePreview(chip, type, level));
                chip.addEventListener('mouseleave', () => this.hideTilePreview());
            });
            container.appendChild(div);
        }
    }

    hideTilePreview() {
        document.getElementById('tile-preview')?.remove();
    }

    // The flipped face of a tile, enlarged, with what that face does not show.
    showTilePreview(anchor, type, level) {
        this.hideTilePreview();
        const group = this.state.players[this.viewerId].industryTiles[type].filter(t => t.level === level);
        const tile = group[0];
        if (!tile) return;
        const left = group.filter(t => !t.used).length;

        const cost = [`£${tile.cost}`];
        if (tile.costCoal > 0) cost.push(`вугілля ${tile.costCoal}`);
        if (tile.costIron > 0) cost.push(`залізо ${tile.costIron}`);
        const lines = [`Вартість: ${cost.join(' + ')}`];
        if (tile.beersToSell !== null && tile.beersToSell !== undefined) {
            lines.push(`Пиво для продажу: ${tile.beersToSell}`);
        } else if (type === INDUSTRY_TYPES.BREWERY) {
            lines.push(`Дає пива: ${this.state.era === ERA.RAIL ? 2 : 1}`);
        } else if (tile.resourceCubes > 0) {
            lines.push(`Дає кубиків: ${tile.resourceCubes}`);
        }
        lines.push(tile.canalEra && tile.railEra ? 'Обидві епохи'
            : tile.canalEra ? 'Лише епоха каналів' : 'Лише епоха залізниць');
        if (!tile.canDevelop) lines.push('Не можна модернізувати');

        const flipped = typeof BoardAssets !== 'undefined' && BoardAssets.tilesReady()
            ? `<img src="${BoardAssets.tileUrl(type, level, true)}" alt="">` : '';
        const box = document.createElement('div');
        box.id = 'tile-preview';
        box.innerHTML = `${flipped}
            <div class="tile-preview-title">${INDUSTRY_DISPLAY[type].name}, рів. ${level}</div>
            <div class="tile-preview-score">ПО ${tile.vp} · прибуток +${tile.income}</div>
            ${lines.map(line => `<div>${line}</div>`).join('')}
            <div class="tile-preview-left">Лишилося: ${left} з ${group.length}</div>`;
        document.body.appendChild(box);

        // Beside the chip, on whichever side has room, and always on screen.
        const at = anchor.getBoundingClientRect();
        const fits = at.left - box.offsetWidth - 12 >= 8;
        const x = fits ? at.left - box.offsetWidth - 12 : Math.min(at.right + 12, innerWidth - box.offsetWidth - 8);
        const y = Math.min(Math.max(8, at.top + at.height / 2 - box.offsetHeight / 2), innerHeight - box.offsetHeight - 8);
        box.style.left = `${x}px`;
        box.style.top = `${y}px`;
    }

    // A wooden cube in projection, matching the ones drawn on board tiles.
    cubeSvg(kind) {
        const tones = {
            coal: ['#4f4f4f', '#2e2e2e', '#1b1b1b'],
            iron: ['#f0983a', '#c06e1c', '#8d4e0e'],
            beer: ['#e8cf6a', '#b99a2c', '#866c16'],
        }[kind] || ['#8a8a8a', '#5f5f5f', '#444'];
        const [top, left, right] = tones;
        // 20x20 box: a squashed top diamond over two side faces.
        return `<svg class="cube-svg" viewBox="0 0 20 20" aria-hidden="true">
            <polygon points="10,2 18,6 10,10 2,6" fill="${top}"/>
            <polygon points="2,6 10,10 10,18 2,14" fill="${left}"/>
            <polygon points="18,6 10,10 10,18 18,14" fill="${right}"/>
        </svg>`;
    }

    updateMarkets() {
        // Coal market
        const coalTrack = document.getElementById('coal-track');
        coalTrack.innerHTML = '';
        const coalPrice = this.state.getCoalPrice();
        document.getElementById('coal-current-price').textContent =
            coalPrice === Infinity ? 'Порожньо' : `Ціна: £${coalPrice}`;

        for (let i = 0; i < COAL_MARKET_PRICES.length; i++) {
            const filled = i >= (COAL_MARKET_PRICES.length - this.state.coalMarket);
            const space = document.createElement('div');
            space.className = `market-space${filled ? ' filled coal' : ''}`;
            space.title = `£${COAL_MARKET_PRICES[i]}`;
            if (filled) space.innerHTML = this.cubeSvg('coal');
            else space.textContent = COAL_MARKET_PRICES[i];
            coalTrack.appendChild(space);
        }

        // Iron market
        const ironTrack = document.getElementById('iron-track');
        ironTrack.innerHTML = '';
        const ironPrice = this.state.getIronPrice();
        document.getElementById('iron-current-price').textContent =
            ironPrice === Infinity ? 'Порожньо' : `Ціна: £${ironPrice}`;

        for (let i = 0; i < IRON_MARKET_PRICES.length; i++) {
            const filled = i >= (IRON_MARKET_PRICES.length - this.state.ironMarket);
            const space = document.createElement('div');
            space.className = `market-space${filled ? ' filled iron' : ''}`;
            space.title = `£${IRON_MARKET_PRICES[i]}`;
            if (filled) space.innerHTML = this.cubeSvg('iron');
            else space.textContent = IRON_MARKET_PRICES[i];
            ironTrack.appendChild(space);
        }
    }

    // ========================================================================
    // Phase Bar
    // ========================================================================

    updatePhaseBar() {
        const bar = document.getElementById('action-phase-bar');
        const steps = bar.querySelectorAll('.phase-step');
        const instruction = document.getElementById('phase-instruction');

        // The build list belongs to the "pick a target" step only
        if (![ACTIONS.BUILD, ACTIONS.NETWORK].includes(this.selectedAction) || this.actionStep !== 0) this.hideBuildPanel();

        if (!this.selectedAction) {
            bar.classList.add('hidden');
            return;
        }

        bar.classList.remove('hidden');

        // Determine which step we're on
        let currentStep = 1; // Choose Action
        let instructionText = 'Виберіть дію';

        if (this.selectedAction && this.actionStep === 0) {
            currentStep = 2; // Select Target
            instructionText = this.getTargetInstruction();
        } else if (this.actionStep > 0) {
            currentStep = 3; // Discard Card
            if (this.selectedAction === ACTIONS.SCOUT) {
                const remaining = 3 - (this.pendingData.scoutCards?.length || 0);
                instructionText = `Скиньте ще карт: ${remaining}`;
            } else {
                instructionText = 'Натисніть на карту, щоб скинути';
            }
        }

        steps.forEach(step => {
            const stepNum = parseInt(step.dataset.step);
            step.classList.remove('active', 'completed');
            if (stepNum < currentStep) {
                step.classList.add('completed');
            } else if (stepNum === currentStep) {
                step.classList.add('active');
            }
        });

        instruction.textContent = instructionText;
    }

    getTargetInstruction() {
        switch (this.selectedAction) {
            case ACTIONS.BUILD: return 'Натисніть клітинку на карті або виберіть зі списку';
            case ACTIONS.NETWORK:
                return this.state.era === ERA.RAIL && !this.pendingData?.railCount
                    ? 'Виберіть, скільки залізниць прокласти'
                    : 'Натисніть лінію на карті або виберіть зі списку';
            case ACTIONS.DEVELOP: return 'Виберіть жетон для модернізації';
            case ACTIONS.SELL: return 'Виберіть підприємства для продажу';
            case ACTIONS.LOAN: return 'Скиньте карту й отримайте £30';
            case ACTIONS.SCOUT: return 'Виберіть 3 карти для скиду';
            case ACTIONS.PASS: return 'Виберіть карту для скиду';
            default: return '';
        }
    }

    // ========================================================================
    // Game Log
    // ========================================================================

    addLogEntry(playerId, message, type = 'action') {
        const entry = {
            playerId,
            message,
            type,
            timestamp: Date.now(),
        };

        this.gameLog.unshift(entry); // Newest first
        if (this.gameLog.length > 100) this.gameLog.pop();
        this.renderLog();
    }

    renderLog() {
        const container = document.getElementById('game-log');
        if (!container) return;

        container.innerHTML = '';

        for (const entry of this.gameLog) {
            const div = document.createElement('div');
            div.className = 'log-entry';

            if (entry.type === 'system') {
                div.classList.add('log-system');
                div.textContent = translateLogMessage(entry.message);
            } else if (entry.type === 'era') {
                div.classList.add('log-era');
                div.textContent = translateLogMessage(entry.message);
            } else {
                const player = entry.playerId !== null ? this.state.players[entry.playerId] : null;
                if (player) {
                    div.innerHTML = `<span class="log-player" style="color:${player.color}">${player.name}</span> ${translateLogMessage(entry.message)}`;
                } else {
                    div.textContent = translateLogMessage(entry.message);
                }
            }

            container.appendChild(div);
        }
    }

    // ========================================================================
    // Turn Transition
    // ========================================================================

    showTurnTransition(player) {
        const overlay = document.getElementById('turn-transition');
        const nameEl = document.getElementById('turn-transition-name');
        const subtitleEl = document.querySelector('.turn-transition-subtitle');

        nameEl.textContent = player.name;
        nameEl.style.color = player.color;
        if (subtitleEl) subtitleEl.textContent = this.turnSubtitle(player);

        overlay.classList.remove('hidden', 'fade-out');

        // Auto-dismiss after 1.5s
        setTimeout(() => {
            overlay.classList.add('fade-out');
            setTimeout(() => {
                overlay.classList.add('hidden');
                overlay.classList.remove('fade-out');
            }, 500);
        }, 1000);
    }

    // ========================================================================
    // Card Selection
    // ========================================================================

    onCardClicked(index) {
        if (!this.canAct()) return;
        if (this.selectedCard === index) {
            this.selectedCard = null;
        } else {
            this.selectedCard = index;
        }
        this.updateHand();

        // If we have an action selected and this was a card selection step
        if (this.selectedAction && this.actionStep > 0) {
            this.processActionStep();
        }
    }

    // ========================================================================
    // Action Selection
    // ========================================================================

    onActionSelected(action) {
        if (!this.canAct()) return;
        if (this.selectedAction === action) {
            this.cancelAction();
            return;
        }

        this.selectedAction = action;
        this.actionStep = 0;
        this.pendingData = {};
        this.selectedCard = null;

        this.updateActionButtons();
        this.updatePhaseBar();
        this.startAction(action);
    }

    cancelAction() {
        this.selectedAction = null;
        this.actionStep = 0;
        this.pendingData = {};
        this.selectedCard = null;
        this.renderer.clearHighlights();
        this.updateActionButtons();
        this.updateHand();
        this.updatePhaseBar();
        this.closeModal();
    }

    // ========================================================================
    // Action Execution
    // ========================================================================

    startAction(action) {
        const playerId = this.state.currentPlayerId;

        switch (action) {
            case ACTIONS.BUILD:
                this.startBuild(playerId);
                break;
            case ACTIONS.NETWORK:
                this.startNetwork(playerId);
                break;
            case ACTIONS.DEVELOP:
                this.startDevelop(playerId);
                break;
            case ACTIONS.SELL:
                this.startSell(playerId);
                break;
            case ACTIONS.LOAN:
                this.startLoan(playerId);
                break;
            case ACTIONS.SCOUT:
                this.startScout(playerId);
                break;
            case ACTIONS.PASS:
                this.startPass(playerId);
                break;
        }
    }

    // ========================================================================
    // BUILD
    // ========================================================================

    startBuild(playerId) {
        const targets = this.logic.getValidBuildTargets(playerId);
        if (targets.length === 0) {
            this.showToast('Немає де будувати', 'warning');
            this.cancelAction();
            return;
        }

        // Store targets for board-click selection
        this.pendingData.buildTargets = targets;

        // Highlight valid slots on the board
        this.renderer.highlightSlots(targets);
        this.showBuildPanel(targets);
    }

    // The list of everything that can be built, laid over the players and log.
    // Nothing is dimmed: the map and the hand stay usable.
    showBuildPanel(targets, onlyOneSpace = false) {
        this.hideBuildPanel();
        const byCity = {};
        for (const t of targets) {
            if (!byCity[t.cityId]) byCity[t.cityId] = [];
            byCity[t.cityId].push(t);
        }

        let html = '<div class="choice-list">';
        for (const [cityId, cityTargets] of Object.entries(byCity)) {
            const cityName = CITIES[cityId]?.name || BREWERY_FARMS[cityId]?.name || cityId;
            for (const target of cityTargets) {
                const display = INDUSTRY_DISPLAY[target.industryType];
                html += `
                    <div class="choice-item" data-city="${target.cityId}"
                         data-slot="${target.slotIndex}" data-type="${target.industryType}">
                        <div class="choice-item-icon">${display.icon}</div>
                        <div class="choice-item-text">
                            <div class="choice-item-name">${display.name} рів. ${target.tileData.level}</div>
                            <div class="choice-item-detail">${cityName} (місце ${target.slotIndex + 1})</div>
                        </div>
                        <div class="choice-item-cost">£${target.cost.total}
                            ${target.cost.coal > 0 ? ` + ${target.cost.coal} вуг.` : ''}
                            ${target.cost.iron > 0 ? ` + ${target.cost.iron} зал.` : ''}
                        </div>
                    </div>
                `;
            }
        }
        html += '</div>';

        const panel = this.openSidePanel(
            onlyOneSpace ? 'Що збудувати тут?' : 'Будівництво', html,
            onlyOneSpace ? 'Усі варіанти' : null);

        panel.querySelector('.build-panel-all')?.addEventListener('click', () => {
            this.showBuildPanel(this.pendingData.buildTargets);
        });
        panel.querySelectorAll('.choice-item').forEach(item => {
            const cityId = item.dataset.city;
            const slotIndex = parseInt(item.dataset.slot);
            item.addEventListener('mouseenter', () => this.renderer.focusSlot(cityId, slotIndex));
            item.addEventListener('mouseleave', () => this.renderer.focusSlot(null));
            item.addEventListener('click', () => this.chooseBuildTarget(cityId, slotIndex, item.dataset.type));
        });
    }

    // A list laid over the players and log. `back` adds a button above it.
    openSidePanel(title, html, back = null) {
        this.hideBuildPanel();
        const panel = document.createElement('div');
        panel.id = 'build-panel';
        panel.innerHTML = `
            <div class="build-panel-title">${title}</div>
            ${back ? `<button class="build-panel-all">${back}</button>` : ''}
            ${html}`;
        document.body.appendChild(panel);

        const sidebar = document.getElementById('right-panel').getBoundingClientRect();
        if (window.innerWidth > 1000 && sidebar.width) {
            Object.assign(panel.style, {
                left: `${sidebar.left}px`, top: `${sidebar.top}px`,
                width: `${sidebar.width}px`, height: `${sidebar.height}px`,
            });
        } else {
            panel.classList.add('sheet');
        }
        return panel;
    }

    hideBuildPanel() {
        document.getElementById('build-panel')?.remove();
        this.renderer?.focusSlot(null);
        this.renderer?.focusLink(null);
    }

    chooseBuildTarget(cityId, slotIndex, industryType) {
        this.pendingData = { cityId, slotIndex, industryType };
        this.renderer.clearHighlights();
        this.actionStep = 1;
        this.updatePhaseBar();
        this.updateHand();
    }

    // ========================================================================
    // NETWORK
    // ========================================================================

    // In the Rail Era the player first says how many railways to lay.
    startNetwork(playerId) {
        const targets = this.logic.getValidNetworkTargets(playerId);
        if (targets.length === 0) {
            this.showToast('Немає доступних сполучень', 'warning');
            this.cancelAction();
            return;
        }

        this.pendingData = {};
        if (this.state.era === ERA.RAIL) this.showRailCountPanel(targets);
        else this.showSingleLinks(targets);
    }

    showRailCountPanel(targets) {
        this.pendingData = {};
        this.renderer.clearHighlights();
        this.updatePhaseBar();

        const playerId = this.state.currentPlayerId;
        const player = this.state.players[playerId];
        const { pairs, reasons } = player.linksRemaining.rail < 2
            ? { pairs: [], reasons: new Set() } : this.logic.getRailPairs(playerId);
        const from = costs => {
            const min = Math.min(...costs);
            return costs.every(c => c === min) ? `£${min}` : `від £${min}`;
        };
        let blocked = '';
        if (!pairs.length) {
            const has = word => [...reasons].some(r => r.includes(word));
            blocked = player.linksRemaining.rail < 2 ? 'лишився тільки 1 жетон залізниці'
                : player.money < RAIL_DOUBLE_LINK_COST || has('коштів') ? `бракує грошей (треба від £${RAIL_DOUBLE_LINK_COST})`
                : has('пива') ? 'немає пива з броварні'
                : has('вугілля') ? 'немає вугілля для обох' : 'немає двох доступних ліній';
        }
        const option = (count, name, detail, cost, disabled) => `
            <div class="choice-item${disabled ? ' disabled' : ''}" data-count="${count}">
                <div class="choice-item-text">
                    <div class="choice-item-name">${name}</div>
                    <div class="choice-item-detail">${detail}</div>
                </div>
                <div class="choice-item-cost">${cost}</div>
            </div>`;
        const panel = this.openSidePanel('Скільки залізниць?', `<div class="choice-list">
            ${option(1, '1 залізниця', '£5 + 1 вугілля', from(targets.map(t => t.cost)), false)}
            ${option(2, '2 залізниці', blocked ? `Недоступно: ${blocked}` : '£15 + 2 вугілля + 1 пиво',
                pairs.length ? from(pairs.map(p => p.cost)) : '', !pairs.length)}
            </div>
            <p class="build-panel-note">Ціна з урахуванням вугілля: з власної чи чужої шахти воно безкоштовне, з ринку платне.</p>`);
        panel.querySelectorAll('.choice-item:not(.disabled)').forEach(item => item.addEventListener('click', () => {
            if (item.dataset.count === '1') this.showSingleLinks(targets);
            else this.showDoubleLinks(pairs);
        }));
    }

    showSingleLinks(targets) {
        const rail = this.state.era === ERA.RAIL;
        this.pendingData = { railCount: 1 };
        this.updatePhaseBar();
        this.renderer.highlightConnections(targets);

        const html = targets.map(target => this.linkItem(target.connectionId, target.cities,
            target.type === 'canal' ? 'канал' : 'залізниця', `£${target.cost}`, target.type)).join('');
        const panel = this.openSidePanel('Сполучення', `<div class="choice-list">${html}</div>`, rail ? 'Назад' : undefined);
        if (rail) {
            panel.querySelector('.build-panel-all').addEventListener('click',
                () => this.showRailCountPanel(targets));
        }
        this.bindLinkItems(panel, id => this.chooseLinks(id));
    }

    // Two railways: pick one, then one of those that go with it.
    showDoubleLinks(pairs, firstId) {
        this.pendingData = { railCount: 2, pairs, firstConnId: firstId };
        this.updatePhaseBar();

        const other = p => p.first === firstId ? p.second : p.first;
        const mine = firstId ? pairs.filter(p => p.first === firstId || p.second === firstId) : pairs;
        const costs = new Map(); // connection -> cheapest total with it
        for (const pair of mine) {
            for (const id of firstId ? [other(pair)] : [pair.first, pair.second]) {
                costs.set(id, Math.min(pair.cost, costs.get(id) ?? Infinity));
            }
        }
        const choices = CONNECTIONS.filter(c => costs.has(c.id));
        this.renderer.highlightConnections(
            choices.map(c => ({ connectionId: c.id, type: 'rail' })),
            firstId ? { connectionId: firstId, type: 'rail' } : undefined);

        const first = CONNECTIONS.find(c => c.id === firstId);
        const note = first
            ? `Перша: ${this.placeName(first.cities[0])} — ${this.placeName(first.cities[1])}. Виберіть другу.`
            : 'Виберіть першу з двох. Вони не обов’язково мають з’єднуватися.';
        const html = `<p class="build-panel-note">${note}</p><div class="choice-list">${choices.map(c =>
            this.linkItem(c.id, c.cities, firstId ? 'друга залізниця' : 'залізниця',
                firstId ? `£${costs.get(c.id)} разом` : `від £${costs.get(c.id)}`, 'rail')).join('')}</div>`;
        const panel = this.openSidePanel('2 залізниці', html, 'Назад');
        panel.querySelector('.build-panel-all').addEventListener('click', () => {
            if (firstId) this.showDoubleLinks(pairs);
            else this.showRailCountPanel(this.logic.getValidNetworkTargets(this.state.currentPlayerId));
        });
        this.bindLinkItems(panel, id => this.pickDoubleLink(id));
    }

    pickDoubleLink(id) {
        const { pairs, firstConnId } = this.pendingData;
        if (!firstConnId) return this.showDoubleLinks(pairs, id);
        if (id === firstConnId) return this.showDoubleLinks(pairs);
        const pair = pairs.find(p => (p.first === id && p.second === firstConnId) ||
            (p.second === id && p.first === firstConnId));
        if (pair) this.chooseLinks(pair.first, pair.second);
    }

    placeName(id) {
        return CITIES[id]?.name || MERCHANTS[id]?.name || BREWERY_FARMS[id]?.name || id;
    }

    linkItem(connectionId, cities, detail, cost, type) {
        return `
            <div class="choice-item" data-conn="${connectionId}">
                <img class="choice-item-art" src="${BoardAssets.linkUrl(type)}" alt="">
                <div class="choice-item-text">
                    <div class="choice-item-name">${this.placeName(cities[0])} — ${this.placeName(cities[1])}</div>
                    <div class="choice-item-detail">${detail}</div>
                </div>
                <div class="choice-item-cost">${cost}</div>
            </div>`;
    }

    bindLinkItems(panel, choose) {
        panel.querySelectorAll('.choice-item').forEach(item => {
            const id = item.dataset.conn;
            item.addEventListener('mouseenter', () => this.renderer.focusLink(id === 'none' ? null : id));
            item.addEventListener('mouseleave', () => this.renderer.focusLink(null));
            item.addEventListener('click', () => choose(id));
        });
    }

    chooseLinks(connectionId, connectionId2) {
        this.pendingData = { connectionId };
        if (connectionId2) this.pendingData.connectionId2 = connectionId2;
        this.renderer.clearHighlights();
        this.actionStep = 1;
        this.updatePhaseBar();
        this.updateHand();
    }

    // ========================================================================
    // DEVELOP
    // ========================================================================

    startDevelop(playerId) {
        const types = this.logic.getDevelopableTypes(playerId);
        if (types.length === 0) {
            this.showToast('Немає що модернізувати', 'warning');
            this.cancelAction();
            return;
        }

        let html = '<p style="margin-bottom:12px;color:var(--text-secondary);font-size:13px;">Приберіть 1–2 жетони з планшета. Кожен коштує 1 залізо.</p>';
        html += '<div class="choice-list">';
        for (const t of types) {
            const display = INDUSTRY_DISPLAY[t.type];
            html += `
                <div class="choice-item" data-type="${t.type}">
                    <div class="choice-item-icon">${display.icon}</div>
                    <div class="choice-item-text">
                        <div class="choice-item-name">${display.name} рів. ${t.level}</div>
                        <div class="choice-item-detail">Прибрати цей жетон</div>
                    </div>
                </div>
            `;
        }
        html += '</div>';

        this.showModal('Модернізація: перший жетон', html, () => {});

        document.querySelectorAll('#modal-body .choice-item').forEach(item => {
            item.addEventListener('click', () => {
                const type1 = item.dataset.type;
                this.pendingData.industryType1 = type1;
                this.showDevelopSecondChoice(playerId, type1);
            });
        });
    }

    showDevelopSecondChoice(playerId, firstType) {
        const types = this.logic.getDevelopableTypes(playerId);
        const remainingTypes = types.filter(t => {
            if (t.type === firstType) {
                const remaining = this.state.getRemainingTiles(playerId);
                const second = remaining[t.type].tiles[1];
                return !!second && second.canDevelop;
            }
            return true;
        });

        const ironSources = this.state.findIronSource(playerId);
        const canAffordTwo = ironSources.length >= 2;

        if (!canAffordTwo || remainingTypes.length === 0) {
            this.closeModal();
            this.actionStep = 1;
            this.updatePhaseBar();
            this.updateHand();
            return;
        }

        let html = '<p style="margin-bottom:12px;color:var(--text-secondary);font-size:13px;">Можна прибрати другий жетон (ще 1 залізо).</p>';
        html += '<div class="choice-list">';
        html += '<div class="choice-item" data-type="none"><div class="choice-item-text"><div class="choice-item-name">Досить одного</div></div></div>';

        for (const t of remainingTypes) {
            const display = INDUSTRY_DISPLAY[t.type];
            html += `
                <div class="choice-item" data-type="${t.type}">
                    <div class="choice-item-icon">${display.icon}</div>
                    <div class="choice-item-text">
                        <div class="choice-item-name">${display.name} рів. ${t.level}</div>
                    </div>
                </div>
            `;
        }
        html += '</div>';

        this.showModal('Модернізація: другий жетон', html, () => {});

        document.querySelectorAll('#modal-body .choice-item').forEach(item => {
            item.addEventListener('click', () => {
                const type2 = item.dataset.type;
                this.pendingData.industryType2 = type2 === 'none' ? null : type2;
                this.closeModal();
                this.actionStep = 1;
                this.updatePhaseBar();
                this.updateHand();
            });
        });
    }

    // ========================================================================
    // SELL
    // ========================================================================

    startSell(playerId) {
        const targets = this.logic.getValidSellTargets(playerId);
        if (targets.length === 0) {
            this.showToast('Немає що продавати', 'warning');
            this.cancelAction();
            return;
        }

        let html = '<p style="margin-bottom:12px;color:var(--text-secondary);font-size:13px;">Виберіть, що продати (можна кілька за раз). Пиво комерсанта дає його бонус.</p>';
        html += '<div class="choice-list">';
        for (const target of targets) {
            const display = INDUSTRY_DISPLAY[target.tile.type];
            const cityName = CITIES[target.cityId]?.name || target.cityId;
            const offerMerchantBeer = target.beerNeeded > 0 && target.merchantBeerAvailable;
            html += `
                <div class="choice-item" data-key="${target.key}" data-selected="false">
                    <div class="choice-item-icon">${display.icon}</div>
                    <div class="choice-item-text">
                        <div class="choice-item-name">${display.name} рів. ${target.tile.tileData.level}</div>
                        <div class="choice-item-detail">${cityName} | ПО: ${target.tile.tileData.vp} | Прибуток: +${target.tile.tileData.income}
                        ${target.beerNeeded > 0 ? ` | Пиво: ${target.beerNeeded}` : ''}</div>
                        ${offerMerchantBeer ? `
                        <label class="choice-item-detail" style="display:flex;align-items:center;gap:5px;margin-top:4px;cursor:pointer;">
                            <input type="checkbox" class="merchant-beer-cb" data-key="${target.key}" checked>
                            Взяти пиво комерсанта (бонус)
                        </label>` : ''}
                    </div>
                </div>
            `;
        }
        html += '</div>';

        const footer = '<button class="modal-btn modal-btn-primary" id="confirm-sell">Продати вибране</button>';
        this.showModal('Продаж', html, null, footer);

        const selectedKeys = new Set();
        document.querySelectorAll('#modal-body .choice-item').forEach(item => {
            item.addEventListener('click', (e) => {
                if (e.target.closest('.merchant-beer-cb')) return; // checkbox toggle, not row select
                const key = item.dataset.key;
                if (selectedKeys.has(key)) {
                    selectedKeys.delete(key);
                    item.style.borderColor = '';
                } else {
                    selectedKeys.add(key);
                    item.style.borderColor = 'var(--accent-gold)';
                }
            });
        });

        document.getElementById('confirm-sell').addEventListener('click', () => {
            if (selectedKeys.size === 0) {
                this.showToast('Виберіть хоча б одне підприємство', 'warning');
                return;
            }
            this.pendingData.sellPlan = [...selectedKeys].map(key => {
                const cb = document.querySelector(`.merchant-beer-cb[data-key="${key}"]`);
                return { key, useMerchantBeer: cb ? cb.checked : false };
            });
            this.closeModal();
            this.actionStep = 1;
            this.updatePhaseBar();
            this.updateHand();
        });
    }

    // ========================================================================
    // LOAN
    // ========================================================================

    startLoan(playerId) {
        this.actionStep = 1;
        this.updatePhaseBar();
        this.updateHand();
    }

    // ========================================================================
    // SCOUT
    // ========================================================================

    startScout(playerId) {
        this.pendingData.scoutCards = [];
        this.actionStep = 1;
        this.updatePhaseBar();
        this.updateHand();
    }

    // ========================================================================
    // PASS
    // ========================================================================

    startPass(playerId) {
        this.actionStep = 1;
        this.updatePhaseBar();
        this.updateHand();
    }

    // ========================================================================
    // Process multi-step action
    // ========================================================================

    processActionStep() {
        if (this.selectedCard === null) return;

        const playerId = this.state.currentPlayerId;
        const cardIndex = this.selectedCard;
        // A plain copy: GameState.toJSON() is only a summary
        this.pendingUndo = {
            state: JSON.stringify(Object.assign({}, this.state)),
            log: this.gameLog.slice(),
        };

        switch (this.selectedAction) {
            case ACTIONS.BUILD: {
                const result = this.logic.executeBuild(
                    playerId,
                    this.pendingData.cityId,
                    this.pendingData.slotIndex,
                    this.pendingData.industryType,
                    cardIndex
                );
                if (result.success) {
                    const display = INDUSTRY_DISPLAY[this.pendingData.industryType];
                    const cityName = CITIES[this.pendingData.cityId]?.name ||
                        BREWERY_FARMS[this.pendingData.cityId]?.name || this.pendingData.cityId;
                    this.addLogEntry(playerId, `будує: ${display.name} — ${cityName}`);
                }
                this.completeAction(result);
                break;
            }

            case ACTIONS.NETWORK: {
                const result = this.pendingData.connectionId2
                    ? this.logic.executeNetworkDouble(
                        playerId,
                        this.pendingData.connectionId,
                        this.pendingData.connectionId2,
                        cardIndex)
                    : this.logic.executeNetwork(
                        playerId,
                        this.pendingData.connectionId,
                        cardIndex);
                if (result.success) {
                    this.addLogEntry(playerId, result.message);
                }
                this.completeAction(result);
                break;
            }

            case ACTIONS.DEVELOP: {
                const result = this.logic.executeDevelop(
                    playerId,
                    this.pendingData.industryType1,
                    this.pendingData.industryType2,
                    cardIndex
                );
                if (result.success) {
                    this.addLogEntry(playerId, result.message);
                }
                this.completeAction(result);
                break;
            }

            case ACTIONS.SELL: {
                const result = this.logic.executeSell(
                    playerId,
                    this.pendingData.sellPlan,
                    cardIndex,
                    { autoResolveDevelop: this.state.players[playerId].isAI }
                );
                if (result.success) {
                    this.addLogEntry(playerId, result.message);
                    if (result.pendingDevelopBonuses > 0) {
                        // Gloucester bonus: let the human choose which tile(s)
                        // to remove before the turn advances
                        this.resolveDevelopBonuses(playerId, result.pendingDevelopBonuses,
                            () => this.completeAction(result));
                        break;
                    }
                }
                this.completeAction(result);
                break;
            }

            case ACTIONS.LOAN: {
                const result = this.logic.executeLoan(playerId, cardIndex);
                if (result.success) {
                    this.addLogEntry(playerId, `бере позику £${LOAN_AMOUNT}`);
                }
                this.completeAction(result);
                break;
            }

            case ACTIONS.SCOUT: {
                if (!this.pendingData.scoutCards) this.pendingData.scoutCards = [];
                // Prevent selecting the same card index twice
                if (this.pendingData.scoutCards.includes(cardIndex)) {
                    this.selectedCard = null;
                    this.updateHand();
                    break;
                }
                this.pendingData.scoutCards.push(cardIndex);

                if (this.pendingData.scoutCards.length >= 3) {
                    const result = this.logic.executeScout(playerId, this.pendingData.scoutCards);
                    if (result.success) {
                        this.addLogEntry(playerId, 'проводить розвідку (отримує джокерів)');
                    }
                    this.completeAction(result);
                } else {
                    this.selectedCard = null;
                    this.updatePhaseBar();
                    this.updateHand();
                }
                break;
            }

            case ACTIONS.PASS: {
                const result = this.logic.executePass(playerId, cardIndex);
                if (result.success) {
                    this.addLogEntry(playerId, 'пасує');
                }
                this.completeAction(result);
                break;
            }
        }
    }

    // Gloucester merchant bonus: modal chain letting a human pick which
    // tile(s) to remove from their mat (or skip), then continue the turn.
    resolveDevelopBonuses(playerId, count, done) {
        const types = this.logic.getDevelopableTypes(playerId);
        if (count <= 0 || types.length === 0) {
            this.closeModal();
            done();
            return;
        }

        this.pickFreeDevelop(playerId, type => {
            if (type === 'skip') {
                this.closeModal();
                done();
                return;
            }
            const removed = this.logic.applyFreeDevelop(playerId, 1, type);
            if (removed.length) {
                this.addLogEntry(playerId, `бонус комерсанта: модернізує ${removed[0]}`);
            }
            this.resolveDevelopBonuses(playerId, count - 1, done);
        });
    }

    // Shows the choice and calls onPick with an industry type or 'skip'.
    pickFreeDevelop(playerId, onPick) {
        const types = this.logic.getDevelopableTypes(playerId);
        let html = '<p style="margin-bottom:12px;color:var(--text-secondary);font-size:13px;">Бонус комерсанта: приберіть жетон з планшета без заліза або пропустіть.</p>';
        html += '<div class="choice-list">';
        html += '<div class="choice-item" data-type="skip"><div class="choice-item-text"><div class="choice-item-name">Пропустити</div></div></div>';
        for (const t of types) {
            const display = INDUSTRY_DISPLAY[t.type];
            html += `
                <div class="choice-item" data-type="${t.type}">
                    <div class="choice-item-icon">${display.icon}</div>
                    <div class="choice-item-text">
                        <div class="choice-item-name">${display.name} рів. ${t.level}</div>
                    </div>
                </div>
            `;
        }
        html += '</div>';

        this.showModal('Безкоштовна модернізація', html, () => {});

        document.querySelectorAll('#modal-body .choice-item').forEach(item => {
            item.addEventListener('click', () => onPick(item.dataset.type));
        });
    }

    completeAction(result) {
        if (result.success) {
            this.showToast(result.message, 'success');
        } else {
            this.showToast(result.message, 'error');
            this.cancelAction();
            return;
        }

        // Reset action state
        this.selectedAction = null;
        this.actionStep = 0;
        this.pendingData = {};
        this.selectedCard = null;
        this.renderer.clearHighlights();

        const player = this.state.currentPlayer;
        this.recordAction(player.id);
        if (!player.isAI) {
            if (this.pendingUndo) this.undoStack.push(this.pendingUndo);
            this.pendingUndo = null;
            // The turn passes only after "confirm": it can still be taken back
            if (this.state.actionsThisTurn + 1 >= this.state.actionsPerTurn || player.hand.length === 0) {
                this.turnDone = true;
                this.refresh();
                return;
            }
        }
        this.finishTurnStep();
    }

    confirmTurn() {
        if (!this.turnDone) return;
        this.cancelAction();
        this.turnDone = false;
        this.undoStack = [];
        this.finishTurnStep();
    }

    undoAction() {
        const before = this.undoStack.pop();
        if (!before) return;
        this.cancelAction();
        this.turnDone = false;
        this.turnActions.pop();
        // In place: the rules and the board hold on to this same object
        Object.assign(this.state, JSON.parse(before.state));
        this.gameLog = before.log;
        this.renderLog();
        this.refresh();
    }

    updateTurnControls() {
        const mine = this.state.currentPlayerId === this.viewerId && !this.state.gameOver &&
            !this.state.currentPlayer.isAI;
        const canUndo = mine && this.undoAvailable();
        const box = document.getElementById('turn-controls');
        box.classList.toggle('hidden', !canUndo && !(mine && this.turnDone));
        box.classList.toggle('turn-done', mine && this.turnDone);
        document.getElementById('undo-turn-btn').disabled = !canUndo || this.sending === true;
        document.getElementById('confirm-turn-btn').disabled = !this.turnDone || this.sending === true;
    }

    undoAvailable() {
        return this.undoStack.length > 0;
    }

    recordAction(seat) {
        if (!this.pendingUndo) return;
        const before = JSON.parse(this.pendingUndo.state);
        if (!this.turnActions.length) {
            this.turnStart = Object.assign(Object.create(GameState.prototype), before);
        }
        const spent = (this.state.moneySpentThisRound[seat] || 0) - (before.moneySpentThisRound[seat] || 0);
        const entry = this.gameLog[0];
        this.turnActions.push({ text: entry?.playerId === seat ? entry.message : '', spent });
    }

    finishTurnStep() {
        const seat = this.state.currentPlayerId;
        const done = copyGameState(this.state);
        this.advanceTurnStep();
        const turnOver = this.state.currentPlayerId !== seat || this.state.era !== done.era ||
            this.state.round !== done.round || this.state.gameOver;
        if (!turnOver || !this.turnActions.length) return;
        const id = (this.turns[0]?.id || 0) + 1;
        this.turns.unshift({ id, ...summarizeTurn(this.turnStart, done, this.state, seat, this.turnActions) });
        this.turns.length = Math.min(this.turns.length, 12);
        this.turnActions = [];
        this.renderTurns();
    }

    // Newest first. Turns since the viewer's own last one are marked as news.
    renderTurns() {
        const box = document.getElementById('turn-summaries');
        const list = document.getElementById('turn-summary-list');
        if (!box || !list) return;
        box.classList.toggle('hidden', !this.turns.length);
        list.innerHTML = '';
        let news = true;
        const line = (parent, className, text) => {
            const el = document.createElement('div');
            el.className = className;
            el.textContent = text;
            parent.appendChild(el);
            return el;
        };
        for (const turn of this.turns) {
            const player = this.state.players[turn.seat];
            if (turn.seat === this.viewerId) news = false;
            const card = line(list, `turn-card${news ? ' news' : ''}`, '');
            card.style.borderLeftColor = player.color;
            line(card, 'turn-card-title', `${player.name} · раунд ${turn.round}`).style.color = player.color;
            for (const action of turn.actions) {
                const paid = action.spent > 0 ? ` · заплачено £${action.spent}` : '';
                line(card, 'turn-card-action', translateLogMessage(action.text) + paid);
            }
            for (const change of turn.changes) line(card, 'turn-card-change', change);
            if (turn.roundEnd.length) {
                line(card, 'turn-card-subtitle', 'Кінець раунду');
                for (const change of turn.roundEnd) line(card, 'turn-card-change', change);
            }
        }
    }

    advanceTurnStep() {
        const previousPlayerId = this.state.currentPlayerId;
        const turnResult = this.state.advanceTurn();

        // Surface end-of-round upkeep events (income shortfall sales etc.)
        for (const ev of this.state.lastRoundEvents || []) {
            this.addLogEntry(ev.playerId, ev.message);
        }
        this.state.lastRoundEvents = [];

        if (turnResult === 'endCanalEra') {
            this.addLogEntry(null, 'Підрахунок епохи каналів', 'era');
            const scores = this.state.endCanalEra();
            this.addLogEntry(null, 'Епоха залізниць', 'era');
            this.refresh();
            this.showScoring('Епоху каналів завершено', scores);
            // runAITurnLoop() resumes from the scoring modal's Continue button
            // (see showScoring) — never auto-continue while it's blocking the screen.
            return;
        } else if (turnResult === 'endGame') {
            this.addLogEntry(null, 'Фінальний підрахунок', 'era');
            const scores = this.state.endGame();
            this.refresh();
            this.showGameOver(scores);
            return;
        } else {
            // Check if player changed - show transition
            const newPlayerId = this.state.currentPlayerId;
            if (newPlayerId !== previousPlayerId) {
                this.addLogEntry(null, `Хід: ${this.state.currentPlayer.name}`, 'system');
                this.showTurnTransition(this.state.currentPlayer);
            }
        }

        this.previousPlayerId = previousPlayerId;
        this.refresh();
        this.runAITurnLoop();
    }

    // ========================================================================
    // AI Turn Loop
    // ========================================================================

    runAITurnLoop() {
        if (this.state.gameOver) return;
        const player = this.state.currentPlayer;
        if (!player.isAI) {
            this.setAIOverlay(false);
            return;
        }
        this.setAIOverlay(true);
        const delay = this.state.currentPlayerId !== this.previousPlayerId ? 1600 : 800;
        setTimeout(() => this.executeOneAITurn(), delay);
    }

    executeOneAITurn() {
        if (this.state.gameOver) return;
        const playerId = this.state.currentPlayerId;
        const player = this.state.players[playerId];
        if (!player.isAI) return; // safety guard against stale timers

        const decision = AIPlayer.chooseAction(this.state, this.logic, playerId, player.aiDifficulty);

        this.selectedAction = decision.action;
        this.pendingData = decision.pendingData;
        this.selectedCard = decision.cardIndex;
        this.processActionStep();
    }

    setAIOverlay(active) {
        document.getElementById('game-screen').classList.toggle('ai-turn-active', active);
    }

    // ========================================================================
    // Board Click Handler
    // ========================================================================

    onBoardClick(e) {
        if (!this.canAct()) return;
        const target = e.target.closest('.industry-slot, .link-target, .brewery-farm, .merchant-group');
        if (!target) return;

        if (this.selectedAction === ACTIONS.BUILD && this.actionStep === 0) {
            const space = target.closest('.industry-slot, .brewery-farm');
            if (space && space.classList.contains('highlight-slot')) {
                const cityId = space.dataset.city || space.dataset.farm;
                const slotIndex = space.dataset.farm ? 0 : parseInt(space.dataset.slot);
                const targets = (this.pendingData.buildTargets || []).filter(
                    t => t.cityId === cityId && t.slotIndex === slotIndex);
                if (targets.length === 1) {
                    this.chooseBuildTarget(cityId, slotIndex, targets[0].industryType);
                } else if (targets.length > 1) {
                    // Either of two industries fits: ask which.
                    this.showBuildPanel(targets, true);
                }
            }
        }

        if (this.selectedAction === ACTIONS.NETWORK && this.actionStep === 0) {
            const line = target.closest('.link-target');
            if (!line) return;
            const id = line.dataset.connection;
            if (this.pendingData.railCount === 2) this.pickDoubleLink(id);
            else this.chooseLinks(id);
        }
    }

    // ========================================================================
    // Modal
    // ========================================================================

    showModal(title, bodyHtml, onClose, footerHtml = '') {
        document.getElementById('modal-title').textContent = title;
        document.getElementById('modal-body').innerHTML = bodyHtml;
        document.getElementById('modal-footer').innerHTML = footerHtml;
        document.getElementById('modal-overlay').classList.remove('hidden');
    }

    closeModal() {
        document.getElementById('modal-overlay').classList.add('hidden');
    }

    // ========================================================================
    // Toast
    // ========================================================================

    showToast(message, type = 'info') {
        const container = document.getElementById('toast-container');
        const toast = document.createElement('div');
        toast.className = `toast ${type}`;
        toast.textContent = message;
        container.appendChild(toast);

        setTimeout(() => {
            toast.style.opacity = '0';
            toast.style.transform = 'translateX(100px)';
            toast.style.transition = 'all 0.3s';
            setTimeout(() => toast.remove(), 300);
        }, 3000);
    }

    // ========================================================================
    // Scoring Display
    // ========================================================================

    showScoring(title, scores) {
        const overlay = document.getElementById('scoring-overlay');
        document.getElementById('scoring-title').textContent = title;

        let html = '<table class="scoring-table"><thead><tr><th>Гравець</th><th>ПО за сполучення</th><th>ПО за підприємства</th><th>Разом ПО</th></tr></thead><tbody>';
        for (const s of scores) {
            const player = this.state.players[s.playerId];
            html += `<tr>
                <td style="color:${player.color}">${player.name}</td>
                <td>${s.linkVP}</td>
                <td>${s.industryVP}</td>
                <td class="total-row">${s.totalVP}</td>
            </tr>`;
        }
        html += '</tbody></table>';

        document.getElementById('scoring-details').innerHTML = html;
        overlay.classList.remove('hidden');

        const continueFromScoring = () => {
            overlay.classList.add('hidden');
            this.refresh();
            this.runAITurnLoop(); // only safe to resume AFTER the modal is dismissed
        };
        document.getElementById('scoring-continue-btn').onclick = continueFromScoring;

        // In an all-AI (spectator) game there's no human to click Continue —
        // auto-dismiss after a brief pause so the game keeps progressing.
        if (this.state.players.every(p => p.isAI)) {
            setTimeout(continueFromScoring, 2500);
        }
    }

    showGameOver(scores) {
        const overlay = document.getElementById('gameover-overlay');

        // Rulebook: ties broken by highest income level, then most money
        const sorted = [...this.state.players].sort((a, b) =>
            (b.vp - a.vp) ||
            (this.state.getIncomeLevel(b.id) - this.state.getIncomeLevel(a.id)) ||
            (b.money - a.money));

        let html = '<table class="scoring-table"><thead><tr><th>Місце</th><th>Гравець</th><th>ПО</th><th>Прибуток</th><th>Гроші</th></tr></thead><tbody>';
        sorted.forEach((p, i) => {
            html += `<tr${i === 0 ? ' class="total-row"' : ''}>
                <td>${i + 1}</td>
                <td style="color:${p.color}">${p.name}</td>
                <td>${p.vp}</td>
                <td>${this.state.getIncomeLevel(p.id)}</td>
                <td>£${p.money}</td>
            </tr>`;
        });
        html += '</tbody></table>';

        document.getElementById('final-scores').innerHTML = html;
        overlay.classList.remove('hidden');

        document.getElementById('new-game-btn').onclick = () => {
            overlay.classList.add('hidden');
            document.getElementById('game-screen').classList.remove('active');
            document.getElementById('setup-screen').classList.add('active');
        };
    }
}
