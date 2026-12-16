import crypto from 'node:crypto';
import {
  PHASES,
  createGame,
  takeLoan,
  chooseAnte,
  lookAtCards,
  pack,
  placeBet,
  requestSideShow,
  respondSideShow,
  resolveSideShowTie,
  forceSideShowTieDecision,
  requestShow,
  startNextHand,
  sanitizeStateForPlayer,
} from '../shared/rulesEngine.js';
import { decideBotAction } from './aiBot.js';

const BOT_NAMES = [
  'Asha (Bot)',
  'Raju (Bot)',
  'Meera (Bot)',
  'Vikram (Bot)',
  'Kiran (Bot)',
  'Sona (Bot)',
  'Dev (Bot)',
];

function makeRoomCode() {
  const chars = 'ABCDEFGHJKLMNPQRSTUVWXYZ23456789';
  let code = '';
  for (let i = 0; i < 5; i++) {
    code += chars[Math.floor(Math.random() * chars.length)];
  }
  return code;
}

function makeToken() {
  return crypto.randomBytes(16).toString('hex');
}

export class RoomManager {
  constructor(io, { getJoinUrl }) {
    this.io = io;
    this.getJoinUrl = getJoinUrl;
    this.rooms = new Map();
  }

  createRoom({ mode, hostName, config, localPlayerNames }) {
    let code = makeRoomCode();
    while (this.rooms.has(code)) {
      code = makeRoomCode();
    }

    const numPlayers = Number(config?.numPlayers || 4);
    const parsedConfig = {
      bidAmount: Number(config?.bidAmount || 10),
      startingChips: Number(config?.startingChips ?? 500),
      numHands: Number(config?.numHands || 5),
      numPlayers,
    };

    const room = {
      code,
      mode, // 'SINGLE' | 'LOCAL' | 'LAN'
      config: parsedConfig,
      turnTimeoutSec: mode === 'LAN' ? Number(config?.turnTimeoutSec ?? 45) : 0,
      disconnectTimeoutSec: mode === 'LAN' ? Number(config?.disconnectTimeoutSec ?? 30) : 0,
      sideShowTimeoutSec: mode === 'LAN' ? 30 : 0,
      hostId: null,
      lobbySeats: [],
      game: null,
      socketsByPlayer: new Map(), // playerId -> Set<socketId>
      playerByToken: new Map(), // token -> playerId
      connectedPlayers: new Set(),
      disconnectTimers: new Map(), // playerId -> timeout
      autoPackDisconnected: new Set(),
      turnTimer: null,
      turnDeadline: null,
      botTimer: null,
      localRevealedPlayerId: null,
      chatLog: [],
    };

    if (mode === 'SINGLE') {
      const p0 = {
        id: 'p0',
        name: (hostName || 'You').trim() || 'You',
        isBot: false,
        token: makeToken(),
      };
      room.hostId = p0.id;
      room.playerByToken.set(p0.token, p0.id);
      room.lobbySeats.push(p0);
      for (let i = 1; i < numPlayers; i++) {
        room.lobbySeats.push({
          id: `bot-${i}`,
          name: BOT_NAMES[(i - 1) % BOT_NAMES.length],
          isBot: true,
          token: null,
        });
      }
      this.rooms.set(code, room);
      this.startGameInRoom(room);
      return { room, playerId: p0.id, token: p0.token };
    }

    if (mode === 'LOCAL') {
      const names = Array.isArray(localPlayerNames) && localPlayerNames.length >= 2
        ? localPlayerNames.slice(0, numPlayers)
        : Array.from({ length: numPlayers }, (_, i) => `Player ${i + 1}`);

      const controllerToken = makeToken();
      room.hostId = 'local-0';
      room.localControllerToken = controllerToken;

      for (let i = 0; i < numPlayers; i++) {
        if (i < names.length) {
          const pid = `local-${i}`;
          room.lobbySeats.push({
            id: pid,
            name: (names[i] || `Player ${i + 1}`).trim(),
            isBot: false,
            token: controllerToken,
          });
        } else {
          room.lobbySeats.push({
            id: `bot-${i}`,
            name: BOT_NAMES[(i - names.length) % BOT_NAMES.length],
            isBot: true,
            token: null,
          });
        }
      }
      this.rooms.set(code, room);
      this.startGameInRoom(room);
      return { room, playerId: 'local-0', token: controllerToken };
    }

    // LAN mode: start in lobby waiting for humans (or host can fill empty seats with bots)
    const hostId = 'p0';
    const hostToken = makeToken();
    room.hostId = hostId;
    room.playerByToken.set(hostToken, hostId);
    room.lobbySeats.push({
      id: hostId,
      name: (hostName || 'Host').trim() || 'Host',
      isBot: false,
      token: hostToken,
    });
    this.rooms.set(code, room);
    return { room, playerId: hostId, token: hostToken };
  }

