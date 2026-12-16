import { PHASES } from '/shared/rulesEngine.js';

const socket = window.io();

const STORAGE_KEY = 'sindhi_taash_session';
const FX_PREF_KEY = 'sindhi_taash_fast_fx';

// Balanced clockwise seat angles (degrees; 90 = bottom, 180 = left, 270 = top, 0 = right)
const SEAT_ANGLES = {
  2: [90, 270],
  3: [90, 215, 325],
  4: [90, 180, 270, 0],
  5: [90, 162, 226, 314, 18],
  6: [90, 154, 208, 270, 332, 26],
  7: [90, 146, 194, 244, 296, 346, 34],
  8: [90, 140, 184, 226, 270, 314, 356, 40],
};

const SUITS = [
  { symbol: '♠', red: false },
  { symbol: '♥', red: true },
  { symbol: '♦', red: true },
  { symbol: '♣', red: false },
];

const appState = {
  connected: false,
  tab: 'SINGLE',
  error: null,
  room: null,
  playerId: null,
  token: null,
  serverInfo: null,
  showRulesModal: false,
  showLoanModal: false,
  showHandResultModal: false,
  fastFx: localStorage.getItem(FX_PREF_KEY) === '1',
  betInput: '',
  loanInput: '100',
  lastTurnKey: null,
  form: {
    hostName: 'Player 1',
    joinName: 'Player 2',
    joinCode: '',
    bidAmount: 10,
    startingChips: 500,
    numHands: 5,
    numPlayers: 4,
    localTotalPlayers: 4,
    localHumanCount: 3,
    localNames: ['Player 1', 'Player 2', 'Player 3', 'Player 4', 'Player 5', 'Player 6', 'Player 7', 'Player 8'],
    turnTimeoutSec: 45,
  },
};

// Snapshot for GSAP transitions across renders
let prevSnapshot = {
  roomCode: null,
  handNumber: null,
  phase: null,
  pot: 0,
  turnsTaken: 0,
  myBlind: null,
  firstDrawShownForRoom: null,
  lastActionKey: null,
};

function prefersReducedMotion() {
  return appState.fastFx || window.matchMedia?.('(prefers-reduced-motion: reduce)').matches;
}

// Exact evaluator for CSS cubic-bezier(0.22, 1, 0.36, 1) compatible with GSAP ease
function easeOutExpoish(t) {
  const x1 = 0.22, y1 = 1.0, x2 = 0.36, y2 = 1.0;
  let lo = 0, hi = 1, u = t;
  for (let i = 0; i < 12; i++) {
    u = (lo + hi) * 0.5;
    const inv = 1 - u;
    const x = 3 * inv * inv * u * x1 + 3 * inv * u * u * x2 + u * u * u;
    if (x < t) lo = u;
    else hi = u;
  }
  const inv = 1 - u;
  return 3 * inv * inv * u * y1 + 3 * inv * u * u * y2 + u * u * u;
}

function saveSession(roomCode, playerId, token, mode) {
  sessionStorage.setItem(STORAGE_KEY, JSON.stringify({ roomCode, playerId, token, mode }));
}

function loadSession() {
  try {
    const raw = sessionStorage.getItem(STORAGE_KEY);
    return raw ? JSON.parse(raw) : null;
  } catch {
    return null;
  }
}

function clearSession() {
  sessionStorage.removeItem(STORAGE_KEY);
}

function escapeHtml(str) {
  return String(str ?? '')
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;');
}

function initialsOf(name) {
  const clean = String(name || '?').replace(/\(bot\)/gi, '').replace(/[^a-zA-Z0-9\s]/g, '').trim();
  const parts = clean.split(/\s+/).filter(Boolean);
  if (parts.length >= 2) return (parts[0][0] + parts[1][0]).toUpperCase();
  return (clean || '?').slice(0, 2).toUpperCase();
}

function showToast(message, durationMs = 3400) {
  if (!message) return;
  const layer = document.getElementById('toast-layer');
  if (!layer) return;

  const pill = document.createElement('div');
  pill.className = 'toast-pill';
  pill.textContent = message;
  layer.replaceChildren(pill);

  const gsap = window.gsap;
  if (gsap && !prefersReducedMotion()) {
    gsap.fromTo(
      pill,
      { y: -14, opacity: 0 },
      { y: 0, opacity: 1, duration: 0.24, ease: easeOutExpoish }
    );
  }

  clearTimeout(pill._hideTimer);
  pill._hideTimer = setTimeout(() => {
    if (gsap && !prefersReducedMotion()) {
      gsap.to(pill, {
        y: -10,
        opacity: 0,
        duration: 0.22,
        ease: easeOutExpoish,
        onComplete: () => pill.remove(),
      });
    } else {
      pill.remove();
    }
  }, durationMs);
}

function formatActionToast(room) {
  const g = room?.game;
  if (!g || !g.lastAction) return '';
  const a = g.lastAction;
  const nameOf = (id) => g.players.find((p) => p.id === id)?.name || id;

  switch (a.type) {
    case 'HAND_STARTED':
      return `Hand #${a.handNumber} · ${nameOf(a.starterPlayerId)} starts`;
    case 'LOOK':
      return `${nameOf(a.playerId)} peeked — now SEEN`;
    case 'BET':
      return `${nameOf(a.playerId)} ${a.isBlind ? 'Blind' : 'Chaal'} ${a.amount}`;
    case 'RAISE':
      return `${nameOf(a.playerId)} raised to ${a.amount}`;
    case 'PACK':
      return `${nameOf(a.playerId)} packed`;
    case 'TAKE_LOAN':
      return `${nameOf(a.playerId)} borrowed ${a.amount}`;
    case 'SIDE_SHOW_REQUEST':
      return `${nameOf(a.playerId)} asked ${nameOf(a.targetId)} for Side Show`;
    case 'SIDE_SHOW_REFUSE':
      return `${nameOf(a.playerId)} refused Side Show`;
    case 'SIDE_SHOW_ACCEPT':
      return `Side Show: ${nameOf(a.packedId)} packed`;
    case 'SIDE_SHOW_TIE':
      return `Side Show tie: ${nameOf(a.askerId)} & ${nameOf(a.targetId)}`;
    case 'SIDE_SHOW_TIE_RESOLVED':
      return `Agreed: ${nameOf(a.packedId)} packs, ${nameOf(a.survivorId)} stays`;
    case 'SHOW':
      return `${nameOf(a.playerId)} called SHOW!`;
    default:
      return '';
  }
}

async function fetchServerInfo(roomCode = null) {
  try {
    const q = roomCode ? `?room=${encodeURIComponent(roomCode)}` : '';
    const res = await fetch(`/api/server-info${q}`);
    if (res.ok) {
      appState.serverInfo = await res.json();
      render();
    }
  } catch {
    // ignore
  }
}

function emitWithAck(event, payload) {
  return new Promise((resolve) => {
    socket.emit(event, payload, (res) => resolve(res || { ok: false, error: 'No server response' }));
  });
}

async function createRoom(mode) {
  appState.error = null;
  const f = appState.form;
  let payload;
  if (mode === 'SINGLE') {
    payload = {
      mode: 'SINGLE',
      hostName: f.hostName,
      config: {
        bidAmount: Number(f.bidAmount),
        startingChips: Number(f.startingChips),
        numHands: Number(f.numHands),
        numPlayers: Number(f.numPlayers),
      },
    };
  } else if (mode === 'LOCAL') {
    const total = Number(f.localTotalPlayers);
    const humans = Math.min(total, Math.max(2, Number(f.localHumanCount)));
    payload = {
      mode: 'LOCAL',
      localPlayerNames: f.localNames.slice(0, humans),
      config: {
        bidAmount: Number(f.bidAmount),
        startingChips: Number(f.startingChips),
        numHands: Number(f.numHands),
        numPlayers: total,
      },
    };
  } else {
    payload = {
      mode: 'LAN',
      hostName: f.hostName,
      config: {
        bidAmount: Number(f.bidAmount),
        startingChips: Number(f.startingChips),
        numHands: Number(f.numHands),
        numPlayers: Number(f.numPlayers),
        turnTimeoutSec: Number(f.turnTimeoutSec),
      },
    };
  }

  const res = await emitWithAck('create_room', payload);
  if (!res.ok) {
    appState.error = res.error;
    render();
    return;
  }
  appState.room = res.state;
  appState.playerId = res.playerId;
  appState.token = res.token;
  saveSession(res.roomCode, res.playerId, res.token, res.state.mode);
  if (res.state.mode === 'LAN') {
    fetchServerInfo(res.roomCode);
  }
  render();
  runPostRenderAnimations();
}

