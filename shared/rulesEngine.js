/**
 * Sindhi Taash - Standalone Pure Rules Engine
 * No UI, no network, no side effects.
 */

export const RANKS = [2, 3, 4, 5, 6, 7, 8, 9];

export const PHASES = {
  ANTE: 'ANTE',
  BETTING: 'BETTING',
  SIDE_SHOW_PENDING: 'SIDE_SHOW_PENDING',
  SIDE_SHOW_TIE: 'SIDE_SHOW_TIE',
  HAND_OVER: 'HAND_OVER',
  GAME_OVER: 'GAME_OVER',
};

/**
 * Create the 29-card Sindhi Taash deck:
 * Four each of ranks 2..8 (28 cards) + one single 9 (1 card).
 * Suits are irrelevant.
 */
export function createDeck() {
  const deck = [];
  let id = 0;
  for (let rank = 2; rank <= 8; rank++) {
    for (let copy = 0; copy < 4; copy++) {
      deck.push({ id: id++, rank });
    }
  }
  deck.push({ id: id++, rank: 9 });
  return deck;
}

/**
 * Fisher-Yates shuffle returning a new array.
 */
export function shuffleDeck(deck, rng = Math.random) {
  const arr = deck.slice();
  for (let i = arr.length - 1; i > 0; i--) {
    const j = Math.floor(rng() * (i + 1));
    [arr[i], arr[j]] = [arr[j], arr[i]];
  }
  return arr;
}

function getRank(card) {
  return typeof card === 'number' ? card : card.rank;
}

/**
 * Evaluate a 3-card hand.
 * Accepts either numbers ([9, 5, 5]) or card objects ([{ id, rank }, ...]).
 */
export function evaluateHand(cards) {
  if (!Array.isArray(cards) || cards.length !== 3) {
    throw new Error('A hand must contain exactly 3 cards');
  }
  const sorted = cards.map(getRank).sort((a, b) => b - a);
  for (const r of sorted) {
    if (!Number.isInteger(r) || r < 2 || r > 9) {
      throw new Error(`Invalid card rank: ${r}`);
    }
  }

  const isTricky = sorted[0] === sorted[1] && sorted[1] === sorted[2];
  if (isTricky && sorted[0] === 9) {
    throw new Error('9-9-9 is impossible in a 29-card Sindhi Taash deck');
  }

  const sum = sorted[0] + sorted[1] + sorted[2];
  const score = sum % 10;

  let label = null;
  if (isTricky) {
    label = 'TRICKY';
  } else if (sorted[0] === 8 && sorted[1] === 8 && sorted[2] === 3) {
    label = 'BATTERY';
  } else if (sorted[0] === 8 && sorted[1] === 7 && sorted[2] === 4) {
    label = 'CHUMPY';
  }

  return {
    isTricky,
    score,
    sorted,
    label,
    displayName: isTricky ? `TRICKY (${sorted[0]}s)` : label ? `${label} (Score ${score})` : `Score ${score}`,
  };
}

/**
 * Compare two 3-card hands.
 * Returns 1 if handA > handB, -1 if handA < handB, 0 if identical ranks.
 */
export function compareHands(cardsA, cardsB) {
  const a = evaluateHand(cardsA);
  const b = evaluateHand(cardsB);

  if (a.isTricky !== b.isTricky) {
    return a.isTricky ? 1 : -1;
  }
  if (a.isTricky && b.isTricky) {
    if (a.sorted[0] !== b.sorted[0]) {
      return a.sorted[0] > b.sorted[0] ? 1 : -1;
    }
    return 0;
  }

  if (a.score !== b.score) {
    return a.score > b.score ? 1 : -1;
  }

  for (let i = 0; i < 3; i++) {
    if (a.sorted[i] !== b.sorted[i]) {
      return a.sorted[i] > b.sorted[i] ? 1 : -1;
    }
  }
  return 0;
}

/**
 * Draw one card per player to determine who starts Hand 1.
 * Highest card marks a player; the player NEXT (clockwise) to them starts.
 * On a tie for highest, everyone redraws.
 */