  joinLanRoom({ roomCode, playerName, token }) {
    const code = String(roomCode || '').trim().toUpperCase();
    const room = this.rooms.get(code);
    if (!room) {
      throw new Error(`Room ${code} not found`);
    }
    if (room.mode !== 'LAN') {
      throw new Error('Can only join LAN rooms');
    }

    // Reconnect via token
    if (token && room.playerByToken.has(token)) {
      const existingId = room.playerByToken.get(token);
      this.markConnected(room, existingId);
      return { room, playerId: existingId, token, rejoined: true };
    }

    if (room.game) {
      throw new Error('Game has already started in this room');
    }

    if (room.lobbySeats.length >= room.config.numPlayers) {
      throw new Error('Room is full');
    }

    const idx = room.lobbySeats.length;
    const playerId = `p${idx}`;
    const newToken = makeToken();
    const cleanName = (playerName || `Player ${idx + 1}`).trim().slice(0, 20) || `Player ${idx + 1}`;
    room.playerByToken.set(newToken, playerId);
    room.lobbySeats.push({
      id: playerId,
      name: cleanName,
      isBot: false,
      token: newToken,
    });
    return { room, playerId, token: newToken, rejoined: false };
  }

  attachSocket(room, playerId, socket) {
    socket.join(`room:${room.code}`);
    socket.data.roomCode = room.code;
    socket.data.playerId = playerId;

    if (room.mode === 'LOCAL') {
      // Single device controls all local seats
      room.localSocketId = socket.id;
      for (const seat of room.lobbySeats) {
        if (!seat.isBot) {
          room.connectedPlayers.add(seat.id);
        }
      }
    } else {
      if (!room.socketsByPlayer.has(playerId)) {
        room.socketsByPlayer.set(playerId, new Set());
      }
      room.socketsByPlayer.get(playerId).add(socket.id);
      this.markConnected(room, playerId);
    }

    this.broadcastRoomState(room);
  }

  detachSocket(socket) {
    const { roomCode, playerId } = socket.data || {};
    if (!roomCode) return;
    const room = this.rooms.get(roomCode);
    if (!room) return;

    if (room.mode === 'LOCAL') {
      if (room.localSocketId === socket.id) {
        room.localSocketId = null;
      }
      return;
    }

    const set = room.socketsByPlayer.get(playerId);
    if (set) {
      set.delete(socket.id);
      if (set.size === 0) {
        this.markDisconnected(room, playerId);
      }
    }
  }

  markConnected(room, playerId) {
    room.connectedPlayers.add(playerId);
    room.autoPackDisconnected.delete(playerId);
    const timer = room.disconnectTimers.get(playerId);
    if (timer) {
      clearTimeout(timer);
      room.disconnectTimers.delete(playerId);
    }
  }

  markDisconnected(room, playerId) {
    room.connectedPlayers.delete(playerId);
    this.broadcastRoomState(room);

    if (room.mode !== 'LAN' || !room.game || room.game.phase === PHASES.GAME_OVER) {
      return;
    }

    const existingTimer = room.disconnectTimers.get(playerId);
    if (existingTimer) clearTimeout(existingTimer);

    const delayMs = (room.disconnectTimeoutSec || 30) * 1000;
    const timer = setTimeout(() => {
      room.disconnectTimers.delete(playerId);
      if (room.connectedPlayers.has(playerId)) return;
      room.autoPackDisconnected.add(playerId);
      this.handleDisconnectedTimeout(room, playerId);
    }, delayMs);
    room.disconnectTimers.set(playerId, timer);
  }