async function joinLanRoom() {
  appState.error = null;
  const f = appState.form;
  const code = f.joinCode.trim().toUpperCase();
  if (!code) {
    appState.error = 'Enter a room code.';
    render();
    return;
  }
  const saved = loadSession();
  const token = saved && saved.roomCode === code ? saved.token : null;
  const res = await emitWithAck('join_room', {
    roomCode: code,
    playerName: f.joinName,
    token,
  });
  if (!res.ok) {
    appState.error = res.error;
    render();
    return;
  }
  appState.room = res.state;
  appState.playerId = res.playerId;
  appState.token = res.token;
  saveSession(res.roomCode, res.playerId, res.token, res.state.mode);
  fetchServerInfo(res.roomCode);
  render();
  runPostRenderAnimations();
}

async function sendAction(action) {
  if (!appState.room) return;
  appState.error = null;
  const res = await emitWithAck('game_action', {
    roomCode: appState.room.roomCode,
    action,
  });
  if (!res.ok) {
    appState.error = res.error;
    if (res.code === 'INSUFFICIENT_CHIPS') {
      appState.loanInput = String(Math.max(10, res.required || 50));
      appState.showLoanModal = true;
    }
    render();
  }
}

async function revealLocalTurn(playerId) {
  if (!appState.room) return;
  appState.error = null;
  const res = await emitWithAck('local_reveal_turn', {
    roomCode: appState.room.roomCode,
    playerId,
  });
  if (!res.ok) {
    appState.error = res.error;
    render();
  }
}

function leaveRoom() {
  clearSession();
  appState.room = null;
  appState.playerId = null;
  appState.token = null;
  appState.error = null;
  appState.showLoanModal = false;
  appState.showHandResultModal = false;
  appState.lastTurnKey = null;
  prevSnapshot = {
    roomCode: null,
    handNumber: null,
    phase: null,
    pot: 0,
    turnsTaken: 0,
    myBlind: null,
    firstDrawShownForRoom: null,
    lastActionKey: null,
  };
  window.history.replaceState({}, '', '/');
  render();
}

// Socket listeners
socket.on('connect', async () => {
  appState.connected = true;
  const params = new URLSearchParams(window.location.search);
  const urlRoom = params.get('room')?.toUpperCase() || '';
  if (urlRoom) {
    appState.form.joinCode = urlRoom;
    appState.tab = 'LAN_JOIN';
  }

  const saved = loadSession();
  if (saved && saved.roomCode && saved.token && (!urlRoom || urlRoom === saved.roomCode)) {
    const res = await emitWithAck('rejoin_room', {
      roomCode: saved.roomCode,
      token: saved.token,
    });
    if (res.ok) {
      appState.room = res.state;
      appState.playerId = res.playerId;
      appState.token = res.token;
      if (res.state.mode === 'LAN') fetchServerInfo(res.roomCode);
    } else {
      clearSession();
    }
  }
  fetchServerInfo(appState.room?.roomCode || null);
  render();
  runPostRenderAnimations();
});

socket.on('disconnect', () => {
  appState.connected = false;
  render();
});

socket.on('room_state', (roomPayload) => {
  appState.room = roomPayload;
  const g = roomPayload.game;
  const avail = g?.availableActions;
  if (avail?.betConstraints) {
    const turnKey = `${g.handNumber}-${g.currentTurnIndex}-${g.turnsTaken}-${avail.betConstraints.minBet}`;
    if (appState.lastTurnKey !== turnKey) {
      appState.lastTurnKey = turnKey;
      appState.betInput = String(avail.betConstraints.minBet);
    }
  } else {
    appState.lastTurnKey = null;
  }
  if (g && g.phase !== PHASES.HAND_OVER && g.phase !== PHASES.GAME_OVER) {
    appState.showHandResultModal = false;
  }
  render();
  runPostRenderAnimations();
});

// Live SVG countdown ring + timer text update
setInterval(() => {
  if (appState.room?.turnDeadline) {
    const totalMs = (appState.room.turnTimeoutSec || 45) * 1000;
    const remMs = Math.max(0, appState.room.turnDeadline - Date.now());
    const frac = Math.min(1, Math.max(0, remMs / totalMs));
    const ring = document.getElementById('active-turn-ring');
    if (ring) {
      const c = 119.4; // 2 * pi * 19
      ring.style.strokeDasharray = String(c);
      ring.style.strokeDashoffset = String(c * (1 - frac));
    }
    const pill = document.getElementById('turn-timer-pill');
    if (pill) {
      pill.textContent = `${Math.ceil(remMs / 1000)}s`;
    }
  }
}, 200);

/* ========================
   GSAP ANIMATION ENGINE
   ======================== */
function spawnFlyingChip(fromEl, toEl, delay = 0) {
  const gsap = window.gsap;
  const fxLayer = document.getElementById('fx-layer');
  if (!gsap || !fxLayer || !fromEl || !toEl || prefersReducedMotion()) return;

  const r1 = fromEl.getBoundingClientRect();
  const r2 = toEl.getBoundingClientRect();
  if (!r1.width || !r2.width) return;

  const chip = document.createElement('div');
  chip.className = 'flying-chip';
  fxLayer.appendChild(chip);

  const startX = r1.left + r1.width / 2;
  const startY = r1.top + r1.height / 2;
  const endX = r2.left + r2.width / 2;
  const endY = r2.top + r2.height / 2;

  gsap.fromTo(
    chip,
    { x: startX, y: startY, scale: 0.7, opacity: 0.95 },
    {
      x: endX,
      y: endY,
      scale: 1,
      opacity: 0.1,
      duration: 0.44,
      delay,
      ease: easeOutExpoish,
      onComplete: () => chip.remove(),
    }
  );
}

function launchConfetti() {
  const gsap = window.gsap;
  const fxLayer = document.getElementById('fx-layer');
  if (!gsap || !fxLayer || prefersReducedMotion()) return;

  const colors = ['#d4a24c', '#efc573', '#35d07f', '#e85d68', '#68a2f7'];
  const cx = window.innerWidth / 2;
  const cy = window.innerHeight * 0.42;

  for (let i = 0; i < 28; i++) {
    const bit = document.createElement('div');
    bit.className = 'confetti-bit';
    bit.style.background = colors[i % colors.length];
    fxLayer.appendChild(bit);

    const angle = (Math.PI * 2 * i) / 28 + (Math.random() - 0.5) * 0.35;
    const dist = 120 + Math.random() * 200;
    gsap.fromTo(
      bit,
      { x: cx, y: cy, scale: 0.6, rotation: 0, opacity: 1 },
      {
        x: cx + Math.cos(angle) * dist,
        y: cy + Math.sin(angle) * dist + 70,
        scale: 1,
        rotation: (Math.random() - 0.5) * 360,
        opacity: 0,
        duration: 0.95 + Math.random() * 0.45,
        ease: easeOutExpoish,
        onComplete: () => bit.remove(),
      }
    );
  }
}