export function drawForFirstPlayer(players, rng = Math.random) {
  const rounds = [];
  let maxGuard = 100;
  while (maxGuard-- > 0) {
    const deck = shuffleDeck(createDeck(), rng);
    const draws = players.map((p, idx) => ({
      playerId: p.id,
      seatIndex: p.seatIndex,
      card: deck[idx],
    }));
    const maxRank = Math.max(...draws.map((d) => d.card.rank));
    const highest = draws.filter((d) => d.card.rank === maxRank);
    rounds.push({
      round: rounds.length + 1,
      draws,
      highestRank: maxRank,
      tied: highest.length > 1,
      markedPlayerIds: highest.map((d) => d.playerId),
    });
    if (highest.length === 1) {
      const markedSeat = highest[0].seatIndex;
      const starterIndex = (markedSeat + 1) % players.length;
      return {
        rounds,
        markedPlayerId: highest[0].playerId,
        starterIndex,
        starterPlayerId: players[starterIndex].id,
      };
    }
  }
  throw new Error('Failed to resolve first-player draw');
}

export function validateConfig(config) {
  const bidAmount = Number(config?.bidAmount);
  const startingChips = Number(config?.startingChips);
  const numHands = Number(config?.numHands);
  const numPlayers = Number(config?.numPlayers);

  if (!Number.isInteger(bidAmount) || bidAmount < 1) {
    throw new Error('bidAmount must be a positive integer');
  }
  if (!Number.isInteger(startingChips) || startingChips < 0) {
    throw new Error('startingChips must be a non-negative integer');
  }
  if (!Number.isInteger(numHands) || numHands < 1) {
    throw new Error('numHands must be a positive integer');
  }
  if (!Number.isInteger(numPlayers) || numPlayers < 2 || numPlayers > 8) {
    throw new Error('numPlayers must be an integer between 2 and 8');
  }
  return { bidAmount, startingChips, numHands, numPlayers };
}

/**
 * Create initial game state and enter Hand 1 ANTE phase.
 * playerSpecs: Array of { id, name, isBot }
 */
export function createGame(rawConfig, playerSpecs, rng = Math.random) {
  const config = validateConfig(rawConfig);
  if (!Array.isArray(playerSpecs) || playerSpecs.length !== config.numPlayers) {
    throw new Error(`Expected ${config.numPlayers} players`);
  }

  const players = playerSpecs.map((spec, idx) => ({
    id: spec.id,
    name: spec.name,
    seatIndex: idx,
    isBot: Boolean(spec.isBot),
    chips: config.startingChips,
    totalLoans: 0,
    loanHistory: [],
    // Per-hand fields
    anteChoice: 'PENDING', // 'PENDING' | 'BLIND' | 'SEEN'
    status: 'ACTIVE', // 'ACTIVE' | 'PACKED'
    isBlind: true,
    paidBlindTicket: false,
    cards: [],
    handContribution: 0,
    tiePartners: [],
  }));

  const firstDraw = drawForFirstPlayer(players, rng);

  return {
    config,
    handNumber: 1,
    phase: PHASES.ANTE,
    players,
    pot: 0,
    starterIndex: firstDraw.starterIndex,
    currentTurnIndex: firstDraw.starterIndex,
    currentUnit: null, // Current blind chaal bet; seen chaal is 2 * currentUnit
    turnsTaken: 0,
    firstDraw,
    sideShow: null,
    sideShowHistory: [],
    lastAction: {
      type: 'HAND_STARTED',
      handNumber: 1,
      starterPlayerId: players[firstDraw.starterIndex].id,
    },
    handResult: null,
    handHistory: [],
    finalStandings: null,
  };
}

function cloneState(state) {
  return structuredClone(state);
}

function getPlayer(state, playerId) {
  const player = state.players.find((p) => p.id === playerId);
  if (!player) {
    throw new Error(`Player not found: ${playerId}`);
  }
  return player;
}

export function getActivePlayers(state) {
  return state.players.filter((p) => p.status === 'ACTIVE');
}

function getNextActiveSeatIndex(state, fromSeatIndex) {
  const n = state.players.length;
  for (let offset = 1; offset <= n; offset++) {
    const idx = (fromSeatIndex + offset) % n;
    if (state.players[idx].status === 'ACTIVE') {
      return idx;
    }
  }
  return -1;
}

export function getPreviousActivePlayer(state, fromSeatIndex) {
  const n = state.players.length;
  for (let offset = 1; offset < n; offset++) {
    const idx = (fromSeatIndex - offset + n) % n;
    if (state.players[idx].status === 'ACTIVE') {
      return state.players[idx];
    }
  }
  return null;
}

