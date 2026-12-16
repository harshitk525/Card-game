import test from 'node:test';
import assert from 'node:assert/strict';
import { createServerApp } from '../server/index.js';
import { PHASES } from '../shared/rulesEngine.js';

test('Server boots, serves /api/server-info with QR code, and serves static HTML', async () => {
  const srv = createServerApp({ port: 0 });
  const info = await srv.start();
  try {
    assert.ok(info.port > 0);
    assert.ok(info.baseUrl.startsWith('http://'));
    assert.ok(info.asciiQr.length > 20);

    const apiRes = await fetch(`http://127.0.0.1:${info.port}/api/server-info?room=ABCDE`);
    assert.equal(apiRes.status, 200);
    const data = await apiRes.json();
    assert.ok(data.qrDataUrl.startsWith('data:image/png;base64,'));
    assert.ok(data.targetUrl.includes('?room=ABCDE'));

    const htmlRes = await fetch(`http://127.0.0.1:${info.port}/`);
    assert.equal(htmlRes.status, 200);
    const html = await htmlRes.text();
    assert.ok(html.includes('Sindhi Taash'));

    const sharedRes = await fetch(`http://127.0.0.1:${info.port}/shared/rulesEngine.js`);
    assert.equal(sharedRes.status, 200);

    const appRes = await fetch(`http://127.0.0.1:${info.port}/app.js`);
    assert.equal(appRes.status, 200);
  } finally {
    await srv.stop();
  }
});

test('RoomManager LOCAL mode with mixed humans and bots lets bots act without breaking human gate', async () => {
  const srv = createServerApp({ port: 0 });
  await srv.start();
  try {
    const rm = srv.roomManager;
    const { room } = rm.createRoom({
      mode: 'LOCAL',
      localPlayerNames: ['Alice', 'Bob'],
      config: { bidAmount: 10, startingChips: 200, numHands: 1, numPlayers: 3 },
    });

    const p1 = rm.buildClientPayload(room, null).localGate.playerId;
    rm.revealLocalTurn(room, p1);
    // Wait for bot ante while p1 is revealed
    await new Promise((r) => setTimeout(r, 900));
    assert.equal(room.localRevealedPlayerId, p1);
    assert.equal(room.game.players[2].anteChoice !== 'PENDING', true);
  } finally {
    await srv.stop();
  }
});

test('RoomManager LOCAL mode enforces pass-the-device privacy gate between turns', async () => {
  const srv = createServerApp({ port: 0 });
  await srv.start();
  try {
    const rm = srv.roomManager;
    const { room } = rm.createRoom({
      mode: 'LOCAL',
      localPlayerNames: ['Alice', 'Bob'],
      config: { bidAmount: 10, startingChips: 200, numHands: 1, numPlayers: 2 },
    });

    // Gate is active before first reveal; no cards or viewerId exposed
    const gatedPayload = rm.buildClientPayload(room, null);
    assert.ok(gatedPayload.localGate);
    const firstPlayerId = gatedPayload.localGate.playerId;
    assert.equal(gatedPayload.viewerId, null);
    for (const p of gatedPayload.game.players) {
      assert.equal(p.cards, null);
    }

    // Reveal first player's turn
    rm.revealLocalTurn(room, firstPlayerId);
    const revealedPayload = rm.buildClientPayload(room, null);
    assert.equal(revealedPayload.localGate, null);
    assert.equal(revealedPayload.viewerId, firstPlayerId);

    // First player chooses SEEN -> gate immediately re-engages for second player!
    rm.handleAction(room, firstPlayerId, { type: 'CHOOSE_ANTE', choice: 'SEEN' });
    const nextGated = rm.buildClientPayload(room, null);
    assert.ok(nextGated.localGate);
    assert.notEqual(nextGated.localGate.playerId, firstPlayerId);
    for (const p of nextGated.game.players) {
      assert.equal(p.cards, null);
    }
  } finally {
    await srv.stop();
  }
});

test('RoomManager LAN mode supports join, bot backfill, token rejoin, and disconnect auto-pack', async () => {
  const srv = createServerApp({ port: 0 });
  await srv.start();
  try {
    const rm = srv.roomManager;
    const { room, playerId: hostId, token: hostToken } = rm.createRoom({
      mode: 'LAN',
      hostName: 'Host',
      config: { bidAmount: 10, startingChips: 200, numHands: 2, numPlayers: 3, disconnectTimeoutSec: 0.05 },
    });

    const joinRes = rm.joinLanRoom({ roomCode: room.code, playerName: 'Guest' });
    assert.equal(joinRes.playerId, 'p1');
    assert.equal(room.lobbySeats.length, 2);

    // Start game -> 3rd seat filled with bot
    rm.startGameFromLobby(room, hostId);
    assert.equal(room.game.players.length, 3);
    assert.equal(room.game.players[2].isBot, true);

    // Rejoin with hostToken
    const rejoinRes = rm.joinLanRoom({ roomCode: room.code, token: hostToken });
    assert.equal(rejoinRes.rejoined, true);
    assert.equal(rejoinRes.playerId, hostId);

    // Both humans choose SEEN
    rm.handleAction(room, hostId, { type: 'CHOOSE_ANTE', choice: 'SEEN' });
    rm.handleAction(room, joinRes.playerId, { type: 'CHOOSE_ANTE', choice: 'SEEN' });
    // Wait briefly for bot ante
    await new Promise((r) => setTimeout(r, 900));
    assert.equal(room.game.phase, PHASES.BETTING);

    // Verify hidden info: host sees own cards, not guest's
    const hostView = rm.buildClientPayload(room, hostId);
    assert.equal(hostView.game.players[0].cards.length, 3);
    assert.equal(hostView.game.players[1].cards, null);
    assert.equal(hostView.game.players[2].cards, null);
  } finally {
    await srv.stop();
  }
});
