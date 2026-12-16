import http from 'node:http';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import express from 'express';
import { Server as SocketIOServer } from 'socket.io';
import QRCode from 'qrcode';
import { RoomManager } from './roomManager.js';

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);
const ROOT_DIR = path.resolve(__dirname, '..');

export function getLanAddresses() {
  const nets = os.networkInterfaces();
  const candidates = [];

  for (const [name, addrs] of Object.entries(nets)) {
    if (!addrs) continue;
    for (const addr of addrs) {
      if (addr.family === 'IPv4' && !addr.internal) {
        let priority = 0;
        const lower = name.toLowerCase();
        if (lower.includes('wi-fi') || lower.includes('wifi') || lower.includes('ethernet') || lower.includes('wlan')) {
          priority += 20;
        }
        if (lower.includes('vethernet') || lower.includes('wsl') || lower.includes('docker') || lower.includes('virtual')) {
          priority -= 20;
        }
        if (addr.address.startsWith('192.168.')) priority += 10;
        else if (addr.address.startsWith('10.')) priority += 8;
        else if (/^172\.(1[6-9]|2\d|3[0-1])\./.test(addr.address)) priority += 6;

        candidates.push({ interface: name, address: addr.address, priority });
      }
    }
  }

  candidates.sort((a, b) => b.priority - a.priority);
  return candidates;
}

