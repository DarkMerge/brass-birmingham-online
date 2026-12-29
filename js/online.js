// ============================================================================
// Brass: Birmingham - Online play
// ============================================================================
// The server (server/) owns the game. This file shows its snapshots through
// the regular UIManager and sends the player's choices back. Without a server
// (static hosting, `python3 -m http.server`) only the one-device game shows.
// ============================================================================

class OnlineUIManager extends UIManager {
    constructor(session) {
        super();
        this.session = session;
        this.seat = null;
        this.version = null;
        this.pendingBonus = null;
        this.connected = true;
        this.sending = false;
        this.seenScoring = 0;
        this.seats = [];
    }

    // Attach to the first snapshot. Replaces init(), which starts a local game.
    attach(snapshot, renderer) {
        this.renderer = renderer;
        this.setGame(snapshot);
        this.previousPlayerId = this.state.currentPlayerId;
        // After a reload only the final result is worth showing again
        this.seenScoring = snapshot.game.scoring && !this.state.gameOver ? snapshot.game.scoring.id : 0;
        this.bindEvents();
        this.showSnapshot(snapshot);
    }

    setGame(snapshot) {
        this.state = Object.assign(Object.create(GameState.prototype), snapshot.game.state);
        this.logic = new GameLogic(this.state);
        this.seat = snapshot.seat;
        this.seats = snapshot.seats;
        this.version = snapshot.version;
        this.pendingBonus = snapshot.game.pendingBonus;
        this.turnDone = Boolean(snapshot.game.turnDone);
        this.canUndo = Boolean(snapshot.game.canUndo);
        this.gameLog = snapshot.game.log;
        this.turns = snapshot.game.turns || [];
    }

    applySnapshot(snapshot) {
        // Only someone's connection changed: keep the player's half-made choice
        if (snapshot.version === this.version) {
            this.seats = snapshot.seats;
            this.updatePlayerPanels();
            return;
        }
        this.setGame(snapshot);
        this.sending = false;
        this.resetSelection();
        this.showSnapshot(snapshot);
    }

    showSnapshot(snapshot) {
        this.refresh();
        this.renderLog();
        document.title = this.canAct() ? '● Ваш хід — Brass' : 'Brass: Birmingham';

        const { scoring } = snapshot.game;
        if (this.state.gameOver) {
            this.showGameOver();
        } else if (scoring && scoring.id > this.seenScoring) {
            this.seenScoring = scoring.id;
            this.showScoring(scoring.title, scoring.scores);
        } else if (this.state.currentPlayerId !== this.previousPlayerId) {
            this.showTurnTransition(this.state.currentPlayer);
        }
        this.previousPlayerId = this.state.currentPlayerId;
        if (this.pendingBonus) this.showBonusModal();
    }

    setConnected(connected) {
        this.connected = connected;
        document.getElementById('connection-banner').classList.toggle('hidden', connected);
        if (this.state) this.updateActionButtons();
    }

    // ---- What differs from the one-device game ----

    get viewerId() {
        return this.seat;
    }

    canAct() {
        return this.connected && !this.sending && !this.pendingBonus && !this.turnDone &&
            !this.state.gameOver && this.state.currentPlayerId === this.seat;
    }

    turnSubtitle(player) {
        if (player.id === this.seat) return 'Ваш хід';
        return player.isAI ? 'Хід бота' : 'Ходить';
    }

    runAITurnLoop() {} // the server plays the AI seats

    confirmTurn() {
        if (this.connected && !this.sending && this.turnDone) this.send('confirm', {});
    }

    undoAction() {
        if (this.connected && !this.sending && this.canUndo) this.send('undo', {});
    }

    undoAvailable() {
        return Boolean(this.canUndo) && this.connected;
    }

    updateActionButtons() {
        super.updateActionButtons();
        if (this.canAct()) return;
        const waiting = this.turnDone ? 'Підтвердіть або скасуйте хід' : 'Дочекайтеся свого ходу';
        document.querySelectorAll('.action-btn').forEach(btn => {
            btn.disabled = true;
            btn.title = waiting;
        });
    }