function runPostRenderAnimations() {
  const r = appState.room;
  const g = r?.game;
  if (!r || !g) return;

  const gsap = window.gsap;
  const reduced = prefersReducedMotion();
  const me = g.players.find((p) => p.id === r.viewerId);

  // Toast for Hand 1 First-Turn Draw (short auto-hiding instead of long banner)
  if (g.firstDraw && g.handNumber === 1 && prevSnapshot.firstDrawShownForRoom !== r.roomCode) {
    prevSnapshot.firstDrawShownForRoom = r.roomCode;
    const nameOf = (id) => g.players.find((p) => p.id === id)?.name || id;
    const round = g.firstDraw.rounds[g.firstDraw.rounds.length - 1];
    const summary = round.draws.map((d) => `${nameOf(d.playerId)}:${d.card.rank}`).join(' · ');
    showToast(`Draw (${summary}) → ${nameOf(g.firstDraw.starterPlayerId)} starts!`, 4200);
  } else if (g.lastAction) {
    const key = JSON.stringify(g.lastAction) + `-${g.handNumber}-${g.turnsTaken}-${g.pot}`;
    if (key !== prevSnapshot.lastActionKey) {
      prevSnapshot.lastActionKey = key;
      if (g.lastAction.type !== 'CHOOSE_ANTE') {
        const msg = formatActionToast(r);
        if (msg) showToast(msg, 2800);
      }
    }
  }

  // Deal animation when entering BETTING from ANTE
  if (
    gsap &&
    !reduced &&
    prevSnapshot.phase === PHASES.ANTE &&
    g.phase === PHASES.BETTING
  ) {
    const deckEl = document.getElementById('deck-anchor');
    const deckRect = deckEl?.getBoundingClientRect();
    const cards = document.querySelectorAll('.table-felt .playing-card');
    if (deckRect && cards.length) {
      cards.forEach((cardEl, idx) => {
        const cr = cardEl.getBoundingClientRect();
        const dx = deckRect.left + deckRect.width / 2 - (cr.left + cr.width / 2);
        const dy = deckRect.top + deckRect.height / 2 - (cr.top + cr.height / 2);
        gsap.fromTo(
          cardEl,
          { x: dx, y: dy, scale: 0.45, opacity: 0 },
          {
            x: 0,
            y: 0,
            scale: 1,
            opacity: 1,
            duration: 0.52,
            delay: Math.min(idx * 0.085, 0.9),
            ease: easeOutExpoish,
          }
        );
      });
    }
  }

  // 3D rotateY card flip when Blind -> Seen on my hand
  if (
    gsap &&
    !reduced &&
    me &&
    prevSnapshot.myBlind === true &&
    me.isBlind === false &&
    g.phase === PHASES.BETTING
  ) {
    const myCards = document.querySelectorAll('.my-hand-cards .playing-card');
    if (myCards.length) {
      gsap.fromTo(
        myCards,
        { rotateY: 180, scale: 0.94 },
        {
          rotateY: 0,
          scale: 1,
          duration: 0.56,
          stagger: 0.08,
          ease: easeOutExpoish,
        }
      );
    }
  }

  // Chip flight + Pot count-up when pot increases
  if (g.pot > prevSnapshot.pot && g.lastAction?.playerId) {
    const actorSeat = document.querySelector(`[data-seat-id="${CSS.escape(g.lastAction.playerId)}"]`);
    const potTarget = document.getElementById('pot-chip-target');
    spawnFlyingChip(actorSeat, potTarget);

    const potValEl = document.getElementById('pot-value');
    if (gsap && !reduced && potValEl) {
      const counter = { val: prevSnapshot.pot };
      gsap.to(counter, {
        val: g.pot,
        duration: 0.38,
        ease: easeOutExpoish,
        onUpdate: () => {
          potValEl.textContent = String(Math.round(counter.val));
        },
      });
    }
  }

  // Winner celebration when transitioning into HAND_OVER or GAME_OVER
  if (
    (g.phase === PHASES.HAND_OVER || g.phase === PHASES.GAME_OVER) &&
    prevSnapshot.phase !== PHASES.HAND_OVER &&
    prevSnapshot.phase !== PHASES.GAME_OVER &&
    g.handResult
  ) {
    const potTarget = document.getElementById('pot-chip-target');
    g.handResult.payouts.forEach((po, idx) => {
      const winnerSeat = document.querySelector(`[data-seat-id="${CSS.escape(po.playerId)}"]`);
      spawnFlyingChip(potTarget, winnerSeat, idx * 0.1);
    });
    launchConfetti();
    const delayMs = reduced ? 120 : 950;
    clearTimeout(appState._handModalTimer);
    appState._handModalTimer = setTimeout(() => {
      if (
        appState.room?.game &&
        (appState.room.game.phase === PHASES.HAND_OVER || appState.room.game.phase === PHASES.GAME_OVER)
      ) {
        appState.showHandResultModal = true;
        render();
      }
    }, delayMs);
  }

  prevSnapshot = {
    roomCode: r.roomCode,
    handNumber: g.handNumber,
    phase: g.phase,
    pot: g.pot,
    turnsTaken: g.turnsTaken,
    myBlind: me ? me.isBlind : null,
    firstDrawShownForRoom: prevSnapshot.firstDrawShownForRoom,
    lastActionKey: prevSnapshot.lastActionKey,
  };
}

/* ========================
   RENDER HELPERS
   ======================== */
function renderCard(card, { hidden = false, size = 'md' } = {}) {
  const sizeCls = size === 'sm' ? 'sm' : size === 'lg' ? 'lg' : '';
  if (hidden || !card) {
    return `
      <div class="playing-card ${sizeCls}" aria-label="Face-down card">
        <div class="card-back-face">
          <div class="card-back-emblem"><span>ST</span></div>
        </div>
      </div>
    `;
  }
  const suitIdx = Math.abs((card.id ?? card.rank) % 4);
  const suit = SUITS[suitIdx];
  const colorCls = suit.red ? 'is-red' : '';
  const nineCls = card.rank === 9 ? 'is-nine' : '';
  return `
    <div class="playing-card ${sizeCls}">
      <div class="card-face ${colorCls} ${nineCls}">
        <div class="card-corner">
          <span>${card.rank}</span>
          <span class="card-suit-mini">${suit.symbol}</span>
        </div>
        <div class="card-center-pip">
          <span class="card-center-rank">${card.rank}</span>
          <span class="card-center-suit">${suit.symbol}</span>
        </div>
        <div class="card-corner bottom">
          <span>${card.rank}</span>
          <span class="card-suit-mini">${suit.symbol}</span>
        </div>
      </div>
    </div>
  `;
}

function renderChipStackSvg() {
  return `
    <svg class="chip-stack-svg" viewBox="0 0 64 48" aria-hidden="true">
      <g transform="translate(4,6)">
        <ellipse cx="16" cy="30" rx="14" ry="6" fill="#7d1924" stroke="#f0c775" stroke-width="1.3"/>
        <ellipse cx="16" cy="25" rx="14" ry="6" fill="#9c212f" stroke="#f0c775" stroke-width="1.3"/>
        <ellipse cx="16" cy="20" rx="14" ry="6" fill="#b42a39" stroke="#f6d88d" stroke-width="1.3"/>
        <ellipse cx="16" cy="15" rx="14" ry="6" fill="#214275" stroke="#f6d88d" stroke-width="1.3"/>
      </g>
      <g transform="translate(24,0)">
        <ellipse cx="16" cy="34" rx="14" ry="6" fill="#8b621b" stroke="#f6d88d" stroke-width="1.3"/>
        <ellipse cx="16" cy="29" rx="14" ry="6" fill="#b58126" stroke="#f6d88d" stroke-width="1.3"/>
        <ellipse cx="16" cy="24" rx="14" ry="6" fill="#d4a24c" stroke="#fff0c2" stroke-width="1.3"/>
        <ellipse cx="16" cy="19" rx="14" ry="6" fill="#e6b85e" stroke="#fff5d6" stroke-width="1.3"/>
      </g>
    </svg>
  `;
}

function renderTopbar() {
  const r = appState.room;
  const g = r?.game;
  return `
    <header class="topbar">
      <div class="brand">
        <div class="brand-crest">ST</div>
        <div class="brand-title-wrap">
          <h1 class="brand-title">Sindhi Taash</h1>
          <span class="status-dot ${appState.connected ? 'online' : ''}" title="${appState.connected ? 'Connected' : 'Reconnecting'}"></span>
          ${r ? `<span class="top-pill">Room <strong>${escapeHtml(r.roomCode)}</strong></span>` : ''}
          ${g ? `<span class="top-pill">Hand <strong>${g.handNumber}/${g.config.numHands}</strong></span>` : ''}
        </div>
      </div>

      <div class="top-actions">
        <button class="icon-btn ${appState.fastFx ? '' : 'accent'}" data-action="toggle-fx" title="${appState.fastFx ? 'Switch to Full Animations' : 'Switch to Fast/Muted Animations'}">
          <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2"><path d="M13 2L3 14h9l-1 8 10-12h-9l1-8z"/></svg>
          <span class="btn-label">${appState.fastFx ? 'Fast' : 'FX'}</span>
        </button>
        ${g && g.phase !== PHASES.GAME_OVER ? `
          <button class="icon-btn accent" data-action="open-loan" title="Borrow chips from bank">
            <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2"><circle cx="12" cy="12" r="9"/><path d="M12 7v10M9 10h4.5a1.5 1.5 0 0 1 0 3H10.5a1.5 1.5 0 0 0 0 3H15"/></svg>
            <span class="btn-label">Loan</span>
          </button>
        ` : ''}
        <button class="icon-btn" data-action="open-rules" title="Game Rules">
          <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2"><circle cx="12" cy="12" r="9"/><path d="M12 16v-4M12 8h.01"/></svg>
          <span class="btn-label">Rules</span>
        </button>
        ${r ? `
          <button class="icon-btn danger" data-action="leave-room" title="Leave Room">
            <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2"><path d="M9 21H5a2 2 0 0 1-2-2V5a2 2 0 0 1 2-2h4M16 17l5-5-5-5M21 12H9"/></svg>
            <span class="btn-label">Leave</span>
          </button>
        ` : ''}
      </div>
    </header>
  `;
}