export function createServerApp({ port = Number(process.env.PORT || 3000) } = {}) {
  const app = express();
  const server = http.createServer(app);
  const io = new SocketIOServer(server);

  const lanList = getLanAddresses();
  const primaryIp = lanList[0]?.address || '127.0.0.1';
  let boundPort = port;

  const getBaseUrl = () => process.env.PUBLIC_URL?.replace(/\/+$/, '') || `http://${primaryIp}:${boundPort}`;
  const getJoinUrl = (roomCode) => `${getBaseUrl()}/?room=${encodeURIComponent(roomCode)}`;

  const roomManager = new RoomManager(io, { getJoinUrl });

  app.use(express.json());
  app.use('/shared', express.static(path.join(ROOT_DIR, 'shared')));
  app.use(express.static(path.join(ROOT_DIR, 'public')));

  app.get('/health', (_req, res) => {
    res.status(200).json({ ok: true });
  });

  app.get('/api/server-info', async (req, res) => {
    try {
      const baseUrl = getBaseUrl();
      const roomCode = req.query.room ? String(req.query.room).toUpperCase() : null;
      const targetUrl = roomCode ? getJoinUrl(roomCode) : baseUrl;
      const qrDataUrl = await QRCode.toDataURL(targetUrl, {
        width: 240,
        margin: 2,
        color: { dark: '#1a1108', light: '#fff9ef' },
      });
      res.json({
        primaryIp,
        port: boundPort,
        baseUrl,
        targetUrl,
        lanAddresses: lanList,
        qrDataUrl,
      });
    } catch (err) {
      res.status(500).json({ error: err.message });
    }
  });

  io.on('connection', (socket) => {
    socket.on('create_room', (payload, ack) => {
      try {
        const { room, playerId, token } = roomManager.createRoom(payload || {});
        roomManager.attachSocket(room, playerId, socket);
        ack?.({
          ok: true,
          roomCode: room.code,
          playerId,
          token,
          state: roomManager.buildClientPayload(room, room.mode === 'LOCAL' ? null : playerId),
        });
      } catch (err) {
        ack?.({ ok: false, error: err.message });
      }
    });

    socket.on('join_room', (payload, ack) => {
      try {
        const { room, playerId, token, rejoined } = roomManager.joinLanRoom(payload || {});
        roomManager.attachSocket(room, playerId, socket);
        ack?.({
          ok: true,
          roomCode: room.code,
          playerId,
          token,
          rejoined,
          state: roomManager.buildClientPayload(room, playerId),
        });
      } catch (err) {
        ack?.({ ok: false, error: err.message });
      }
    });

    socket.on('rejoin_room', (payload, ack) => {
      try {
        const code = String(payload?.roomCode || '').trim().toUpperCase();
        const room = roomManager.rooms.get(code);
        if (!room) throw new Error('Room not found');
        if (room.mode === 'LOCAL' && payload?.token && payload.token === room.localControllerToken) {
          roomManager.attachSocket(room, room.hostId, socket);
          ack?.({
            ok: true,
            roomCode: room.code,
            playerId: room.hostId,
            token: payload.token,
            state: roomManager.buildClientPayload(room, null),
          });
          return;
        }
        const playerId = room.playerByToken.get(payload?.token);
        if (!playerId) throw new Error('Invalid session token');
        roomManager.attachSocket(room, playerId, socket);
        ack?.({
          ok: true,
          roomCode: room.code,
          playerId,
          token: payload.token,
          state: roomManager.buildClientPayload(room, playerId),
        });
      } catch (err) {
        ack?.({ ok: false, error: err.message });
      }
    });

    socket.on('update_lobby_config', (payload, ack) => {
      try {
        const room = roomManager.rooms.get(String(payload?.roomCode || '').toUpperCase());
        if (!room) throw new Error('Room not found');
        roomManager.updateLobbyConfig(room, socket.data.playerId, payload?.config || {});
        ack?.({ ok: true });
      } catch (err) {
        ack?.({ ok: false, error: err.message });
      }
    });

    socket.on('start_game', (payload, ack) => {
      try {
        const room = roomManager.rooms.get(String(payload?.roomCode || '').toUpperCase());
        if (!room) throw new Error('Room not found');
        roomManager.startGameFromLobby(room, socket.data.playerId);
        ack?.({ ok: true });
      } catch (err) {
        ack?.({ ok: false, error: err.message });
      }
    });

    socket.on('game_action', (payload, ack) => {
      try {
        const room = roomManager.rooms.get(String(payload?.roomCode || '').toUpperCase());
        if (!room) throw new Error('Room not found');
        roomManager.handleAction(room, socket.data.playerId, payload?.action || {});
        ack?.({ ok: true });
      } catch (err) {
        ack?.({ ok: false, error: err.message, code: err.code, required: err.required });
      }
    });

    socket.on('local_reveal_turn', (payload, ack) => {
      try {
        const room = roomManager.rooms.get(String(payload?.roomCode || '').toUpperCase());
        if (!room) throw new Error('Room not found');
        roomManager.revealLocalTurn(room, payload?.playerId);
        ack?.({ ok: true });
      } catch (err) {
        ack?.({ ok: false, error: err.message });
      }
    });

    socket.on('disconnect', () => {
      roomManager.detachSocket(socket);
    });
  });

  async function start() {
    await new Promise((resolve) => {
      server.listen(port, '0.0.0.0', () => {
        boundPort = server.address().port;
        resolve();
      });
    });

    const baseUrl = getBaseUrl();
    const asciiQr = await QRCode.toString(baseUrl, { type: 'terminal', small: true });
    return { port: boundPort, primaryIp, baseUrl, lanList, asciiQr };
  }

  async function stop() {
    for (const room of roomManager.rooms.values()) {
      roomManager.clearTimers(room);
      for (const timer of room.disconnectTimers.values()) {
        clearTimeout(timer);
      }
      room.disconnectTimers.clear();
    }
    await new Promise((resolve) => io.close(() => resolve()));
  }

  return { app, server, io, roomManager, start, stop };
}

const isDirectRun =
  process.argv[1] && path.resolve(process.argv[1]) === path.resolve(__filename);

if (isDirectRun) {
  const instance = createServerApp();
  const info = await instance.start();
  console.log('\n========================================');
  console.log('       SINDHI TAASH SERVER READY        ');
  console.log('========================================');
  console.log(`Local browser : http://localhost:${info.port}`);
  console.log(`LAN URL       : ${info.baseUrl}`);
  if (info.lanList.length > 1) {
    console.log('Other IPs     :', info.lanList.slice(1).map((a) => `http://${a.address}:${info.port} (${a.interface})`).join(', '));
  }
  console.log('\nScan QR code from phones on the same Wi-Fi/LAN:\n');
  console.log(info.asciiQr);
}