  handleDisconnectedTimeout(room, playerId) {
    if (!room.game || room.game.phase === PHASES.GAME_OVER) return;
    const g = room.game;
    const player = g.players.find((p) => p.id === playerId);
    if (!player) return;

    try {
      if (g.phase === PHASES.ANTE && player.anteChoice === 'PENDING') {
        if (player.chips < g.config.bidAmount) {
          room.game = takeLoan(room.game, playerId, g.config.bidAmount - player.chips);
        }
        room.game = chooseAnte(room.game, playerId, 'SEEN');
        this.afterStateChange(room);
        return;
      }
      if (g.phase === PHASES.BETTING && g.players[g.currentTurnIndex].id === playerId && player.status === 'ACTIVE') {
        room.game = pack(room.game, playerId);
        this.afterStateChange(room);
        return;
      }
      if (g.phase === PHASES.SIDE_SHOW_PENDING && g.sideShow?.targetId === playerId) {
        room.game = respondSideShow(room.game, playerId, false);
        this.afterStateChange(room);
        return;
      }
      if (g.phase === PHASES.SIDE_SHOW_TIE && (g.sideShow?.askerId === playerId || g.sideShow?.targetId === playerId)) {
        room.game = forceSideShowTieDecision(room.game, playerId);
        this.afterStateChange(room);
      }
    } catch {
      // Ignore invalid state transitions on stale disconnect timer
    }
  }

  updateLobbyConfig(room, playerId, newConfig) {
    if (room.hostId !== playerId) throw new Error('Only the host can update settings');
    if (room.game) throw new Error('Game already started');

    const numPlayers = Number(newConfig.numPlayers ?? room.config.numPlayers);
    if (numPlayers < room.lobbySeats.length) {
      throw new Error(`Cannot set numPlayers below current joined players (${room.lobbySeats.length})`);
    }
    room.config = {
      bidAmount: Number(newConfig.bidAmount ?? room.config.bidAmount),
      startingChips: Number(newConfig.startingChips ?? room.config.startingChips),
      numHands: Number(newConfig.numHands ?? room.config.numHands),
      numPlayers,
    };
    if (newConfig.turnTimeoutSec !== undefined) {
      room.turnTimeoutSec = Number(newConfig.turnTimeoutSec);
    }
    this.broadcastRoomState(room);
  }

  startGameFromLobby(room, playerId) {
    if (room.hostId !== playerId) throw new Error('Only the host can start the game');
    if (room.game) throw new Error('Game already started');

    // Fill remaining seats with bots
    let botIdx = 1;
    while (room.lobbySeats.length < room.config.numPlayers) {
      room.lobbySeats.push({
        id: `bot-${room.lobbySeats.length}`,
        name: BOT_NAMES[(botIdx - 1) % BOT_NAMES.length],
        isBot: true,
        token: null,
      });
      botIdx += 1;
    }

    this.startGameInRoom(room);
    this.broadcastRoomState(room);
  }

  startGameInRoom(room) {
    room.game = createGame(room.config, room.lobbySeats);
    room.localRevealedPlayerId = null;
    this.afterStateChange(room, { skipBroadcast: true });
  }