function renderHome() {
  const f = appState.form;
  const tabs = [
    { id: 'SINGLE', label: 'Single Player' },
    { id: 'LOCAL', label: 'Local Pass & Play' },
    { id: 'LAN_HOST', label: 'Host LAN' },
    { id: 'LAN_JOIN', label: 'Join LAN' },
  ];

  let bodyHtml = '';
  if (appState.tab === 'SINGLE') {
    bodyHtml = `
      <h2>Play vs AI Bots</h2>
      <div class="form-grid">
        <div class="field"><label>Your Name</label><input id="inp-hostName" value="${escapeHtml(f.hostName)}" /></div>
        <div class="field"><label>Players (2–8)</label><input id="inp-numPlayers" type="number" min="2" max="8" value="${f.numPlayers}" /></div>
        <div class="field"><label>Bid (Ante)</label><input id="inp-bidAmount" type="number" min="2" step="2" value="${f.bidAmount}" /></div>
        <div class="field"><label>Starting Chips</label><input id="inp-startingChips" type="number" min="0" step="50" value="${f.startingChips}" /></div>
        <div class="field"><label>Hands</label><input id="inp-numHands" type="number" min="1" max="50" value="${f.numHands}" /></div>
      </div>
      <button class="btn btn-gold" data-action="create-single">Deal Table</button>
    `;
  } else if (appState.tab === 'LOCAL') {
    const total = Math.min(8, Math.max(2, Number(f.localTotalPlayers)));
    const humans = Math.min(total, Math.max(2, Number(f.localHumanCount)));
    const nameInputs = Array.from({ length: humans }, (_, i) => `
      <div class="field">
        <label>Seat ${i + 1}</label>
        <input data-local-name="${i}" value="${escapeHtml(f.localNames[i] || `Player ${i + 1}`)}" />
      </div>
    `).join('');

    bodyHtml = `
      <h2>Local Multiplayer (One Device)</h2>
      <div class="form-grid">
        <div class="field"><label>Total Seats (2–8)</label><input id="inp-localTotal" type="number" min="2" max="8" value="${total}" /></div>
        <div class="field"><label>Humans (2–${total})</label><input id="inp-localHumans" type="number" min="2" max="${total}" value="${humans}" /></div>
        <div class="field"><label>Bid (Ante)</label><input id="inp-bidAmount" type="number" min="2" step="2" value="${f.bidAmount}" /></div>
        <div class="field"><label>Starting Chips</label><input id="inp-startingChips" type="number" min="0" step="50" value="${f.startingChips}" /></div>
        <div class="field"><label>Hands</label><input id="inp-numHands" type="number" min="1" max="50" value="${f.numHands}" /></div>
      </div>
      <div class="form-grid">${nameInputs}</div>
      <button class="btn btn-gold" data-action="create-local">Start Pass &amp; Play</button>
    `;
  } else if (appState.tab === 'LAN_HOST') {
    bodyHtml = `
      <h2>Host Online LAN Room</h2>
      <div class="form-grid">
        <div class="field"><label>Host Name</label><input id="inp-hostName" value="${escapeHtml(f.hostName)}" /></div>
        <div class="field"><label>Max Players (2–8)</label><input id="inp-numPlayers" type="number" min="2" max="8" value="${f.numPlayers}" /></div>
        <div class="field"><label>Bid (Ante)</label><input id="inp-bidAmount" type="number" min="2" step="2" value="${f.bidAmount}" /></div>
        <div class="field"><label>Starting Chips</label><input id="inp-startingChips" type="number" min="0" step="50" value="${f.startingChips}" /></div>
        <div class="field"><label>Hands</label><input id="inp-numHands" type="number" min="1" max="50" value="${f.numHands}" /></div>
        <div class="field"><label>Turn Timer (s, 0=off)</label><input id="inp-turnTimeout" type="number" min="0" max="180" value="${f.turnTimeoutSec}" /></div>
      </div>
      <button class="btn btn-gold" data-action="create-lan">Create LAN Room</button>
    `;
  } else {
    bodyHtml = `
      <h2>Join Online LAN Room</h2>
      <div class="form-grid">
        <div class="field"><label>Your Name</label><input id="inp-joinName" value="${escapeHtml(f.joinName)}" /></div>
        <div class="field"><label>Room Code</label><input id="inp-joinCode" style="text-transform:uppercase" maxlength="6" value="${escapeHtml(f.joinCode)}" placeholder="e.g. K7M4P" /></div>
      </div>
      <button class="btn btn-gold" data-action="join-lan">Join Table</button>
    `;
  }

  return `
    <div class="setup-container">
      <div class="card-box">
        <div class="mode-tabs">
          ${tabs.map((t) => `<button class="mode-tab ${appState.tab === t.id ? 'active' : ''}" data-tab="${t.id}">${t.label}</button>`).join('')}
        </div>
        ${bodyHtml}
      </div>
      ${appState.serverInfo ? `
        <div class="card-box">
          <div class="sub-row" style="justify-content:space-between">
            <div>
              <h2>LAN Server</h2>
              <div style="color:var(--muted);font-size:0.86rem">Wi-Fi join URL: <strong style="color:var(--gold-bright)">${escapeHtml(appState.serverInfo.baseUrl)}</strong></div>
            </div>
            ${appState.serverInfo.qrDataUrl ? `<img src="${appState.serverInfo.qrDataUrl}" alt="LAN QR" style="width:76px;height:76px;border-radius:8px;border:2px solid var(--gold)" />` : ''}
          </div>
        </div>
      ` : ''}
    </div>
  `;
}

function renderLobby(room) {
  const isHost = room.hostId === appState.playerId;
  const emptySeats = Math.max(0, room.config.numPlayers - room.lobbySeats.length);

  return `
    <div class="lobby-grid">
      <div class="card-box">
        <h2>LAN Table Lobby</h2>
        <div class="info-banner">
          Bid <strong>${room.config.bidAmount}</strong> · Chips <strong>${room.config.startingChips}</strong> · Hands <strong>${room.config.numHands}</strong> · Seats <strong>${room.lobbySeats.length}/${room.config.numPlayers}</strong> · Timer <strong>${room.turnTimeoutSec ? `${room.turnTimeoutSec}s` : 'Off'}</strong>
        </div>
        <div class="seat-list">
          ${room.lobbySeats.map((s, idx) => `
            <div class="seat-row">
              <span>Seat ${idx + 1}: <strong>${escapeHtml(s.name)}</strong> ${s.id === room.hostId ? '<span class="badge badge-dealer">Host</span>' : ''}</span>
              <span class="badge ${s.connected ? 'badge-seen' : 'badge-offline'}">${s.connected ? 'Ready' : 'Offline'}</span>
            </div>
          `).join('')}
          ${Array.from({ length: emptySeats }, (_, i) => `
            <div class="seat-row" style="opacity:0.5">
              <span>Seat ${room.lobbySeats.length + i + 1}: <em>Open (Bot)</em></span>
              <span class="badge">Empty</span>
            </div>
          `).join('')}
        </div>
        <div style="margin-top:16px">
          ${isHost
            ? `<button class="btn btn-gold" data-action="start-lan-game">Start Game (${emptySeats > 0 ? `Fill ${emptySeats} Bots` : 'Full Table'})</button>`
            : `<span style="color:var(--muted)">Waiting for host to deal...</span>`}
        </div>
      </div>

      <div class="card-box qr-panel">
        <div style="color:var(--muted);font-size:0.78rem;letter-spacing:1px">ROOM CODE</div>
        <div class="room-code-big">${escapeHtml(room.roomCode)}</div>
        ${appState.serverInfo?.qrDataUrl ? `<img src="${appState.serverInfo.qrDataUrl}" alt="Join Room QR Code" />` : ''}
        <div style="margin-top:10px;font-size:0.82rem;word-break:break-all;color:var(--muted)">
          <strong style="color:var(--gold-bright)">${escapeHtml(room.joinUrl)}</strong>
        </div>
        <button class="btn btn-sm" style="margin-top:10px" data-action="copy-join-url">Copy Join Link</button>
      </div>
    </div>
  `;
}