/**
 * Minimum valid bet for the current player during BETTING.
 * Returns { minBet, step, isFirstBet }
 * Note: To preserve an exact integer 2:1 ratio on raises and chaals,
 * seen bets are always even integers (2 * blindUnit).
 */
export function getBetConstraints(state, player) {
  const bid = state.config.bidAmount;
  if (state.currentUnit === null) {
    if (player.isBlind) {
      return { minBet: bid, step: 1, isFirstBet: true };
    }
    const minSeen = bid % 2 === 0 ? bid : bid + 1;
    return { minBet: minSeen, step: 2, isFirstBet: true };
  }
  if (player.isBlind) {
    return { minBet: state.currentUnit, step: 1, isFirstBet: false };
  }
  return { minBet: state.currentUnit * 2, step: 2, isFirstBet: false };
}

/**
 * Determine legal actions for a player in the current state.
 */
export function getAvailableActions(state, playerId) {
  const player = state.players.find((p) => p.id === playerId);
  if (!player || state.phase === PHASES.GAME_OVER) {
    return { canTakeLoan: false };
  }

  const actions = {
    canTakeLoan: true,
    canChooseAnte: false,
    canLook: false,
    canBet: false,
    canPack: false,
    canRequestSideShow: false,
    canRequestShow: false,
    canRespondSideShow: false,
    canDecideSideShowTie: false,
    betConstraints: null,
    sideShowTargetId: null,
    sideShowCost: null,
    showCost: null,
  };

  if (state.phase === PHASES.ANTE) {
    actions.canChooseAnte = player.anteChoice === 'PENDING';
    return actions;
  }

  if (state.phase === PHASES.SIDE_SHOW_PENDING && state.sideShow) {
    actions.canRespondSideShow = state.sideShow.targetId === playerId;
    return actions;
  }

  if (state.phase === PHASES.SIDE_SHOW_TIE && state.sideShow) {
    actions.canDecideSideShowTie =
      state.sideShow.askerId === playerId || state.sideShow.targetId === playerId;
    return actions;
  }

  if (state.phase === PHASES.BETTING) {
    const currentPlayer = state.players[state.currentTurnIndex];
    if (currentPlayer.id !== playerId || player.status !== 'ACTIVE') {
      return actions;
    }

    actions.canPack = true;
    actions.canLook = player.isBlind;
    actions.canBet = true;
    actions.betConstraints = getBetConstraints(state, player);

    const active = getActivePlayers(state);
    if (!player.isBlind && state.currentUnit !== null) {
      const normalSeenCost = state.currentUnit * 2;
      if (active.length >= 3) {
        const prev = getPreviousActivePlayer(state, player.seatIndex);
        if (prev && !prev.isBlind) {
          actions.canRequestSideShow = true;
          actions.sideShowTargetId = prev.id;
          actions.sideShowCost = normalSeenCost;
        }
      } else if (active.length === 2) {
        actions.canRequestShow = true;
        actions.showCost = normalSeenCost;
      }
    }
  }

  return actions;
}

/**
 * Take a loan from the bank at any time during an active game.
 */
export function takeLoan(state, playerId, rawAmount) {
  if (state.phase === PHASES.GAME_OVER) {
    throw new Error('Cannot take a loan after the game is over');
  }
  const amount = Number(rawAmount);
  if (!Number.isInteger(amount) || amount <= 0) {
    throw new Error('Loan amount must be a positive integer');
  }

  const next = cloneState(state);
  const player = getPlayer(next, playerId);
  player.chips += amount;
  player.totalLoans += amount;
  player.loanHistory.push({
    handNumber: next.handNumber,
    amount,
    phase: next.phase,
  });
  next.lastAction = {
    type: 'TAKE_LOAN',
    playerId,
    amount,
  };
  return next;
}

/**
 * Choose BLIND or SEEN during the ANTE phase before cards are visible.
 * Every player pays bidAmount as ante.
 * BLIND pays an extra bidAmount blind ticket at ante time.
 * Once all players choose, cards are shuffled and dealt.
 */
