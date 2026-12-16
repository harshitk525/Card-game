import test from 'node:test';
import assert from 'node:assert/strict';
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
  requestShow,
  startNextHand,
  sanitizeStateForPlayer,
} from '../shared/rulesEngine.js';
import { decideBotAction, getHandStrength } from '../server/aiBot.js';

function applyBotAction(state, botId, action) {
  switch (action.type) {
    case 'TAKE_LOAN':
      return takeLoan(state, botId, action.amount);
    case 'CHOOSE_ANTE':
      return chooseAnte(state, botId, action.choice);
    case 'LOOK':
      return lookAtCards(state, botId);
    case 'PACK':
      return pack(state, botId);
    case 'BET':
      return placeBet(state, botId, action.amount);
    case 'SIDE_SHOW_REQUEST':
      return requestSideShow(state, botId);
    case 'SIDE_SHOW_RESPONSE':
      return respondSideShow(state, botId, action.accept);
    case 'SIDE_SHOW_TIE_DECISION':
      return resolveSideShowTie(state, botId, action.packPlayerId);
    case 'SHOW':
      return requestShow(state, botId);
    default:
      throw new Error(`Unexpected bot action: ${action.type}`);
  }
}

test('AI bot plays a complete 4-bot game with low starting chips using loans and finishes GAME_OVER', () => {
  const config = { bidAmount: 10, startingChips: 20, numHands: 3, numPlayers: 4 };
  const specs = [
    { id: 'b0', name: 'Bot 0', isBot: true },
    { id: 'b1', name: 'Bot 1', isBot: true },
    { id: 'b2', name: 'Bot 2', isBot: true },
    { id: 'b3', name: 'Bot 3', isBot: true },
  ];

  let state = createGame(config, specs);
  let steps = 0;
  const maxSteps = 1000;

  while (state.phase !== PHASES.GAME_OVER && steps++ < maxSteps) {
    if (state.phase === PHASES.HAND_OVER) {
      state = startNextHand(state);
      continue;
    }

    let acted = false;
    for (const p of state.players) {
      const view = sanitizeStateForPlayer(state, p.id);
      // Verify hidden info: bot cannot see other players' cards during active hand
      for (const vp of view.players) {
        if (vp.id !== p.id) {
          assert.equal(vp.cards, null);
        }
      }
      const action = decideBotAction(view, p.id);
      if (action) {
        state = applyBotAction(state, p.id, action);
        acted = true;
        break;
      }
    }
    assert.ok(acted, `Bot loop stalled in phase ${state.phase}`);
  }

  assert.equal(state.phase, PHASES.GAME_OVER);
  assert.equal(state.handHistory.length, 3);
  assert.equal(state.finalStandings.length, 4);
  // Check netBalance = chips - totalLoans
  for (const s of state.finalStandings) {
    assert.equal(s.netBalance, s.chips - s.totalLoans);
  }
});

test('getHandStrength orders TRICKY > 9-5-5 > 8-8-3 > 9-4-5', () => {
  const tricky = getHandStrength([2, 2, 2]);
  const s955 = getHandStrength([9, 5, 5]);
  const s883 = getHandStrength([8, 8, 3]);
  const s945 = getHandStrength([9, 4, 5]);
  assert.ok(tricky > s955);
  assert.ok(s955 > s883);
  assert.ok(s883 > s945);
});
