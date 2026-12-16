import test from 'node:test';
import assert from 'node:assert/strict';
import {
  PHASES,
  createDeck,
  evaluateHand,
  compareHands,
  drawForFirstPlayer,
  createGame,
  takeLoan,
  chooseAnte,
  lookAtCards,
  pack,
  placeBet,
  requestSideShow,
  respondSideShow,
  resolveSideShowTie,
  requestShow,
  startNextHand,
  sanitizeStateForPlayer,
} from '../shared/rulesEngine.js';

function makeDeterministicRng(sequence) {
  let i = 0;
  return () => {
    const val = sequence[i % sequence.length];
    i += 1;
    return val;
  };
}

test('Deck has exactly 29 cards: four of 2..8 and one 9', () => {
  const deck = createDeck();
  assert.equal(deck.length, 29);

  const counts = new Map();
  for (const c of deck) {
    counts.set(c.rank, (counts.get(c.rank) || 0) + 1);
  }
  for (let r = 2; r <= 8; r++) {
    assert.equal(counts.get(r), 4, `Expected four ${r}s`);
  }
  assert.equal(counts.get(9), 1, 'Expected one 9');
});

test('Hand ranking and named hands match specification exactly', () => {
  const battery = evaluateHand([8, 8, 3]);
  assert.equal(battery.score, 9);
  assert.equal(battery.label, 'BATTERY');

  const chumpy = evaluateHand([8, 7, 4]);
  assert.equal(chumpy.score, 9);
  assert.equal(chumpy.label, 'CHUMPY');

  const nineEightTwo = evaluateHand([9, 8, 2]);
  assert.equal(nineEightTwo.score, 9);

  const tricky8 = evaluateHand([8, 8, 8]);
  assert.equal(tricky8.isTricky, true);
  assert.equal(tricky8.label, 'TRICKY');

  assert.throws(() => evaluateHand([9, 9, 9]), /impossible/);

  // Prompt test cases: 9-5-5 > 8-8-3 > 8-7-4 > 8-6-5 (all score 9)
  assert.equal(compareHands([9, 5, 5], [8, 8, 3]), 1);
  assert.equal(compareHands([8, 8, 3], [8, 7, 4]), 1);
  assert.equal(compareHands([8, 7, 4], [8, 6, 5]), 1);
  assert.equal(compareHands([8, 6, 5], [9, 5, 5]), -1);

  // 8-8-3 (score 9) beats 9-4-5 (score 8)
  assert.equal(compareHands([8, 8, 3], [9, 4, 5]), 1);
  assert.equal(evaluateHand([9, 4, 5]).score, 8);

  // Any TRICKY beats any score-9 hand
  assert.equal(compareHands([2, 2, 2], [9, 8, 2]), 1);
  assert.equal(compareHands([8, 8, 8], [7, 7, 7]), 1);

  // Identical ranks tie (return 0)
  assert.equal(compareHands([3, 7, 5], [7, 5, 3]), 0);
});

test('Draw for first player handles ties by redrawing and starts clockwise next to highest', () => {
  const players = [
    { id: 'p0', seatIndex: 0 },
    { id: 'p1', seatIndex: 1 },
    { id: 'p2', seatIndex: 2 },
  ];
  // With deterministic rng, verify starterIndex === (markedSeat + 1) % 3
  const res = drawForFirstPlayer(players, makeDeterministicRng([0.1, 0.7, 0.3, 0.9, 0.2]));
  assert.ok(res.rounds.length >= 1);
  const lastRound = res.rounds[res.rounds.length - 1];
  assert.equal(lastRound.tied, false);
  const marked = lastRound.draws.find((d) => d.playerId === res.markedPlayerId);
  assert.equal(res.starterIndex, (marked.seatIndex + 1) % players.length);
});