function renderOpponentSeat(room, p, coords) {
  const g = room.game;
  const isTurn = g.phase === PHASES.BETTING && g.players[g.currentTurnIndex]?.id === p.id;
  const isStarter = p.seatIndex === g.starterIndex;
  const isConnected = p.isBot || room.connectedIds.includes(p.id);
  const isWinner =
    (g.phase === PHASES.HAND_OVER || g.phase === PHASES.GAME_OVER) &&
    g.handResult?.payouts.some((po) => po.playerId === p.id);

  let statusBadge = '';
  if (p.status === 'PACKED') {
    statusBadge = `<span class="badge badge-packed">Packed</span>`;
  } else if (g.phase === PHASES.ANTE && p.anteChoice === 'PENDING') {
    statusBadge = `<span class="badge">Ante</span>`;
  } else if (p.isBlind) {
    statusBadge = `<span class="badge badge-blind">Blind</span>`;
  } else {
    statusBadge = `<span class="badge badge-seen">Seen</span>`;
  }

  let cardsHtml = '';
  if (p.cards && p.cards.length === 3) {
    cardsHtml = p.cards.map((c) => renderCard(c, { size: 'sm' })).join('');
  } else if (p.cardCount === 3) {
    cardsHtml = [0, 1, 2].map(() => renderCard(null, { hidden: true, size: 'sm' })).join('');
  } else {
    cardsHtml = [0, 1, 2].map(() => renderCard(null, { hidden: true, size: 'sm' })).join('');
  }

  const fanClass = p.cardCount === 3 || (p.cards && p.cards.length === 3) ? 'opp-fan' : 'opp-fan is-placeholder';

  return `
    <div
      class="seat-node ${isTurn ? 'is-turn' : ''} ${p.status === 'PACKED' ? 'is-packed' : ''} ${isWinner ? 'is-winner' : ''}"
      data-seat-id="${escapeHtml(p.id)}"
      style="left:${coords.x}%;top:${coords.y}%"
    >
      <div class="opp-fan">${cardsHtml ? `<div class="${fanClass}">${cardsHtml}</div>` : ''}</div>
      <div class="seat-card">
        <div class="avatar-wrap">
          ${isTurn && room.turnDeadline ? `
            <svg class="turn-ring-svg" viewBox="0 0 44 44">
              <circle class="turn-ring-bg" cx="22" cy="22" r="19" />
              <circle id="active-turn-ring" class="turn-ring-fg" cx="22" cy="22" r="19" stroke-dasharray="119.4" stroke-dashoffset="0" />
            </svg>
          ` : ''}
          <div class="avatar-circle ${p.isBot ? 'is-bot' : ''}">${escapeHtml(initialsOf(p.name))}</div>
        </div>
        <div class="seat-info">
          <div class="seat-name-line">${escapeHtml(p.name)}</div>
          <div class="seat-chips-line">
            <span>${p.chips}</span>
            ${p.totalLoans > 0 ? `<span class="loan-mini">-${p.totalLoans}</span>` : ''}
          </div>
        </div>
      </div>
      <div class="seat-badges">
        ${isStarter ? `<span class="badge badge-dealer" title="First to act">D</span>` : ''}
        ${isTurn ? `<span class="badge badge-turn">Turn</span>` : ''}
        ${statusBadge}
        ${!isConnected ? `<span class="badge badge-offline">Off</span>` : ''}
      </div>
    </div>
  `;
}

function renderMySeat(room, p) {
  const g = room.game;
  const avail = g.availableActions || {};
  const isTurn = g.phase === PHASES.BETTING && g.players[g.currentTurnIndex]?.id === p.id;
  const isStarter = p.seatIndex === g.starterIndex;
  const isWinner =
    (g.phase === PHASES.HAND_OVER || g.phase === PHASES.GAME_OVER) &&
    g.handResult?.payouts.some((po) => po.playerId === p.id);

  let statusBadge = '';
  if (p.status === 'PACKED') {
    statusBadge = `<span class="badge badge-packed">Packed</span>`;
  } else if (p.isBlind) {
    statusBadge = `<span class="badge badge-blind">Blind</span>`;
  } else {
    statusBadge = `<span class="badge badge-seen">Seen</span>`;
  }

  let handCardsHtml = '';
  if (p.cards && p.cards.length === 3) {
    handCardsHtml = p.cards.map((c) => `<div class="my-card-slot">${renderCard(c)}</div>`).join('');
  } else {
    handCardsHtml = [0, 1, 2].map(() => `<div class="my-card-slot">${renderCard(null, { hidden: true })}</div>`).join('');
  }

  const showSeeBtn = p.status === 'ACTIVE' && p.isBlind && g.phase === PHASES.BETTING;
  const seeTooltip = avail.canLook
    ? 'Peek at your cards and switch to SEEN'
    : 'You can look at your cards on your own turn';

  return `
    <div
      class="my-seat-zone ${isTurn ? 'is-turn' : ''} ${p.status === 'PACKED' ? 'is-packed' : ''} ${isWinner ? 'is-winner' : ''}"
      data-seat-id="${escapeHtml(p.id)}"
    >
      <div class="my-hand-stage" style="${p.cardCount === 0 && !p.cards ? 'opacity:0.45' : ''}">
        <div class="my-hand-cards">${handCardsHtml}</div>
        ${showSeeBtn ? `
          <button
            class="see-cards-overlay-btn"
            data-action="look"
            ${avail.canLook ? '' : 'disabled'}
            title="${escapeHtml(seeTooltip)}"
          >SEE CARDS</button>
        ` : ''}
      </div>

      ${p.evaluation ? `<div class="eval-pill">${escapeHtml(p.evaluation.displayName)}</div>` : ''}

      <div class="my-plate">
        <div class="avatar-wrap">
          ${isTurn && room.turnDeadline ? `
            <svg class="turn-ring-svg" viewBox="0 0 44 44">
              <circle class="turn-ring-bg" cx="22" cy="22" r="19" />
              <circle id="active-turn-ring" class="turn-ring-fg" cx="22" cy="22" r="19" stroke-dasharray="119.4" stroke-dashoffset="0" />
            </svg>
          ` : ''}
          <div class="avatar-circle">${escapeHtml(initialsOf(p.name))}</div>
        </div>
        <div>
          <div class="seat-name-line">${escapeHtml(p.name)} <span style="color:var(--gold);font-size:0.7rem">(You)</span></div>
          <div class="seat-chips-line">
            <span>${p.chips}</span>
            ${p.totalLoans > 0 ? `<span class="loan-mini">Loan ${p.totalLoans}</span>` : ''}
          </div>
        </div>
        ${isStarter ? `<span class="badge badge-dealer" title="First to act">D</span>` : ''}
        ${isTurn ? `<span class="badge badge-turn">Turn</span>` : ''}
        ${statusBadge}
      </div>
    </div>
  `;
}

function getOvalCoords(relIdx, total) {
  const angles = SEAT_ANGLES[total] || SEAT_ANGLES[4];
  const deg = angles[relIdx] ?? 270;
  const rad = (deg * Math.PI) / 180;
  const isMobile = window.innerWidth <= 640;
  const rx = isMobile ? 36 : 44;
  const ry = isMobile ? 42 : 42;
  const cx = 50 + rx * Math.cos(rad);
  const cy = 48 + ry * Math.sin(rad);
  return { x: Number(cx.toFixed(1)), y: Number(cy.toFixed(1)) };
}

function renderTable(room) {
  const g = room.game;
  const n = g.players.length;
  const blindStake = g.currentUnit !== null ? g.currentUnit : g.config.bidAmount;
  const seenStake =
    g.currentUnit !== null
      ? g.currentUnit * 2
      : g.config.bidAmount % 2 === 0
      ? g.config.bidAmount
      : g.config.bidAmount + 1;

  const anchorPlayer = g.players.find((p) => p.id === room.viewerId) || g.players[0];
  const anchorSeat = anchorPlayer.seatIndex;
  const hasViewerSeat = Boolean(room.viewerId && g.players.some((p) => p.id === room.viewerId));

  const opponentsHtml = [];
  let mySeatHtml = '';

  for (const p of g.players) {
    const rel = (p.seatIndex - anchorSeat + n) % n;
    if (rel === 0 && hasViewerSeat) {
      mySeatHtml = renderMySeat(room, p);
    } else {
      const coords = getOvalCoords(rel, n);
      opponentsHtml.push(renderOpponentSeat(room, p, coords));
    }
  }

  return `
    <div class="table-stage">
      <div class="table-rail">
        <div class="table-felt">
          <div class="table-center">
            <div class="pot-visual">
              <div id="deck-anchor" class="deck-stack" title="29-card Sindhi Taash deck"></div>
              <div id="pot-chip-target" class="chip-stack-wrap">
                ${renderChipStackSvg()}
              </div>
            </div>
            <div class="pot-pill">
              <span class="pot-pill-label">Pot</span>
              <span id="pot-value" class="pot-pill-value">${g.pot}</span>
              ${room.turnDeadline ? `<span id="turn-timer-pill" style="font-size:0.74rem;color:var(--muted)">--</span>` : ''}
            </div>
            <div class="stake-chips-row">
              <span class="stake-tag blind"><span class="dot"></span>Blind ${blindStake}</span>
              <span class="stake-tag seen"><span class="dot"></span>Seen ${seenStake}</span>
            </div>
          </div>

          ${opponentsHtml.join('')}
          ${mySeatHtml}
        </div>
      </div>
    </div>
  `;
}