  getLocalRequiredPlayer(room) {
    if (room.mode !== 'LOCAL' || !room.game) return null;
    const g = room.game;
    if (g.phase === PHASES.ANTE) {
      // Go in clockwise order starting at starterIndex for pending human players
      const n = g.players.length;
      for (let off = 0; off < n; off++) {
        const p = g.players[(g.starterIndex + off) % n];
        if (!p.isBot && p.anteChoice === 'PENDING') {
          return { playerId: p.id, name: p.name, reason: 'Choose Blind or Seen & pay Ante' };
        }
      }
      return null;
    }
    if (g.phase === PHASES.BETTING) {
      const p = g.players[g.currentTurnIndex];
      if (!p.isBot) {
        return { playerId: p.id, name: p.name, reason: 'Your betting turn' };
      }
      return null;
    }
    if (g.phase === PHASES.SIDE_SHOW_PENDING && g.sideShow) {
      const target = g.players.find((p) => p.id === g.sideShow.targetId);
      if (target && !target.isBot) {
        const asker = g.players.find((p) => p.id === g.sideShow.askerId);
        return {
          playerId: target.id,
          name: target.name,
          reason: `${asker?.name || 'Opponent'} asked you for a Side Show`,
        };
      }
      return null;
    }
    if (g.phase === PHASES.SIDE_SHOW_TIE && g.sideShow) {
      const asker = g.players.find((p) => p.id === g.sideShow.askerId);
      const target = g.players.find((p) => p.id === g.sideShow.targetId);
      if (asker && !asker.isBot && !g.sideShow.askerProposal) {
        return {
          playerId: asker.id,
          name: asker.name,
          reason: 'Identical Side Show hands — view cards and propose who stays',
        };
      }
      if (target && !target.isBot && !g.sideShow.targetProposal) {
        return {
          playerId: target.id,
          name: target.name,
          reason: 'Identical Side Show hands — review proposal and agree who stays',
        };
      }
      if (asker && !asker.isBot && g.sideShow.askerProposal !== g.sideShow.targetProposal) {
        return {
          playerId: asker.id,
          name: asker.name,
          reason: 'Agree with opponent on who stays in the hand',
        };
      }
      return null;
    }
    return null;
  }

  handleAction(room, actingPlayerId, action) {
    if (!room.game) {
      throw new Error('Game has not started yet');
    }

    // In LOCAL mode, verify the action matches the revealed local player (or host for nextHand),
    // except when an AI bot acts on its own seat.
    let playerId = actingPlayerId;
    const isBotActor = Boolean(room.game.players.find((p) => p.id === actingPlayerId)?.isBot);
    if (room.mode === 'LOCAL' && !isBotActor) {
      if (action.type === 'NEXT_HAND') {
        playerId = room.hostId;
      } else {
        const req = this.getLocalRequiredPlayer(room);
        if (action.playerId) {
          playerId = action.playerId;
        } else if (req) {
          playerId = req.playerId;
        }
        if (action.type !== 'TAKE_LOAN' && room.localRevealedPlayerId !== playerId) {
          throw new Error('Please tap "Show My Turn" on the pass-device screen first');
        }
      }
    }

    let nextState = room.game;
    switch (action.type) {
      case 'TAKE_LOAN':
        nextState = takeLoan(nextState, playerId, action.amount);
        break;
      case 'CHOOSE_ANTE':
        nextState = chooseAnte(nextState, playerId, action.choice);
        break;
      case 'LOOK':
        nextState = lookAtCards(nextState, playerId);
        break;
      case 'PACK':
        nextState = pack(nextState, playerId);
        break;
      case 'BET':
        nextState = placeBet(nextState, playerId, action.amount);
        break;
      case 'SIDE_SHOW_REQUEST':
        nextState = requestSideShow(nextState, playerId);
        break;
      case 'SIDE_SHOW_RESPONSE':
        nextState = respondSideShow(nextState, playerId, Boolean(action.accept));
        break;
      case 'SIDE_SHOW_TIE_DECISION':
        nextState = resolveSideShowTie(nextState, playerId, action.packPlayerId);
        break;
      case 'SHOW':
        nextState = requestShow(nextState, playerId);
        break;
      case 'NEXT_HAND':
        nextState = startNextHand(nextState);
        break;
      default:
        throw new Error(`Unknown action type: ${action.type}`);
    }

    room.game = nextState;

    // In LOCAL mode, if the turn/actor changed (anything other than LOOK, TAKE_LOAN, or a bot acting in ANTE),
    // hide cards immediately so the device can be passed safely!
    if (room.mode === 'LOCAL' && !isBotActor) {
      if (action.type === 'LOOK' || action.type === 'TAKE_LOAN') {
        // Same player continues their turn
      } else {
        const nextReq = this.getLocalRequiredPlayer(room);
        if (!nextReq || nextReq.playerId !== playerId) {
          room.localRevealedPlayerId = null;
        }
      }
    }

    this.afterStateChange(room);
  }