export function chooseAnte(state, playerId, choice, rng = Math.random) {
  if (state.phase !== PHASES.ANTE) {
    throw new Error(`Cannot choose ante in phase ${state.phase}`);
  }
  if (choice !== 'BLIND' && choice !== 'SEEN') {
    throw new Error('Ante choice must be BLIND or SEEN');
  }

  const next = cloneState(state);
  const player = getPlayer(next, playerId);
  if (player.anteChoice !== 'PENDING') {
    throw new Error('Player has already chosen ante for this hand');
  }

  const bid = next.config.bidAmount;
  const required = choice === 'BLIND' ? bid * 2 : bid;
  if (player.chips < required) {
    const err = new Error(`Insufficient chips for ${choice} ante (need ${required}, have ${player.chips})`);
    err.code = 'INSUFFICIENT_CHIPS';
    err.required = required;
    throw err;
  }

  player.chips -= required;
  next.pot += required;
  player.handContribution += required;
  player.anteChoice = choice;
  player.isBlind = choice === 'BLIND';
  player.paidBlindTicket = choice === 'BLIND';
  next.lastAction = {
    type: 'CHOOSE_ANTE',
    playerId,
    choice,
    amount: required,
  };

  if (next.players.every((p) => p.anteChoice !== 'PENDING')) {
    const deck = shuffleDeck(createDeck(), rng);
    let offset = 0;
    for (const p of next.players) {
      p.cards = deck.slice(offset, offset + 3);
      offset += 3;
    }
    next.phase = PHASES.BETTING;
    next.currentTurnIndex = next.starterIndex;
    next.currentUnit = null;
    next.turnsTaken = 0;
  }

  return next;
}

function assertCurrentTurn(state, playerId) {
  if (state.phase !== PHASES.BETTING) {
    throw new Error(`Action not allowed in phase ${state.phase}`);
  }
  const current = state.players[state.currentTurnIndex];
  if (current.id !== playerId) {
    throw new Error(`Not ${playerId}'s turn (current: ${current.id})`);
  }
  if (current.status !== 'ACTIVE') {
    throw new Error('Packed player cannot act');
  }
  return current;
}

/**
 * Blind player looks at their cards on their own turn and becomes SEEN permanently.
 * Keeps the blind ticket already paid.
 */
export function lookAtCards(state, playerId) {
  const next = cloneState(state);
  const player = assertCurrentTurn(next, playerId);
  if (!player.isBlind) {
    throw new Error('Player is already SEEN');
  }
  player.isBlind = false;
  next.lastAction = {
    type: 'LOOK',
    playerId,
  };
  return next;
}

/**
 * Expand a list of direct winner IDs to include any Side Show tiePartners,
 * then split the pot equally (remainder chips go clockwise from starterIndex).
 */
function distributePot(state, directWinnerIds) {
  const seatCount = state.players.length;
  const clockwiseOrder = (playerId) => {
    const seat = getPlayer(state, playerId).seatIndex;
    return (seat - state.starterIndex + seatCount) % seatCount;
  };

  const shareCount = directWinnerIds.length;
  const baseShare = Math.floor(state.pot / shareCount);
  let shareRem = state.pot % shareCount;

  const sortedDirect = directWinnerIds.slice().sort((a, b) => clockwiseOrder(a) - clockwiseOrder(b));
  const payoutsMap = new Map();

  for (const winnerId of sortedDirect) {
    let groupPot = baseShare;
    if (shareRem > 0) {
      groupPot += 1;
      shareRem -= 1;
    }
    const winner = getPlayer(state, winnerId);
    const groupIds = Array.from(new Set([winnerId, ...winner.tiePartners])).sort(
      (a, b) => clockwiseOrder(a) - clockwiseOrder(b)
    );

    const perMember = Math.floor(groupPot / groupIds.length);
    let memberRem = groupPot % groupIds.length;
    for (const memberId of groupIds) {
      let amt = perMember;
      if (memberRem > 0) {
        amt += 1;
        memberRem -= 1;
      }
      payoutsMap.set(memberId, (payoutsMap.get(memberId) || 0) + amt);
    }
  }

  const payouts = [];
  for (const [playerId, amount] of payoutsMap.entries()) {
    const p = getPlayer(state, playerId);
    p.chips += amount;
    payouts.push({ playerId, amount });
  }
  payouts.sort((a, b) => clockwiseOrder(a.playerId) - clockwiseOrder(b.playerId));

  return {
    directWinnerIds: sortedDirect,
    primaryWinnerId: sortedDirect[0],
    payouts,
  };
}