function renderBottomActionBar(room) {
  const g = room.game;
  const viewerId = room.viewerId;
  const me = g.players.find((p) => p.id === viewerId);
  const avail = g.availableActions || {};
  const nameOf = (id) => g.players.find((p) => p.id === id)?.name || id;

  if (room.localGate || !me) {
    return `
      <div class="bottom-action-bar">
        <div class="action-bar-inner">
          <div class="waiting-bar-text">${room.localGate ? `Pass device to <strong>${escapeHtml(room.localGate.name)}</strong>` : 'Spectating table'}</div>
        </div>
      </div>
    `;
  }

  if (g.phase === PHASES.HAND_OVER || g.phase === PHASES.GAME_OVER) {
    return '';
  }

  if (g.phase === PHASES.ANTE) {
    return `
      <div class="bottom-action-bar">
        <div class="action-bar-inner">
          <div class="waiting-bar-text">
            ${me.anteChoice === 'PENDING' ? 'Choose opening stance (Blind / Seen)' : `Entered <strong>${me.anteChoice}</strong> — waiting for table`}
          </div>
        </div>
      </div>
    `;
  }

  const currentActor = g.players[g.currentTurnIndex];
  const isMyTurn = g.phase === PHASES.BETTING && currentActor?.id === viewerId;
  const bc = avail.betConstraints || {
    minBet: me.isBlind
      ? g.currentUnit || g.config.bidAmount
      : (g.currentUnit ? g.currentUnit * 2 : (g.config.bidAmount % 2 === 0 ? g.config.bidAmount : g.config.bidAmount + 1)),
    step: me.isBlind ? 1 : 2,
  };

  const bid = g.config.bidAmount;
  const bump1 = bc.step === 2 ? Math.max(2, Math.ceil(bid / 2) * 2) : bid;
  const currentBetVal = Number(appState.betInput || bc.minBet);

  // Disabled reasons for clear tooltips
  const turnReason = !isMyTurn ? `Wait for ${currentActor?.name || 'current player'}'s turn` : '';
  const seeReason = !me.isBlind
    ? 'Already SEEN'
    : !isMyTurn
    ? 'Look at cards on your turn'
    : '';
  const activeCount = g.players.filter((p) => p.status === 'ACTIVE').length;
  const showReason = !isMyTurn
    ? turnReason
    : me.isBlind
    ? 'Must be SEEN to call Show'
    : activeCount !== 2
    ? 'Show requires exactly 2 active players'
    : g.currentUnit === null
    ? 'At least one bet must be placed first'
    : '';

  const sideShowReason = !isMyTurn
    ? turnReason
    : me.isBlind
    ? 'Blind players cannot ask for Side Show'
    : activeCount < 3
    ? 'Side Show requires 3+ active players (use Show)'
    : g.currentUnit === null
    ? 'At least one bet must be placed first'
    : 'Previous active player must be SEEN';

  const chaalLabel = me.isBlind ? 'Blind' : 'Chaal';

  return `
    <div class="bottom-action-bar">
      <div class="action-bar-inner">
        <button
          class="action-btn pack"
          data-action="pack"
          ${avail.canPack ? '' : 'disabled'}
          ${avail.canPack ? '' : `data-tooltip="${escapeHtml(turnReason || 'Cannot pack now')}"`}
        >Pack</button>

        <button
          class="action-btn see"
          data-action="look"
          ${avail.canLook ? '' : 'disabled'}
          ${avail.canLook ? '' : `data-tooltip="${escapeHtml(seeReason)}"`}
        >See</button>

        <button
          class="action-btn primary"
          data-action="bet-amount"
          data-amount="${bc.minBet}"
          ${avail.canBet ? '' : 'disabled'}
          ${avail.canBet ? '' : `data-tooltip="${escapeHtml(turnReason)}"`}
        >
          ${chaalLabel} <span class="cost-chip">${bc.minBet}</span>
        </button>

        ${avail.canBet ? `
          <div class="raise-group">
            <input id="inp-bet" type="number" min="${bc.minBet}" step="${bc.step}" value="${currentBetVal}" aria-label="Bet amount" />
            <button class="btn btn-sm" data-action="bump-bet" data-bump="${bump1}" title="Increase raise">+${bump1}</button>
            <button class="btn btn-sm btn-gold" data-action="bet-custom">
              ${currentBetVal > bc.minBet ? `Raise ${currentBetVal}` : `Bet ${currentBetVal}`}
            </button>
          </div>
        ` : ''}

        <button
          class="action-btn"
          data-action="request-sideshow"
          ${avail.canRequestSideShow ? '' : 'disabled'}
          ${avail.canRequestSideShow ? '' : `data-tooltip="${escapeHtml(sideShowReason)}"`}
        >
          Side Show ${avail.canRequestSideShow ? `<span class="cost-chip">${avail.sideShowCost}</span>` : ''}
        </button>

        <button
          class="action-btn"
          data-action="request-show"
          ${avail.canRequestShow ? '' : 'disabled'}
          ${avail.canRequestShow ? '' : `data-tooltip="${escapeHtml(showReason)}"`}
        >
          Show ${avail.canRequestShow ? `<span class="cost-chip">${avail.showCost}</span>` : ''}
        </button>

        ${!isMyTurn ? `
          <span class="waiting-bar-text" style="font-size:0.78rem">Turn: <strong>${escapeHtml(currentActor?.name || '')}</strong></span>
        ` : ''}
      </div>
    </div>
  `;
}

