import { PHASES, evaluateHand } from '../shared/rulesEngine.js';

/**
 * Compute a normalized hand strength score in [0, 1] using ONLY the bot's own visible cards.
 */
export function getHandStrength(cards) {
  if (!cards || cards.length !== 3) return 0.5;
  const evalRes = evaluateHand(cards);
  if (evalRes.isTricky) {
    return 0.92 + (evalRes.sorted[0] / 8) * 0.08;
  }
  const scoreWeight = evalRes.score / 9; // 0..1
  const kickerBonus =
    (evalRes.sorted[0] * 0.01 + evalRes.sorted[1] * 0.002 + evalRes.sorted[2] * 0.0005);
  return Math.min(0.91, scoreWeight * 0.8 + kickerBonus);
}

/**
 * Decide the next action for an AI bot given ONLY its sanitized view of the state.
 * Returns an action descriptor:
 *   { type: 'TAKE_LOAN', amount }
 *   { type: 'CHOOSE_ANTE', choice: 'BLIND' | 'SEEN' }
 *   { type: 'LOOK' }
 *   { type: 'BET', amount }
 *   { type: 'PACK' }
 *   { type: 'SIDE_SHOW_REQUEST' }
 *   { type: 'SIDE_SHOW_RESPONSE', accept: boolean }
 *   { type: 'SIDE_SHOW_TIE_DECISION', packPlayerId }
 *   { type: 'SHOW' }
 */
export function decideBotAction(botView, botId, rng = Math.random) {
  const me = botView.players.find((p) => p.id === botId);
  if (!me) return null;

  const actions = botView.availableActions;
  if (!actions) return null;

  const bid = botView.config.bidAmount;

  // 1. ANTE phase
  if (botView.phase === PHASES.ANTE && actions.canChooseAnte) {
    const wantBlind = rng() < 0.35;
    const choice = wantBlind ? 'BLIND' : 'SEEN';
    const needed = choice === 'BLIND' ? bid * 2 : bid;
    if (me.chips < needed) {
      const loanAmt = Math.max(bid * 20, needed - me.chips + bid * 10);
      return { type: 'TAKE_LOAN', amount: loanAmt };
    }
    return { type: 'CHOOSE_ANTE', choice };
  }

  // 2. SIDE_SHOW_PENDING (bot is target)
  if (botView.phase === PHASES.SIDE_SHOW_PENDING && actions.canRespondSideShow) {
    const strength = getHandStrength(me.cards);
    // Accept if decent hand or 45% chance on medium hand
    const accept = strength >= 0.55 || (strength >= 0.38 && rng() < 0.5);
    return { type: 'SIDE_SHOW_RESPONSE', accept };
  }

  // 3. SIDE_SHOW_TIE (bot is asker or target)
  if (botView.phase === PHASES.SIDE_SHOW_TIE && actions.canDecideSideShowTie && botView.sideShow) {
    const ss = botView.sideShow;
    const otherProposal = botId === ss.askerId ? ss.targetProposal : ss.askerProposal;
    const myProposal = botId === ss.askerId ? ss.askerProposal : ss.targetProposal;
    if (otherProposal && myProposal !== otherProposal) {
      // Agree with the other player's proposal to keep things moving smoothly
      return { type: 'SIDE_SHOW_TIE_DECISION', packPlayerId: otherProposal };
    }
    if (!myProposal) {
      // Asker offers to pack if bot vs bot, or random friendly offer
      const packId = botId === ss.askerId ? ss.askerId : ss.targetId;
      return { type: 'SIDE_SHOW_TIE_DECISION', packPlayerId: packId };
    }
    return null;
  }

  // 4. BETTING phase
  if (botView.phase === PHASES.BETTING && actions.canBet) {
    const { minBet, step } = actions.betConstraints;

    // Ensure enough chips before committing a bet/show/side-show
    if (me.chips < minBet) {
      const loanAmt = Math.max(bid * 20, minBet - me.chips + bid * 10);
      return { type: 'TAKE_LOAN', amount: loanAmt };
    }

    if (me.isBlind) {
      const unitRatio = (botView.currentUnit || bid) / bid;
      const activeCount = botView.players.filter((p) => p.status === 'ACTIVE').length;
      // Look if stakes get high, turns progress, down to 2 players, or 30% chance
      if (actions.canLook && (unitRatio >= 4 || botView.turnsTaken >= 6 || (activeCount === 2 && botView.turnsTaken >= 2 && rng() < 0.5) || (botView.turnsTaken >= 2 && rng() < 0.3))) {
        return { type: 'LOOK' };
      }
      // Blind bet or occasional raise
      const raiseRoll = rng();
      const raiseAmount = raiseRoll < 0.15 && me.chips >= minBet + bid ? minBet + bid : minBet;
      return { type: 'BET', amount: raiseAmount };
    }

    // SEEN player decision
    const strength = getHandStrength(me.cards);
    const unitRatio = (botView.currentUnit || bid) / bid;

    // Consider SHOW if 2 players remain
    if (actions.canRequestShow) {
      const wantShow =
        strength >= 0.65 ||
        (botView.turnsTaken >= 4 && strength >= 0.45) ||
        unitRatio >= 3 ||
        botView.turnsTaken >= 8;
      if (wantShow) {
        if (me.chips < actions.showCost) {
          return { type: 'TAKE_LOAN', amount: Math.max(bid * 20, actions.showCost - me.chips + bid * 10) };
        }
        return { type: 'SHOW' };
      }
    }

    // Consider SIDE SHOW if >=3 players remain
    if (actions.canRequestSideShow) {
      const ssProb = botView.turnsTaken >= 8 ? 0.85 : 0.45;
      const wantSideShow =
        (strength >= 0.45 && botView.turnsTaken >= 3 && rng() < ssProb) ||
        (botView.turnsTaken >= 10 && rng() < 0.9);
      if (wantSideShow) {
        if (me.chips < actions.sideShowCost) {
          return { type: 'TAKE_LOAN', amount: Math.max(bid * 20, actions.sideShowCost - me.chips + bid * 10) };
        }
        return { type: 'SIDE_SHOW_REQUEST' };
      }
    }

    // Pack weak/medium hands as stakes escalate
    const packThreshold = Math.min(0.82, 0.22 + Math.max(0, unitRatio - 1) * 0.1 + Math.max(0, botView.turnsTaken - 6) * 0.04);
    if (strength < packThreshold && botView.currentUnit !== null && rng() < 0.85) {
      return { type: 'PACK' };
    }

    // Raise with strong hands (keep step=2 for seen bets)
    let betAmount = minBet;
    if (strength >= 0.8 && rng() < 0.45) {
      const bump = Math.max(2, Math.floor((bid * (rng() < 0.5 ? 1 : 2)) / 2) * 2);
      if (me.chips >= minBet + bump) {
        betAmount = minBet + bump;
      }
    } else if (strength >= 0.65 && rng() < 0.2) {
      const bump = 2 * Math.max(1, Math.floor(bid / 2));
      if (me.chips >= minBet + bump) {
        betAmount = minBet + bump;
      }
    }

    // Sanity check step alignment
    if (step === 2 && betAmount % 2 !== 0) {
      betAmount += 1;
    }
    if (me.chips < betAmount) {
      return { type: 'TAKE_LOAN', amount: Math.max(bid * 20, betAmount - me.chips + bid * 10) };
    }
    return { type: 'BET', amount: betAmount };
  }

  return null;
}