function finalizeHand(state, { endedBy, directWinnerIds, revealedPlayerIds }) {
  const { primaryWinnerId, payouts } = distributePot(state, directWinnerIds);
  const totalPot = state.pot;

  const revealedHands = {};
  for (const pid of revealedPlayerIds) {
    const p = getPlayer(state, pid);
    revealedHands[pid] = {
      cards: p.cards,
      evaluation: evaluateHand(p.cards),
    };
  }

  state.handResult = {
    handNumber: state.handNumber,
    endedBy, // 'LAST_STANDING' | 'SHOW'
    pot: totalPot,
    directWinnerIds,
    primaryWinnerId,
    payouts,
    revealedPlayerIds,
    revealedHands,
  };
  state.handHistory.push(state.handResult);
  state.pot = 0;
  state.sideShow = null;

  if (state.handNumber >= state.config.numHands) {
    state.phase = PHASES.GAME_OVER;
    state.finalStandings = computeFinalStandings(state);
  } else {
    state.phase = PHASES.HAND_OVER;
  }
}

export function computeFinalStandings(state) {
  return state.players
    .map((p) => ({
      playerId: p.id,
      name: p.name,
      isBot: p.isBot,
      seatIndex: p.seatIndex,
      chips: p.chips,
      totalLoans: p.totalLoans,
      netBalance: p.chips - p.totalLoans,
    }))
    .sort((a, b) => {
      if (b.netBalance !== a.netBalance) return b.netBalance - a.netBalance;
      if (b.chips !== a.chips) return b.chips - a.chips;
      return a.totalLoans - b.totalLoans;
    });
}

/**
 * Current player packs (folds).
 */
export function pack(state, playerId) {
  const next = cloneState(state);
  const player = assertCurrentTurn(next, playerId);
  player.status = 'PACKED';
  next.lastAction = {
    type: 'PACK',
    playerId,
  };

  const active = getActivePlayers(next);
  if (active.length === 1) {
    finalizeHand(next, {
      endedBy: 'LAST_STANDING',
      directWinnerIds: [active[0].id],
      revealedPlayerIds: [],
    });
    return next;
  }

  next.currentTurnIndex = getNextActiveSeatIndex(next, player.seatIndex);
  return next;
}

/**
 * Current player places a chaal or raise.
 */
export function placeBet(state, playerId, rawAmount) {
  const next = cloneState(state);
  const player = assertCurrentTurn(next, playerId);
  const amount = Number(rawAmount);

  if (!Number.isInteger(amount) || amount <= 0) {
    throw new Error('Bet amount must be a positive integer');
  }

  const { minBet, isFirstBet } = getBetConstraints(next, player);
  if (amount < minBet) {
    throw new Error(`Bet ${amount} is below minimum ${minBet}`);
  }
  if (!player.isBlind && amount % 2 !== 0) {
    throw new Error('Seen bets must be even integers to maintain the exact 2:1 blind/seen ratio');
  }
  if (player.chips < amount) {
    const err = new Error(`Insufficient chips to bet ${amount} (have ${player.chips})`);
    err.code = 'INSUFFICIENT_CHIPS';
    err.required = amount;
    throw err;
  }

  const wasRaise = !isFirstBet && amount > minBet;
  player.chips -= amount;
  next.pot += amount;
  player.handContribution += amount;
  next.currentUnit = player.isBlind ? amount : amount / 2;
  next.turnsTaken += 1;
  next.lastAction = {
    type: wasRaise ? 'RAISE' : 'BET',
    playerId,
    amount,
    isBlind: player.isBlind,
    currentUnit: next.currentUnit,
  };
  next.currentTurnIndex = getNextActiveSeatIndex(next, player.seatIndex);
  return next;
}

/**
 * Current SEEN player requests a Side Show against the previous active SEEN player.
 * Pays normal seen bet (2 * currentUnit), which stays in pot even if refused.
 */