    updatePlayerPanels() {
        super.updatePlayerPanels();
        document.querySelectorAll('#player-panels .player-panel').forEach((panel, i) => {
            const name = panel.querySelector('.player-panel-name');
            const note = i === this.seat ? 'ви' : (this.seats[i] && !this.seats[i].online ? 'не в мережі' : '');
            if (!note) return;
            const chip = document.createElement('span');
            chip.className = `seat-chip${note === 'не в мережі' ? ' offline' : ''}`;
            chip.textContent = note;
            name.append(' ', chip);
        });
    }

    resetSelection() {
        this.selectedAction = null;
        this.actionStep = 0;
        this.pendingData = {};
        this.selectedCard = null;
        this.renderer.clearHighlights();
        super.closeModal();
    }

    processActionStep() {
        if (this.selectedCard === null || !this.canAct()) return;
        const cardIndex = this.selectedCard;

        if (this.selectedAction === ACTIONS.SCOUT) {
            const cards = this.pendingData.scoutCards;
            if (!cards.includes(cardIndex)) cards.push(cardIndex);
            if (cards.length < 3) {
                this.selectedCard = null;
                this.updatePhaseBar();
                this.updateHand();
                return;
            }
        }
        const { buildTargets, ...data } = this.pendingData;
        this.send('action', { action: this.selectedAction, data, cardIndex });
    }

    async send(command, body) {
        this.sending = true;
        this.updateActionButtons();
        const version = this.version;
        try {
            await OnlineApi.post(`rooms/${this.session.code}/${command}`, { ...body, version }, this.session.token);
        } catch (error) {
            this.showToast(error.message, 'error');
            // A newer snapshot has already reset everything
            if (this.version !== version) return;
            this.sending = false;
            if (this.pendingBonus) this.showBonusModal();
            else this.cancelAction();
        }
    }

    // The merchant bonus has to be answered, so its window cannot be dismissed
    closeModal() {
        if (this.pendingBonus && !this.sending) return;
        super.closeModal();
    }

    showBonusModal() {
        this.pickFreeDevelop(this.seat, type => {
            this.send('bonus', { type });
            super.closeModal();
        });
    }

    showGameOver() {
        super.showGameOver();
        document.getElementById('new-game-btn').onclick = () => Online.leave();
    }
}

// ============================================================================
// Server connection
// ============================================================================

const OnlineApi = {
    async post(path, body, token) {
        let response;
        try {
            response = await fetch(`api/${path}`, {
                method: 'POST',
                headers: { 'Content-Type': 'application/json', ...(token && { Authorization: `Bearer ${token}` }) },
                body: JSON.stringify(body),
            });
        } catch {
            throw new Error('Немає звʼязку з сервером');
        }
        const result = await response.json().catch(() => ({}));
        if (!response.ok) throw new Error(result.error || 'Помилка сервера');
        return result;
    },

    // Calls onSnapshot until the stream ends. Resolves to 'lost' (try again)
    // or to a message when there is nothing to come back to.
    async listen(session, onSnapshot) {
        const abort = new AbortController();
        // The server sends something every 15 s, so silence means a dead link
        let watchdog;
        const alive = () => {
            clearTimeout(watchdog);
            watchdog = setTimeout(() => abort.abort(), 40000);
        };
        try {
            alive();
            const response = await fetch(`api/rooms/${session.code}/events`, {
                headers: { Authorization: `Bearer ${session.token}` },
                cache: 'no-store',
                signal: abort.signal,
            });
            if (response.status === 401 || response.status === 404) return (await response.json()).error;
            if (!response.ok) return 'lost';

            const reader = response.body.getReader();
            const decoder = new TextDecoder();
            let buffer = '';
            for (;;) {
                const { done, value } = await reader.read();
                if (done) return 'lost';
                alive();
                buffer += decoder.decode(value, { stream: true });
                const lines = buffer.split('\n');
                buffer = lines.pop();
                for (const line of lines.filter(Boolean)) {
                    const message = JSON.parse(line);
                    if (message.closed) return 'Вас прибрали з цієї гри';
                    onSnapshot(message);
                }
            }
        } catch (error) {
            if (!abort.signal.aborted && !(error instanceof TypeError)) console.error(error);
            return 'lost';
        } finally {
            clearTimeout(watchdog);
            abort.abort();
        }
    },
};