function renderGameModals(room) {
  const g = room.game;
  if (!g || room.localGate) return '';

  const viewerId = room.viewerId;
  const me = g.players.find((p) => p.id === viewerId);
  const avail = g.availableActions || {};
  const nameOf = (id) => g.players.find((p) => p.id === id)?.name || id;

  // 1. Opening Stance Modal / Bottom Sheet (ANTE)
  if (g.phase === PHASES.ANTE && me && me.anteChoice === 'PENDING') {
    const bid = g.config.bidAmount;
    return `
      <div class="modal-backdrop is-sheet">
        <div class="modal-card">
          <h3>Hand #${g.handNumber} — Opening Stance</h3>
          <div style="color:var(--muted);font-size:0.86rem">
            ${escapeHtml(me.name)} · Chips: <strong style="color:var(--gold-bright)">${me.chips}</strong>
          </div>
          <div class="stance-grid">
            <button class="stance-card blind" data-action="choose-ante" data-choice="BLIND">
              <div class="stance-title">Play Blind (Pay ${bid * 2})</div>
              <div class="stance-desc">Includes ${bid} blind ticket. Bet at half (1×) stakes until you tap See Cards.</div>
            </button>
            <button class="stance-card seen" data-action="choose-ante" data-choice="SEEN">
              <div class="stance-title">Play Seen (Pay ${bid})</div>
              <div class="stance-desc">Pay ${bid} ante, see your 3 cards right away, and bet at standard (2×) stakes.</div>
            </button>
          </div>
          ${me.chips < bid * 2 ? `
            <div style="margin-top:12px;text-align:right">
              <button class="btn btn-sm btn-gold" data-action="open-loan">Borrow Chips</button>
            </div>
          ` : ''}
        </div>
      </div>
    `;
  }

  // 2. Side Show Pending Modal (Target responds)
  if (g.phase === PHASES.SIDE_SHOW_PENDING && g.sideShow && avail.canRespondSideShow) {
    const ss = g.sideShow;
    return `
      <div class="modal-backdrop is-sheet">
        <div class="modal-card">
          <h3>Side Show Request</h3>
          <p style="color:var(--muted);margin-top:4px">
            <strong>${escapeHtml(nameOf(ss.askerId))}</strong> paid ${ss.cost} to privately compare cards with you.
          </p>
          <div class="sub-row" style="margin-top:14px">
            <button class="btn btn-gold" data-action="respond-sideshow" data-accept="true">Accept &amp; Compare</button>
            <button class="btn btn-danger" data-action="respond-sideshow" data-accept="false">Refuse</button>
          </div>
        </div>
      </div>
    `;
  }

  // 3. Side Show Tie Agreement Modal
  if (g.phase === PHASES.SIDE_SHOW_TIE && g.sideShow && avail.canDecideSideShowTie) {
    const ss = g.sideShow;
    const otherId = viewerId === ss.askerId ? ss.targetId : ss.askerId;
    const myProp = viewerId === ss.askerId ? ss.askerProposal : ss.targetProposal;
    const otherProp = viewerId === ss.askerId ? ss.targetProposal : ss.askerProposal;

    return `
      <div class="modal-backdrop">
        <div class="modal-card">
          <h3>Identical Side Show Hands!</h3>
          <p style="color:var(--muted);font-size:0.86rem">Agree who packs. If the survivor wins the pot, you split it equally.</p>
          ${ss.hands ? `
            <div class="sub-row" style="gap:20px;margin:12px 0">
              <div>
                <div style="font-size:0.78rem;margin-bottom:4px">${escapeHtml(nameOf(ss.askerId))}</div>
                <div style="display:flex;gap:6px">${ss.hands[ss.askerId].cards.map((c) => renderCard(c)).join('')}</div>
              </div>
              <div>
                <div style="font-size:0.78rem;margin-bottom:4px">${escapeHtml(nameOf(ss.targetId))}</div>
                <div style="display:flex;gap:6px">${ss.hands[ss.targetId].cards.map((c) => renderCard(c)).join('')}</div>
              </div>
            </div>
          ` : ''}
          <div style="font-size:0.84rem;margin-bottom:12px;color:var(--muted)">
            Your choice: <strong style="color:var(--cream)">${myProp ? `${nameOf(myProp)} packs` : 'Pending'}</strong> ·
            ${escapeHtml(nameOf(otherId))}: <strong style="color:var(--cream)">${otherProp ? `${nameOf(otherProp)} packs` : 'Waiting'}</strong>
          </div>
          <div class="sub-row">
            <button class="btn btn-gold" data-action="tie-decide" data-pack-id="${escapeHtml(viewerId)}">I Pack (${escapeHtml(nameOf(otherId))} stays)</button>
            <button class="btn btn-royal" data-action="tie-decide" data-pack-id="${escapeHtml(otherId)}">I Stay (${escapeHtml(nameOf(otherId))} packs)</button>
          </div>
        </div>
      </div>
    `;
  }

  // 4. Private Side Show Result popup (if viewer was involved in an accepted non-tie Side Show this hand)
  const myAcceptedSS = g.sideShowHistory?.filter((ss) => ss.accepted && ss.hands && !ss.tied) || [];
  if (g.phase === PHASES.BETTING && viewerId && myAcceptedSS.length > 0 && appState.dismissedSsKey !== `${g.handNumber}-${myAcceptedSS.length}`) {
    const latest = myAcceptedSS[myAcceptedSS.length - 1];
    const askerHand = latest.hands[latest.askerId];
    const targetHand = latest.hands[latest.targetId];
    return `
      <div class="modal-backdrop">
        <div class="modal-card">
          <h3>Private Side Show Result</h3>
          <p style="color:var(--muted);margin-top:0">${escapeHtml(nameOf(latest.packedId))} had the lower hand and packed.</p>
          <div class="sub-row" style="gap:20px;margin:12px 0">
            <div>
              <div style="font-size:0.8rem;margin-bottom:4px">${escapeHtml(nameOf(latest.askerId))} · <strong>${escapeHtml(askerHand.evaluation.displayName)}</strong></div>
              <div style="display:flex;gap:6px">${askerHand.cards.map((c) => renderCard(c)).join('')}</div>
            </div>
            <div>
              <div style="font-size:0.8rem;margin-bottom:4px">${escapeHtml(nameOf(latest.targetId))} · <strong>${escapeHtml(targetHand.evaluation.displayName)}</strong></div>
              <div style="display:flex;gap:6px">${targetHand.cards.map((c) => renderCard(c)).join('')}</div>
            </div>
          </div>
          <div style="text-align:right">
            <button class="btn btn-gold btn-sm" data-action="dismiss-ss" data-ss-key="${g.handNumber}-${myAcceptedSS.length}">Continue</button>
          </div>
        </div>
      </div>
    `;
  }

  // 5. Hand Over / Game Over Modal (delayed slightly so winner glow, chip flight & confetti play on table)
  if ((g.phase === PHASES.HAND_OVER || g.phase === PHASES.GAME_OVER) && appState.showHandResultModal) {
    const res = g.handResult;
    const canAdvance =
      g.phase === PHASES.HAND_OVER &&
      (room.mode === 'LOCAL' || room.mode === 'SINGLE' || room.hostId === appState.playerId);

    return `
      <div class="modal-backdrop">
        <div class="modal-card">
          <h3>${g.phase === PHASES.GAME_OVER ? 'Game Over — Final Standings' : `Hand #${res.handNumber} Winner`}</h3>
          <div class="info-banner">
            ${res.payouts.map((po) => `<strong>${escapeHtml(nameOf(po.playerId))}</strong> +${po.amount}`).join(' · ')}
            <span style="color:var(--muted)"> (${res.endedBy === 'SHOW' ? 'Showdown' : 'Last Standing'})</span>
          </div>

          ${res.endedBy === 'SHOW' ? `
            <div class="sub-row" style="gap:20px;margin-bottom:14px">
              ${res.revealedPlayerIds.map((pid) => {
                const rh = res.revealedHands[pid];
                return `
                  <div>
                    <div style="font-size:0.84rem;margin-bottom:6px">
                      <strong>${escapeHtml(nameOf(pid))}</strong> · <span style="color:var(--gold-bright)">${escapeHtml(rh.evaluation.displayName)}</span>
                    </div>
                    <div style="display:flex;gap:6px">${rh.cards.map((c) => renderCard(c)).join('')}</div>
                  </div>
                `;
              }).join('')}
            </div>
          ` : ''}

          ${g.phase === PHASES.GAME_OVER && g.finalStandings ? `
            <table class="standings-table">
              <thead>
                <tr><th>#</th><th>Player</th><th>Chips</th><th>Loans</th><th>Balance</th></tr>
              </thead>
              <tbody>
                ${g.finalStandings.map((s, idx) => `
                  <tr>
                    <td>${idx + 1}</td>
                    <td><strong>${escapeHtml(s.name)}</strong> ${idx === 0 ? '<span class="badge badge-dealer">Winner</span>' : ''}</td>
                    <td>${s.chips}</td>
                    <td>${s.totalLoans}</td>
                    <td><strong style="color:${s.netBalance >= 0 ? 'var(--success)' : 'var(--danger)'}">${s.netBalance}</strong></td>
                  </tr>
                `).join('')}
              </tbody>
            </table>
            <button class="btn btn-gold" data-action="leave-room">Back to Home</button>
          ` : canAdvance ? `
            <button class="btn btn-gold" data-action="next-hand">Deal Hand #${g.handNumber + 1}</button>
          ` : `<div style="color:var(--muted);font-size:0.88rem">Waiting for host to deal next hand...</div>`}
        </div>
      </div>
    `;
  }

  return '';
}

function renderLocalGate(room) {
  const gate = room.localGate;
  return `
    <div class="privacy-gate">
      <h2>Pass Device to ${escapeHtml(gate.name)}</h2>
      <p>Cards are hidden. Hand the device to <strong>${escapeHtml(gate.name)}</strong>.<br/><small>${escapeHtml(gate.reason)}</small></p>
      <button class="btn btn-gold" style="font-size:1rem;padding:13px 26px" data-action="reveal-local" data-player-id="${escapeHtml(gate.playerId)}">
        I am ${escapeHtml(gate.name)} — Show My Turn
      </button>
    </div>
  `;
}

function renderGlobalModals() {
  let html = '';
  if (appState.showLoanModal && appState.room?.game) {
    const g = appState.room.game;
    const targetId = appState.room.viewerId || appState.room.localGate?.playerId || appState.playerId;
    const p = g.players.find((pl) => pl.id === targetId);
    html += `
      <div class="modal-backdrop">
        <div class="modal-card">
          <h3>Bank Loan</h3>
          <p style="color:var(--muted);font-size:0.86rem">Borrow any amount anytime. All loans are deducted from your final balance.</p>
          ${p ? `<p style="font-size:0.9rem"><strong>${escapeHtml(p.name)}</strong> · Chips: <strong style="color:var(--gold-bright)">${p.chips}</strong> · Loans: <strong>${p.totalLoans}</strong></p>` : ''}
          <div class="sub-row" style="margin-bottom:12px">
            ${[50, 100, 250, 500].map((amt) => `<button class="btn btn-sm" data-action="quick-loan" data-amount="${amt}">+${amt}</button>`).join('')}
          </div>
          <div class="field" style="margin-bottom:14px">
            <label>Amount</label>
            <input id="inp-loan" type="number" min="1" value="${escapeHtml(appState.loanInput)}" />
          </div>
          <div class="sub-row" style="justify-content:flex-end">
            <button class="btn" data-action="close-loan">Cancel</button>
            <button class="btn btn-gold" data-action="submit-loan">Borrow Chips</button>
          </div>
        </div>
      </div>
    `;
  }

  if (appState.showRulesModal) {
    html += `
      <div class="modal-backdrop">
        <div class="modal-card">
          <h3>Sindhi Taash Rules</h3>
          <ul style="padding-left:18px;line-height:1.5;color:var(--cream);font-size:0.88rem">
            <li><strong>29-Card Deck:</strong> Four each of ranks 2–8, plus ONE 9. Suits are decorative only and do not affect rank.</li>
            <li><strong>Hand Ranking:</strong>
              <ol style="padding-left:18px">
                <li><strong>TRICKY</strong> (3 of a kind, max 8-8-8) beats all.</li>
                <li>Otherwise: <strong>Score</strong> = last digit of the sum of 3 cards (0–9).</li>
                <li>Tied score: compare highest card, then 2nd, then 3rd.</li>
                <li>Identical ranks split the pot equally.</li>
              </ol>
            </li>
            <li><strong>Named Hands:</strong> <em>BATTERY</em> = 8-8-3 (score 9), <em>CHUMPY</em> = 8-7-4 (score 9).</li>
            <li><strong>Blind &amp; 2:1 Rule:</strong> Blind pays an extra bid ticket at ante time and bets half of Seen (2:1 holds on raises). Tap <strong>See Cards</strong> on your turn to become permanently Seen.</li>
            <li><strong>Side Show:</strong> With 3+ active players, a Seen player pays a normal seen bet to ask the previous active Seen player.</li>
            <li><strong>Show:</strong> With 2 active players, a Seen player pays a normal seen bet to reveal both hands.</li>
            <li><strong>Loans:</strong> Borrow anytime; highest <code>Chips - Total Loans</code> wins.</li>
          </ul>
          <div style="text-align:right">
            <button class="btn btn-gold" data-action="close-rules">Close</button>
          </div>
        </div>
      </div>
    `;
  }
  return html;
}

function render() {
  const root = document.getElementById('app');
  const r = appState.room;
  const inGame = Boolean(r?.game);
  let mainHtml = '';

  if (!r) {
    mainHtml = renderHome();
  } else if (!r.game) {
    mainHtml = renderLobby(r);
  } else if (r.localGate) {
    mainHtml = renderLocalGate(r);
  } else {
    mainHtml = `
      ${renderTable(r)}
      ${renderBottomActionBar(r)}
      ${renderGameModals(r)}
    `;
  }

  root.innerHTML = `
    <div class="app-shell ${inGame ? 'in-game' : ''}">
      ${renderTopbar()}
      ${appState.error ? `<div class="error-banner">${escapeHtml(appState.error)}</div>` : ''}
      ${mainHtml}
    </div>
    ${renderGlobalModals()}
  `;
}

// Event delegation
document.addEventListener('input', (e) => {
  const t = e.target;
  if (t.id === 'inp-hostName') appState.form.hostName = t.value;
  if (t.id === 'inp-joinName') appState.form.joinName = t.value;
  if (t.id === 'inp-joinCode') appState.form.joinCode = t.value.toUpperCase();
  if (t.id === 'inp-bidAmount') appState.form.bidAmount = Number(t.value);
  if (t.id === 'inp-startingChips') appState.form.startingChips = Number(t.value);
  if (t.id === 'inp-numHands') appState.form.numHands = Number(t.value);
  if (t.id === 'inp-numPlayers') appState.form.numPlayers = Number(t.value);
  if (t.id === 'inp-turnTimeout') appState.form.turnTimeoutSec = Number(t.value);
  if (t.id === 'inp-localTotal') {
    appState.form.localTotalPlayers = Math.min(8, Math.max(2, Number(t.value) || 2));
    render();
    document.getElementById('inp-localTotal')?.focus();
  }
  if (t.id === 'inp-localHumans') {
    appState.form.localHumanCount = Math.min(appState.form.localTotalPlayers, Math.max(2, Number(t.value) || 2));
    render();
    document.getElementById('inp-localHumans')?.focus();
  }
  if (t.dataset.localName !== undefined) {
    appState.form.localNames[Number(t.dataset.localName)] = t.value;
  }
  if (t.id === 'inp-bet') {
    appState.betInput = t.value;
    const betBtn = document.querySelector('[data-action="bet-custom"]');
    if (betBtn) {
      const val = Number(t.value || 0);
      const minBet = appState.room?.game?.availableActions?.betConstraints?.minBet || 0;
      betBtn.textContent = val > minBet ? `Raise ${val}` : `Bet ${val}`;
    }
  }
  if (t.id === 'inp-loan') {
    appState.loanInput = t.value;
  }
});

document.addEventListener('click', async (e) => {
  const btn = e.target.closest('[data-action], [data-tab]');
  if (!btn) return;

  if (btn.dataset.tab) {
    appState.tab = btn.dataset.tab;
    appState.error = null;
    render();
    return;
  }

  const action = btn.dataset.action;
  switch (action) {
    case 'toggle-fx':
      appState.fastFx = !appState.fastFx;
      localStorage.setItem(FX_PREF_KEY, appState.fastFx ? '1' : '0');
      render();
      showToast(appState.fastFx ? 'Fast / reduced animations on' : 'Full table animations on', 1800);
      break;
    case 'create-single':
      await createRoom('SINGLE');
      break;
    case 'create-local':
      await createRoom('LOCAL');
      break;
    case 'create-lan':
      await createRoom('LAN');
      break;
    case 'join-lan':
      await joinLanRoom();
      break;
    case 'start-lan-game': {
      const res = await emitWithAck('start_game', { roomCode: appState.room.roomCode });
      if (!res.ok) {
        appState.error = res.error;
        render();
      }
      break;
    }
    case 'copy-join-url':
      if (appState.room?.joinUrl && navigator.clipboard) {
        await navigator.clipboard.writeText(appState.room.joinUrl);
        showToast('Join link copied!', 1800);
      }
      break;
    case 'leave-room':
      leaveRoom();
      break;
    case 'open-rules':
      appState.showRulesModal = true;
      render();
      break;
    case 'close-rules':
      appState.showRulesModal = false;
      render();
      break;
    case 'open-loan':
      appState.showLoanModal = true;
      render();
      break;
    case 'close-loan':
      appState.showLoanModal = false;
      render();
      break;
    case 'quick-loan': {
      appState.loanInput = btn.dataset.amount;
      const inp = document.getElementById('inp-loan');
      if (inp) inp.value = appState.loanInput;
      break;
    }
    case 'submit-loan': {
      const amt = Number(appState.loanInput);
      const targetPlayerId =
        appState.room.mode === 'LOCAL'
          ? appState.room.viewerId || appState.room.localGate?.playerId
          : undefined;
      await sendAction({ type: 'TAKE_LOAN', amount: amt, playerId: targetPlayerId });
      appState.showLoanModal = false;
      render();
      break;
    }
    case 'dismiss-ss':
      appState.dismissedSsKey = btn.dataset.ssKey;
      render();
      break;
    case 'reveal-local':
      await revealLocalTurn(btn.dataset.playerId);
      break;
    case 'choose-ante':
      await sendAction({ type: 'CHOOSE_ANTE', choice: btn.dataset.choice });
      break;
    case 'look':
      await sendAction({ type: 'LOOK' });
      break;
    case 'pack':
      await sendAction({ type: 'PACK' });
      break;
    case 'bet-amount':
      await sendAction({ type: 'BET', amount: Number(btn.dataset.amount) });
      break;
    case 'bump-bet': {
      const minBet = appState.room?.game?.availableActions?.betConstraints?.minBet || 0;
      const curr = Number(appState.betInput || minBet);
      appState.betInput = String(curr + Number(btn.dataset.bump));
      render();
      break;
    }
    case 'bet-custom':
      await sendAction({ type: 'BET', amount: Number(appState.betInput) });
      break;
    case 'request-sideshow':
      await sendAction({ type: 'SIDE_SHOW_REQUEST' });
      break;
    case 'respond-sideshow':
      await sendAction({ type: 'SIDE_SHOW_RESPONSE', accept: btn.dataset.accept === 'true' });
      break;
    case 'tie-decide':
      await sendAction({ type: 'SIDE_SHOW_TIE_DECISION', packPlayerId: btn.dataset.packId });
      break;
    case 'request-show':
      await sendAction({ type: 'SHOW' });
      break;
    case 'next-hand':
      await sendAction({ type: 'NEXT_HAND' });
      break;
  }
});

let resizeTimer = null;
window.addEventListener('resize', () => {
  if (!appState.room?.game) return;
  clearTimeout(resizeTimer);
  resizeTimer = setTimeout(() => render(), 120);
});

render();