export function requestSideShow(state, playerId) {
  const next = cloneState(state);
  const player = assertCurrentTurn(next, playerId);
  const active = getActivePlayers(next);

  if (active.length < 3) {
    throw new Error('Side Show requires at least 3 active players; use Show when 2 remain');
  }
  if (player.isBlind) {
    throw new Error('Blind players cannot ask for a Side Show');
  }
  if (next.currentUnit === null) {
    throw new Error('At least one bet must be placed before asking for a Side Show');
  }

  const target = getPreviousActivePlayer(next, player.seatIndex);
  if (!target || target.id === player.id) {
    throw new Error('No valid previous player for Side Show');
  }
  if (target.isBlind) {
    throw new Error('Cannot ask a blind player for a Side Show');
  }

  const cost = next.currentUnit * 2;
  if (player.chips < cost) {
    const err = new Error(`Insufficient chips for Side Show (need ${cost}, have ${player.chips})`);
    err.code = 'INSUFFICIENT_CHIPS';
    err.required = cost;
    throw err;
  }

  player.chips -= cost;
  next.pot += cost;
  player.handContribution += cost;
  next.turnsTaken += 1;

  next.phase = PHASES.SIDE_SHOW_PENDING;
  next.sideShow = {
    askerId: player.id,
    targetId: target.id,
    cost,
    accepted: null,
    tied: false,
    askerProposal: null,
    targetProposal: null,
    packedId: null,
  };
  next.lastAction = {
    type: 'SIDE_SHOW_REQUEST',
    playerId: player.id,
    targetId: target.id,
    cost,
  };
  return next;
}

/**
 * Previous player responds ACCEPT or REFUSE to a Side Show request.
 */
export function respondSideShow(state, playerId, accept) {
  if (state.phase !== PHASES.SIDE_SHOW_PENDING || !state.sideShow) {
    throw new Error('No Side Show request is pending');
  }
  const next = cloneState(state);
  if (next.sideShow.targetId !== playerId) {
    throw new Error('Only the asked player can respond to the Side Show');
  }

  const asker = getPlayer(next, next.sideShow.askerId);
  const target = getPlayer(next, next.sideShow.targetId);

  if (!accept) {
    next.sideShow.accepted = false;
    const summary = {
      handNumber: next.handNumber,
      askerId: asker.id,
      targetId: target.id,
      accepted: false,
      tied: false,
      packedId: null,
      hands: null,
    };
    next.sideShowHistory.push(summary);
    next.lastAction = {
      type: 'SIDE_SHOW_REFUSE',
      playerId: target.id,
      askerId: asker.id,
    };
    next.sideShow = null;
    next.phase = PHASES.BETTING;
    next.currentTurnIndex = getNextActiveSeatIndex(next, asker.seatIndex);
    return next;
  }

  next.sideShow.accepted = true;
  const cmp = compareHands(asker.cards, target.cards);
  const handsSnapshot = {
    [asker.id]: { cards: asker.cards, evaluation: evaluateHand(asker.cards) },
    [target.id]: { cards: target.cards, evaluation: evaluateHand(target.cards) },
  };

  if (cmp === 0) {
    next.sideShow.tied = true;
    next.sideShow.hands = handsSnapshot;
    next.phase = PHASES.SIDE_SHOW_TIE;
    next.lastAction = {
      type: 'SIDE_SHOW_TIE',
      askerId: asker.id,
      targetId: target.id,
    };
    return next;
  }

  const loser = cmp > 0 ? target : asker;
  loser.status = 'PACKED';
  const summary = {
    handNumber: next.handNumber,
    askerId: asker.id,
    targetId: target.id,
    accepted: true,
    tied: false,
    packedId: loser.id,
    hands: handsSnapshot,
  };
  next.sideShowHistory.push(summary);
  next.lastAction = {
    type: 'SIDE_SHOW_ACCEPT',
    askerId: asker.id,
    targetId: target.id,
    packedId: loser.id,
  };
  next.sideShow = null;
  next.phase = PHASES.BETTING;
  next.currentTurnIndex = getNextActiveSeatIndex(next, asker.seatIndex);
  return next;
}

/**
 * Involved players agree who stays and who packs on an identical-hand Side Show.
 * Both players propose packPlayerId; once both agree on the same packPlayerId,
 * that player packs and is recorded in the survivor's tiePartners so any pot won
 * by the survivor is divided equally between the two.
 */