// ============================================================================
// Lobby
// ============================================================================

const Online = {
    STORAGE: 'brassOnlineSeats', // { [code]: { token, savedAt } }
    session: null,
    ui: null,

    el(id) {
        return document.getElementById(id);
    },

    async init() {
        let info;
        try {
            info = await (await fetch('api/info', { cache: 'no-store' })).json();
        } catch {
            return; // no game server here
        }
        if (!info.online) return;

        this.el('mode-tabs').classList.remove('hidden');
        this.el('access-code-group').classList.toggle('hidden', !info.accessCodeRequired);
        document.querySelectorAll('.mode-btn').forEach(btn =>
            btn.addEventListener('click', () => this.showMode(btn.dataset.mode)));
        document.querySelectorAll('.online-count-btn').forEach(btn => btn.addEventListener('click', () => {
            document.querySelectorAll('.online-count-btn').forEach(b => b.classList.toggle('active', b === btn));
        }));
        this.el('create-room-btn').addEventListener('click', () => this.enter('rooms', {
            name: this.el('online-name').value,
            accessCode: this.el('access-code').value,
            playerCount: Number(document.querySelector('.online-count-btn.active').dataset.count),
        }));
        this.el('join-room-btn').addEventListener('click', () => {
            const code = this.el('join-code').value.trim().toUpperCase();
            if (!/^[A-Z0-9]{6}$/.test(code)) return this.showError('Введіть код гри з 6 символів');
            this.enter(`rooms/${code}/join`, { name: this.el('online-name').value });
        });
        this.el('start-room-btn').addEventListener('click', () => this.lobbyCommand('start', {
            fillWithAI: true, difficulty: this.el('lobby-difficulty').value,
        }));
        this.el('copy-invite-btn').addEventListener('click', () => this.copy('invite-link'));
        this.el('copy-personal-btn').addEventListener('click', () => this.copy('personal-link'));
        window.addEventListener('hashchange', () => location.reload());

        this.showMode('online');
        this.openFromAddress();
    },

    showMode(mode) {
        document.querySelectorAll('.mode-btn').forEach(b => b.classList.toggle('active', b.dataset.mode === mode));
        this.el('online-form').classList.toggle('hidden', mode !== 'online');
        this.el('local-form').classList.toggle('hidden', mode !== 'local');
    },

    showError(message) {
        this.el('online-error').textContent = message;
    },

    seats() {
        try { return JSON.parse(localStorage.getItem(this.STORAGE)) || {}; } catch { return {}; }
    },

    saveSeats(seats) {
        try { localStorage.setItem(this.STORAGE, JSON.stringify(seats)); } catch { /* private mode */ }
    },

    // #room=CODE invites; #room=CODE&key=TOKEN returns to a seat on any device
    openFromAddress() {
        const params = new URLSearchParams(location.hash.slice(1));
        const code = (params.get('room') || '').toUpperCase();
        const seats = this.seats();
        const token = params.get('key') || (seats[code] && seats[code].token);
        if (code && token) return this.connect({ code, token });
        this.el('join-code').value = code;

        const [last] = Object.entries(seats).sort((a, b) => b[1].savedAt - a[1].savedAt);
        if (code || !last) return;
        const button = this.el('resume-btn');
        button.textContent = `Повернутися в гру ${last[0]}`;
        button.classList.remove('hidden');
        button.addEventListener('click', () => this.connect({ code: last[0], token: last[1].token }));
    },

    async enter(path, body) {
        this.showError('');
        try {
            const { code, token } = await OnlineApi.post(path, body);
            this.connect({ code, token });
        } catch (error) {
            this.showError(error.message);
        }
    },

    async lobbyCommand(command, body) {
        this.el('lobby-error').textContent = '';
        try {
            await OnlineApi.post(`rooms/${this.session.code}/${command}`, body, this.session.token);
        } catch (error) {
            this.el('lobby-error').textContent = error.message;
        }
    },

    async connect(session) {
        this.session = session;
        this.saveSeats({ ...this.seats(), [session.code]: { token: session.token, savedAt: Date.now() } });
        // Keep the secret key out of the address bar and the history
        history.replaceState(null, '', `#room=${session.code}`);

        let delay = 500;
        for (;;) {
            const reason = await OnlineApi.listen(session, snapshot => {
                delay = 500;
                if (this.ui) this.ui.setConnected(true);
                this.show(snapshot);
            });
            if (reason !== 'lost') {
                this.forget(session.code);
                this.el('lobby').classList.add('hidden');
                this.el('online-entry').classList.remove('hidden');
                this.showError(reason);
                return;
            }
            if (this.ui) this.ui.setConnected(false);
            await new Promise(resolve => setTimeout(resolve, delay));
            delay = Math.min(delay * 2, 8000);
        }
    },

    forget(code) {
        const seats = this.seats();
        delete seats[code];
        this.saveSeats(seats);
        history.replaceState(null, '', location.pathname);
    },

    leave() {
        this.forget(this.session.code);
        location.reload();
    },

    show(snapshot) {
        if (!snapshot.game) return this.showLobby(snapshot);
        if (this.ui) return this.ui.applySnapshot(snapshot);

        this.el('setup-screen').classList.remove('active');
        this.el('game-screen').classList.add('active');
        this.ui = new OnlineUIManager(this.session);
        const renderer = new BoardRenderer(this.el('game-board'));
        renderer.render(Object.assign(Object.create(GameState.prototype), snapshot.game.state));
        this.ui.attach(snapshot, renderer);
    },

    showLobby(snapshot) {
        const { code, seat, seats } = snapshot;
        this.showMode('online');
        this.el('online-entry').classList.add('hidden');
        this.el('lobby').classList.remove('hidden');
        this.el('lobby-code').textContent = code;
        const base = `${location.origin}${location.pathname}#room=${code}`;
        this.el('invite-link').value = base;
        this.el('personal-link').value = `${base}&key=${this.session.token}`;

        const list = this.el('lobby-seats');
        list.textContent = '';
        seats.forEach((s, i) => {
            const row = document.createElement('div');
            row.className = 'player-name-input lobby-seat';
            const swatch = document.createElement('div');
            swatch.className = 'color-swatch';
            swatch.style.background = PLAYER_COLORS[i];
            const name = document.createElement('span');
            name.className = `lobby-seat-name${s ? '' : ' empty'}`;
            name.textContent = s ? `${s.name}${i === seat ? ' (ви)' : ''}${s.online ? '' : ' — не в мережі'}` : 'Чекаємо на гравця…';
            row.append(swatch, name);
            if (s && i !== 0 && (seat === 0 || seat === i)) {
                const remove = document.createElement('button');
                remove.className = 'btn-small';
                remove.textContent = i === seat ? 'Вийти' : 'Прибрати';
                remove.addEventListener('click', () => this.lobbyCommand('remove', { seat: i }));
                row.append(remove);
            }
            list.append(row);
        });

        const isHost = seat === 0;
        const empty = seats.filter(s => !s).length;
        this.el('host-controls').classList.toggle('hidden', !isHost);
        this.el('guest-note').classList.toggle('hidden', isHost);
        this.el('ai-fill-group').classList.toggle('hidden', empty === 0);
        this.el('start-room-btn').textContent = empty ? `Почати, ботів: ${empty}` : 'Почати гру';
    },

    // navigator.clipboard is missing on plain http, so select the text as well
    async copy(id) {
        const input = this.el(id);
        input.select();
        let copied = false;
        try {
            await navigator.clipboard.writeText(input.value);
            copied = true;
        } catch {
            copied = document.execCommand('copy');
        }
        this.el('lobby-error').textContent = copied ? 'Посилання скопійовано' : 'Натисніть Ctrl+C, щоб скопіювати';
    },
};

document.addEventListener('DOMContentLoaded', () => Online.init());