test('Ante, blind ticket, 2:1 betting/raising, and look-on-turn rules', () => {
  const config = { bidAmount: 10, startingChips: 200, numHands: 3, numPlayers: 3 };
  const specs = [
    { id: 'p0', name: 'A', isBot: false },
    { id: 'p1', name: 'B', isBot: false },
    { id: 'p2', name: 'C', isBot: false },
  ];

  let state = createGame(config, specs, () => 0.42);
  // Make starter deterministic for test convenience by checking currentTurnIndex
  const starter = state.players[state.starterIndex];
  const second = state.players[(state.starterIndex + 1) % 3];
  const third = state.players[(state.starterIndex + 2) % 3];

  // Starter chooses BLIND (pays 10 ante + 10 blind ticket = 20)
  // Second chooses SEEN (pays 10 ante)
  // Third chooses BLIND (pays 20)
  state = chooseAnte(state, starter.id, 'BLIND');
  state = chooseAnte(state, second.id, 'SEEN');
  state = chooseAnte(state, third.id, 'BLIND');

  assert.equal(state.phase, PHASES.BETTING);
  assert.equal(state.pot, 50);
  assert.equal(state.players[starter.seatIndex].chips, 180);
  assert.equal(state.players[second.seatIndex].chips, 190);

  // Hidden info check: blind starter cannot see own cards; seen second can see own cards
  const starterView = sanitizeStateForPlayer(state, starter.id);
  assert.equal(starterView.players[starter.seatIndex].cards, null);
  const secondView = sanitizeStateForPlayer(state, second.id);
  assert.equal(secondView.players[second.seatIndex].cards.length, 3);
  assert.equal(secondView.players[starter.seatIndex].cards, null);

  // Starter (BLIND) bets 10 -> currentUnit = 10
  assert.throws(() => placeBet(state, starter.id, 9), /below minimum/);
  state = placeBet(state, starter.id, 10);
  assert.equal(state.currentUnit, 10);

  // Second (SEEN) must pay at least 20 (2:1 rule). Raises to 30 -> currentUnit = 15
  assert.throws(() => placeBet(state, second.id, 10), /below minimum/);
  assert.throws(() => placeBet(state, second.id, 21), /even/);
  state = placeBet(state, second.id, 30);
  assert.equal(state.currentUnit, 15);

  // Third (BLIND) must pay at least 15. Bets 15.
  assert.throws(() => placeBet(state, third.id, 14), /below minimum/);
  state = placeBet(state, third.id, 15);
  assert.equal(state.currentUnit, 15);

  // Starter (BLIND) looks on their own turn -> becomes SEEN permanently, keeps blind ticket
  state = lookAtCards(state, starter.id);
  assert.equal(state.players[starter.seatIndex].isBlind, false);
  assert.equal(state.players[starter.seatIndex].paidBlindTicket, true);
  // Now starter must pay seen bet (30)
  assert.throws(() => placeBet(state, starter.id, 15), /below minimum/);
  state = placeBet(state, starter.id, 30);
  assert.equal(state.players[starter.seatIndex].chips, 140);
});