export function resolveSideShowTie(state, playerId, packPlayerId) {
  if (state.phase !== PHASES.SIDE_SHOW_TIE || !state.sideShow) {
    throw new Error('No Side Show tie is pending');
  }
  const next = cloneState(state);
  const ss = next.sideShow;
  if (playerId !== ss.askerId && playerId !== ss.targetId) {
    throw new Error('Only the two involved players can decide a Side Show tie');
  }
  if (packPlayerId !== ss.askerId && packPlayerId !== ss.targetId) {
    throw new Error('packPlayerId must be one of the two involved players');
  }

  if (playerId === ss.askerId) {
    ss.askerProposal = packPlayerId;
  } else {
    ss.targetProposal = packPlayerId;
  }

  next.lastAction = {
    type: 'SIDE_SHOW_TIE_PROPOSAL',
    playerId,
    packPlayerId,
  };

  if (ss.askerProposal && ss.targetProposal && ss.askerProposal === ss.targetProposal) {
    return commitSideShowTieDecision(next, ss.askerProposal);
  }
  return next;
}

/**
 * Commit a Side Show tie decision (called once both agree, or on timeout fallback).
 */
export function forceSideShowTieDecision(state, packPlayerId) {
  if (state.phase !== PHASES.SIDE_SHOW_TIE || !state.sideShow) {
    throw new Error('No Side Show tie is pending');
  }
  const next = cloneState(state);
  return commitSideShowTieDecision(next, packPlayerId);
}

function commitSideShowTieDecision(next, packPlayerId) {
  const ss = next.sideShow;
  const asker = getPlayer(next, ss.askerId);
  const target = getPlayer(next, ss.targetId);
  const packer = getPlayer(next, packPlayerId);
  const survivor = packPlayerId === asker.id ? target : asker;

  packer.status = 'PACKED';
  survivor.tiePartners = Array.from(
    new Set([...survivor.tiePartners, packer.id, ...packer.tiePartners])
  );

  next.sideShowHistory.push({
    handNumber: next.handNumber,
    askerId: asker.id,
    targetId: target.id,
    accepted: true,
    tied: true,
    packedId: packer.id,
    survivorId: survivor.id,
    hands: ss.hands,
  });

  next.lastAction = {
    type: 'SIDE_SHOW_TIE_RESOLVED',
    askerId: asker.id,
    targetId: target.id,
    packedId: packer.id,
    survivorId: survivor.id,
  };
  next.sideShow = null;
  next.phase = PHASES.BETTING;
  next.currentTurnIndex = getNextActiveSeatIndex(next, asker.seatIndex);
  return next;
}

/**
 * Current SEEN player asks for SHOW when exactly two active players remain.
 * Asker pays a normal seen bet (2 * currentUnit), both hands are revealed,
 * better hand wins (or identical hands split equally).
 */
export function requestShow(state, playerId) {
  const next = cloneState(state);
  const player = assertCurrentTurn(next, playerId);
  const active = getActivePlayers(next);

  if (active.length !== 2) {
    throw new Error('SHOW is only possible when exactly 2 active players remain');
  }
  if (player.isBlind) {
    throw new Error('Only a SEEN player can ask for a SHOW');
  }
  if (next.currentUnit === null) {
    throw new Error('At least one bet must be placed before asking for a SHOW');
  }

  const cost = next.currentUnit * 2;
  if (player.chips < cost) {
    const err = new Error(`Insufficient chips for SHOW (need ${cost}, have ${player.chips})`);
    err.code = 'INSUFFICIENT_CHIPS';
    err.required = cost;
    throw err;
  }

  player.chips -= cost;
  next.pot += cost;
  player.handContribution += cost;

  const [p1, p2] = active;
  const cmp = compareHands(p1.cards, p2.cards);
  const directWinnerIds = cmp > 0 ? [p1.id] : cmp < 0 ? [p2.id] : [p1.id, p2.id];

  next.lastAction = {
    type: 'SHOW',
    playerId,
    cost,
    directWinnerIds,
  };

  finalizeHand(next, {
    endedBy: 'SHOW',
    directWinnerIds,
    revealedPlayerIds: [p1.id, p2.id],
  });
  return next;
}

/**
 * Advance from HAND_OVER to the next hand's ANTE phase.
 * Starter is the player next (clockwise) to the previous hand's winner.
 */