  revealLocalTurn(room, playerId) {
    if (room.mode !== 'LOCAL') throw new Error('Not a local room');
    const req = this.getLocalRequiredPlayer(room);
    if (!req || req.playerId !== playerId) {
      throw new Error('It is not this player’s turn to reveal');
    }
    room.localRevealedPlayerId = playerId;
    this.broadcastRoomState(room);
  }

  afterStateChange(room, { skipBroadcast = false } = {}) {
    this.clearTimers(room);

    if (!room.game) {
      if (!skipBroadcast) this.broadcastRoomState(room);
      return;
    }

    const g = room.game;
    // Check if an auto-packed disconnected player is now up
    if (g.phase === PHASES.BETTING) {
      const current = g.players[g.currentTurnIndex];
      if (!current.isBot && room.autoPackDisconnected.has(current.id)) {
        try {
          room.game = pack(room.game, current.id);
          return this.afterStateChange(room, { skipBroadcast });
        } catch {
          // fallback
        }
      }
    }

    // Schedule bot action or human turn timer
    const pendingBotId = this.findPendingBotId(room);
    if (pendingBotId) {
      room.botTimer = setTimeout(() => {
        room.botTimer = null;
        this.runBotStep(room, pendingBotId);
      }, 750);
    } else {
      this.scheduleHumanTimeout(room);
    }

    if (!skipBroadcast) {
      this.broadcastRoomState(room);
    }
  }

  findPendingBotId(room) {
    const g = room.game;
    if (!g || g.phase === PHASES.GAME_OVER || g.phase === PHASES.HAND_OVER) return null;

    if (g.phase === PHASES.ANTE) {
      const bot = g.players.find((p) => p.isBot && p.anteChoice === 'PENDING');
      return bot ? bot.id : null;
    }
    if (g.phase === PHASES.BETTING) {
      const curr = g.players[g.currentTurnIndex];
      return curr.isBot ? curr.id : null;
    }
    if (g.phase === PHASES.SIDE_SHOW_PENDING && g.sideShow) {
      const target = g.players.find((p) => p.id === g.sideShow.targetId);
      return target?.isBot ? target.id : null;
    }
    if (g.phase === PHASES.SIDE_SHOW_TIE && g.sideShow) {
      const asker = g.players.find((p) => p.id === g.sideShow.askerId);
      const target = g.players.find((p) => p.id === g.sideShow.targetId);
      if (asker?.isBot && (!g.sideShow.askerProposal || (g.sideShow.targetProposal && g.sideShow.askerProposal !== g.sideShow.targetProposal))) {
        return asker.id;
      }
      if (target?.isBot && (!g.sideShow.targetProposal || (g.sideShow.askerProposal && g.sideShow.askerProposal !== g.sideShow.targetProposal))) {
        return target.id;
      }
    }
    return null;
  }

  runBotStep(room, botId) {
    if (!room.game) return;
    try {
      const botView = sanitizeStateForPlayer(room.game, botId);
      const decision = decideBotAction(botView, botId);
      if (!decision) return;
      this.handleAction(room, botId, decision);
    } catch (err) {
      console.error(`Bot ${botId} step error:`, err.message);
    }
  }

  scheduleHumanTimeout(room) {
    if (room.mode !== 'LAN' || !room.game || !room.turnTimeoutSec) return;
    const g = room.game;
    if (g.phase === PHASES.HAND_OVER || g.phase === PHASES.GAME_OVER) return;

    let timeoutSec = room.turnTimeoutSec;
    if (g.phase === PHASES.SIDE_SHOW_PENDING || g.phase === PHASES.SIDE_SHOW_TIE) {
      timeoutSec = room.sideShowTimeoutSec || room.turnTimeoutSec;
    }

    room.turnDeadline = Date.now() + timeoutSec * 1000;
    room.turnTimer = setTimeout(() => {
      room.turnTimer = null;
      room.turnDeadline = null;
      this.handleTurnTimeout(room);
    }, timeoutSec * 1000);
  }