test('Side Show rules: refuse keeps cost in pot, accept packs lower hand, blind forbidden', () => {
  const config = { bidAmount: 10, startingChips: 500, numHands: 2, numPlayers: 3 };
  const specs = [
    { id: 'p0', name: 'A', isBot: false },
    { id: 'p1', name: 'B', isBot: false },
    { id: 'p2', name: 'C', isBot: false },
  ];
  let state = createGame(config, specs, () => 0.25);
  const s0 = state.players[state.starterIndex];
  const s1 = state.players[(state.starterIndex + 1) % 3];
  const s2 = state.players[(state.starterIndex + 2) % 3];

  state = chooseAnte(state, s0.id, 'SEEN');
  state = chooseAnte(state, s1.id, 'SEEN');
  state = chooseAnte(state, s2.id, 'BLIND');

  // Inject known hands for deterministic testing
  state.players[s0.seatIndex].cards = [
    { id: 100, rank: 8 },
    { id: 101, rank: 8 },
    { id: 102, rank: 3 },
  ]; // BATTERY (score 9)
  state.players[s1.seatIndex].cards = [
    { id: 103, rank: 8 },
    { id: 104, rank: 7 },
    { id: 105, rank: 4 },
  ]; // CHUMPY (score 9, loses to BATTERY)
  state.players[s2.seatIndex].cards = [
    { id: 106, rank: 2 },
    { id: 107, rank: 3 },
    { id: 108, rank: 4 },
  ];

  // s0 bets 20 (seen -> unit 10)
  state = placeBet(state, s0.id, 20);
  // s1 asks s0 for Side Show, pays 20
  const potBeforeSS = state.pot;
  state = requestSideShow(state, s1.id);
  assert.equal(state.phase, PHASES.SIDE_SHOW_PENDING);
  assert.equal(state.pot, potBeforeSS + 20);

  // s0 refuses -> no cards shown, cost stays in pot, turn goes to s2
  state = respondSideShow(state, s0.id, false);
  assert.equal(state.phase, PHASES.BETTING);
  assert.equal(state.pot, potBeforeSS + 20);
  assert.equal(state.players[state.currentTurnIndex].id, s2.id);

  // s2 (BLIND) cannot ask for Side Show
  assert.throws(() => requestSideShow(state, s2.id), /Blind players cannot ask/);
  // s2 bets 10 (blind)
  state = placeBet(state, s2.id, 10);

  // s0 (SEEN) cannot ask s2 (BLIND) for Side Show
  assert.throws(() => requestSideShow(state, s0.id), /blind player/);
  // s0 bets 20
  state = placeBet(state, s0.id, 20);

  // s1 asks s0 again and s0 accepts -> s1 (CHUMPY) loses to s0 (BATTERY) and packs automatically
  state = requestSideShow(state, s1.id);
  state = respondSideShow(state, s0.id, true);
  assert.equal(state.players[s1.seatIndex].status, 'PACKED');
  assert.equal(state.players[s0.seatIndex].status, 'ACTIVE');

  // Only s0 and s2 see each other's Side Show hands? No, s0 and s1! s2 does NOT see them.
  const viewS2 = sanitizeStateForPlayer(state, s2.id);
  assert.equal(viewS2.sideShowHistory[1].hands, null);
  const viewS1 = sanitizeStateForPlayer(state, s1.id);
  assert.ok(viewS1.sideShowHistory[1].hands[s0.id]);
});

test('Side Show identical hands agreement splits pot equally if survivor wins', () => {
  const config = { bidAmount: 10, startingChips: 500, numHands: 1, numPlayers: 3 };
  const specs = [
    { id: 'p0', name: 'A', isBot: false },
    { id: 'p1', name: 'B', isBot: false },
    { id: 'p2', name: 'C', isBot: false },
  ];
  let state = createGame(config, specs, () => 0.1);
  const s0 = state.players[state.starterIndex];
  const s1 = state.players[(state.starterIndex + 1) % 3];
  const s2 = state.players[(state.starterIndex + 2) % 3];

  state = chooseAnte(state, s0.id, 'SEEN');
  state = chooseAnte(state, s1.id, 'SEEN');
  state = chooseAnte(state, s2.id, 'SEEN');

  // Give s0 and s1 identical 8-6-5, give s2 weaker 5-4-2
  state.players[s0.seatIndex].cards = [
    { id: 1, rank: 8 },
    { id: 2, rank: 6 },
    { id: 3, rank: 5 },
  ];
  state.players[s1.seatIndex].cards = [
    { id: 4, rank: 8 },
    { id: 5, rank: 6 },
    { id: 6, rank: 5 },
  ];
  state.players[s2.seatIndex].cards = [
    { id: 7, rank: 5 },
    { id: 8, rank: 4 },
    { id: 9, rank: 2 },
  ];

  state = placeBet(state, s0.id, 20);
  state = requestSideShow(state, s1.id);
  state = respondSideShow(state, s0.id, true);
  assert.equal(state.phase, PHASES.SIDE_SHOW_TIE);

  // Both agree s1 packs and s0 stays
  state = resolveSideShowTie(state, s0.id, s1.id);
  assert.equal(state.phase, PHASES.SIDE_SHOW_TIE); // waiting for s1 agreement
  state = resolveSideShowTie(state, s1.id, s1.id);
  assert.equal(state.phase, PHASES.BETTING);
  assert.equal(state.players[s1.seatIndex].status, 'PACKED');

  // Now s2 packs -> s0 is last standing and wins pot, split equally between s0 and s1!
  const s0Before = state.players[s0.seatIndex].chips;
  const s1Before = state.players[s1.seatIndex].chips;
  const potBeforeWin = state.pot; // 30 ante + 20 + 20 = 70
  state = pack(state, s2.id);

  assert.equal(state.phase, PHASES.GAME_OVER);
  assert.equal(state.players[s0.seatIndex].chips, s0Before + potBeforeWin / 2);
  assert.equal(state.players[s1.seatIndex].chips, s1Before + potBeforeWin / 2);
});