export function startNextHand(state) {
  if (state.phase !== PHASES.HAND_OVER || !state.handResult) {
    throw new Error('Can only start next hand during HAND_OVER');
  }
  const next = cloneState(state);
  const winnerSeat = getPlayer(next, next.handResult.primaryWinnerId).seatIndex;
  const starterIndex = (winnerSeat + 1) % next.players.length;

  next.handNumber += 1;
  next.phase = PHASES.ANTE;
  next.pot = 0;
  next.starterIndex = starterIndex;
  next.currentTurnIndex = starterIndex;
  next.currentUnit = null;
  next.turnsTaken = 0;
  next.sideShow = null;
  next.sideShowHistory = [];
  next.handResult = null;

  for (const p of next.players) {
    p.anteChoice = 'PENDING';
    p.status = 'ACTIVE';
    p.isBlind = true;
    p.paidBlindTicket = false;
    p.cards = [];
    p.handContribution = 0;
    p.tiePartners = [];
  }

  next.lastAction = {
    type: 'HAND_STARTED',
    handNumber: next.handNumber,
    starterPlayerId: next.players[starterIndex].id,
  };
  return next;
}

/**
 * Produce a sanitized view of state for a specific viewer (human player, bot, or spectator).
 * Strictly enforces hidden information rules:
 * - A player sees their own cards only after becoming SEEN (not while blind).
 * - Opponents' cards are visible only during SHOW (handResult.endedBy === 'SHOW')
 *   or an accepted Side Show (only to the two players involved).
 */
export function sanitizeStateForPlayer(state, viewerId) {
  const showRevealedIds =
    (state.phase === PHASES.HAND_OVER || state.phase === PHASES.GAME_OVER) &&
    state.handResult?.endedBy === 'SHOW'
      ? new Set(state.handResult.revealedPlayerIds)
      : new Set();

  const activeSideShow = state.sideShow;
  const isViewerInActiveTie =
    state.phase === PHASES.SIDE_SHOW_TIE &&
    activeSideShow &&
    (viewerId === activeSideShow.askerId || viewerId === activeSideShow.targetId);

  const revealedSideShowPartners = new Set();
  if (isViewerInActiveTie) {
    revealedSideShowPartners.add(activeSideShow.askerId);
    revealedSideShowPartners.add(activeSideShow.targetId);
  }

  // Also check most recent accepted side show if viewer was involved
  const viewerSideShows = state.sideShowHistory.map((ss) => {
    const involved = viewerId === ss.askerId || viewerId === ss.targetId;
    return {
      handNumber: ss.handNumber,
      askerId: ss.askerId,
      targetId: ss.targetId,
      accepted: ss.accepted,
      tied: ss.tied,
      packedId: ss.packedId,
      survivorId: ss.survivorId || null,
      hands: involved ? ss.hands : null,
    };
  });

  const players = state.players.map((p) => {
    const isSelf = p.id === viewerId;
    const canSeeCards =
      (isSelf && !p.isBlind && p.cards.length === 3) ||
      showRevealedIds.has(p.id) ||
      revealedSideShowPartners.has(p.id);

    const cards = canSeeCards ? p.cards : null;
    const evaluation = canSeeCards && p.cards.length === 3 ? evaluateHand(p.cards) : null;

    return {
      id: p.id,
      name: p.name,
      seatIndex: p.seatIndex,
      isBot: p.isBot,
      chips: p.chips,
      totalLoans: p.totalLoans,
      loanHistory: p.loanHistory,
      anteChoice: p.anteChoice,
      status: p.status,
      isBlind: p.isBlind,
      paidBlindTicket: p.paidBlindTicket,
      handContribution: p.handContribution,
      tiePartners: p.tiePartners,
      cardCount: p.cards.length,
      cards,
      evaluation,
    };
  });

  return {
    config: state.config,
    handNumber: state.handNumber,
    phase: state.phase,
    players,
    pot: state.pot,
    starterIndex: state.starterIndex,
    currentTurnIndex: state.currentTurnIndex,
    currentUnit: state.currentUnit,
    turnsTaken: state.turnsTaken,
    firstDraw: state.firstDraw,
    sideShow: activeSideShow
      ? {
          askerId: activeSideShow.askerId,
          targetId: activeSideShow.targetId,
          cost: activeSideShow.cost,
          accepted: activeSideShow.accepted,
          tied: activeSideShow.tied,
          askerProposal: activeSideShow.askerProposal,
          targetProposal: activeSideShow.targetProposal,
          hands: isViewerInActiveTie ? activeSideShow.hands : null,
        }
      : null,
    sideShowHistory: viewerSideShows,
    lastAction: state.lastAction,
    handResult: state.handResult,
    finalStandings: state.finalStandings,
    availableActions: viewerId ? getAvailableActions(state, viewerId) : null,
  };
}