  handleTurnTimeout(room) {
    const g = room.game;
    if (!g) return;
    try {
      if (g.phase === PHASES.ANTE) {
        const pendingHumans = g.players.filter((p) => !p.isBot && p.anteChoice === 'PENDING');
        for (const p of pendingHumans) {
          if (room.game.players[p.seatIndex].chips < g.config.bidAmount) {
            room.game = takeLoan(
              room.game,
              p.id,
              g.config.bidAmount - room.game.players[p.seatIndex].chips
            );
          }
          room.game = chooseAnte(room.game, p.id, 'SEEN');
        }
        this.afterStateChange(room);
        return;
      }
      if (g.phase === PHASES.BETTING) {
        const curr = g.players[g.currentTurnIndex];
        if (!curr.isBot && curr.status === 'ACTIVE') {
          room.game = pack(room.game, curr.id);
          this.afterStateChange(room);
        }
        return;
      }
      if (g.phase === PHASES.SIDE_SHOW_PENDING && g.sideShow) {
        room.game = respondSideShow(room.game, g.sideShow.targetId, false);
        this.afterStateChange(room);
        return;
      }
      if (g.phase === PHASES.SIDE_SHOW_TIE && g.sideShow) {
        room.game = forceSideShowTieDecision(room.game, g.sideShow.askerId);
        this.afterStateChange(room);
      }
    } catch (err) {
      console.error('Turn timeout error:', err.message);
    }
  }

  clearTimers(room) {
    if (room.turnTimer) {
      clearTimeout(room.turnTimer);
      room.turnTimer = null;
    }
    if (room.botTimer) {
      clearTimeout(room.botTimer);
      room.botTimer = null;
    }
    room.turnDeadline = null;
  }

  buildClientPayload(room, viewerId) {
    const base = {
      roomCode: room.code,
      mode: room.mode,
      config: room.config,
      hostId: room.hostId,
      turnTimeoutSec: room.turnTimeoutSec,
      turnDeadline: room.turnDeadline,
      joinUrl: this.getJoinUrl(room.code),
      lobbySeats: room.lobbySeats.map((s) => ({
        id: s.id,
        name: s.name,
        isBot: s.isBot,
        connected: s.isBot || room.connectedPlayers.has(s.id),
      })),
      connectedIds: Array.from(room.connectedPlayers),
      viewerId,
      localGate: null,
      game: null,
    };

    if (!room.game) {
      return base;
    }

    if (room.mode === 'LOCAL') {
      const req = this.getLocalRequiredPlayer(room);
      if (req && room.localRevealedPlayerId !== req.playerId) {
        base.viewerId = null;
        base.localGate = req;
        base.game = sanitizeStateForPlayer(room.game, null);
      } else {
        const activeViewer = req ? req.playerId : null;
        base.viewerId = activeViewer;
        base.game = sanitizeStateForPlayer(room.game, activeViewer);
      }
      return base;
    }

    base.game = sanitizeStateForPlayer(room.game, viewerId);
    return base;
  }

  broadcastRoomState(room) {
    if (room.mode === 'LOCAL') {
      if (room.localSocketId) {
        const sock = this.io.sockets.sockets.get(room.localSocketId);
        if (sock) {
          sock.emit('room_state', this.buildClientPayload(room, null));
        }
      }
      return;
    }

    for (const [playerId, socketSet] of room.socketsByPlayer.entries()) {
      const payload = this.buildClientPayload(room, playerId);
      for (const sid of socketSet) {
        const sock = this.io.sockets.sockets.get(sid);
        if (sock) {
          sock.emit('room_state', payload);
        }
      }
    }
  }
}