test('SHOW only allowed with 2 active players, SEEN only; loans tracked in final balance', () => {
  const config = { bidAmount: 10, startingChips: 50, numHands: 2, numPlayers: 2 };
  const specs = [
    { id: 'p0', name: 'A', isBot: false },
    { id: 'p1', name: 'B', isBot: false },
  ];
  let state = createGame(config, specs, () => 0.3);
  const s0 = state.players[state.starterIndex];
  const s1 = state.players[(state.starterIndex + 1) % 2];

  state = chooseAnte(state, s0.id, 'SEEN');
  state = chooseAnte(state, s1.id, 'SEEN');
  state.players[s0.seatIndex].cards = [
    { id: 1, rank: 9 },
    { id: 2, rank: 5 },
    { id: 3, rank: 5 },
  ];
  state.players[s1.seatIndex].cards = [
    { id: 4, rank: 8 },
    { id: 5, rank: 8 },
    { id: 6, rank: 3 },
  ];

  // s0 bets 40 (only has 40 left after 10 ante -> now 0 chips)
  state = placeBet(state, s0.id, 40);
  // s1 is short (has 40, needs 40 for show? actually has 40, let's take a loan of 100!)
  state = takeLoan(state, s1.id, 100);
  assert.equal(state.players[s1.seatIndex].totalLoans, 100);
  assert.equal(state.players[s1.seatIndex].chips, 140);

  // s1 asks for SHOW (pays 40), s0 has 9-5-5 > s1's 8-8-3 -> s0 wins pot (20+40+40 = 100)
  state = requestShow(state, s1.id);
  assert.equal(state.phase, PHASES.HAND_OVER);
  assert.equal(state.handResult.primaryWinnerId, s0.id);
  assert.equal(state.players[s0.seatIndex].chips, 100);

  // Hand 2: starter must be next clockwise to winner (s0) => s1
  state = startNextHand(state);
  assert.equal(state.handNumber, 2);
  assert.equal(state.starterIndex, s1.seatIndex);

  state = chooseAnte(state, s1.id, 'SEEN');
  state = chooseAnte(state, s0.id, 'SEEN');
  // s1 bets 10, s0 packs -> s1 wins 30
  state = placeBet(state, s1.id, 10);
  state = pack(state, s0.id);
  assert.equal(state.phase, PHASES.GAME_OVER);

  // Final balance = chips - totalLoans
  const s0Standing = state.finalStandings.find((s) => s.playerId === s0.id);
  const s1Standing = state.finalStandings.find((s) => s.playerId === s1.id);
  assert.equal(s0Standing.netBalance, s0Standing.chips - 0);
  assert.equal(s1Standing.netBalance, s1Standing.chips - 100);
});
