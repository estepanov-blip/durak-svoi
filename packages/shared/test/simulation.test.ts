import { describe, expect, it } from 'vitest';
import {
  BotProfile,
  DeckSize,
  GameAction,
  GameState,
  Rules,
  applyAction,
  applyTimeout,
  awaited,
  chooseBotAction,
  createGame,
  legalFor,
  maxPlayersForDeck,
  seededRng,
  totalCards,
  viewFor,
} from '../src/index.js';

const PROFILES: BotProfile[] = ['masha', 'meglin', 'matthew'];
const MAX_STEPS = 5000;

function checkInvariants(s: GameState, deckSize: number) {
  expect(totalCards(s)).toBe(deckSize);
  const all = [...s.deck, ...s.discard, ...s.table.flatMap((p) => (p.d ? [p.a, p.d] : [p.a])), ...Object.values(s.hands).flat()];
  expect(new Set(all).size).toBe(deckSize);
  expect(s.table.length).toBeLessThanOrEqual(6);
}

/** Plays a whole game where every seat is a bot. Returns number of steps. */
function playBots(rules: Rules, n: number, seed: number): { steps: number; state: GameState } {
  const rng = seededRng(seed);
  const seats = Array.from({ length: n }, (_, i) => `p${i}`);
  const prof: Record<string, BotProfile> = {};
  seats.forEach((p, i) => (prof[p] = PROFILES[(i + seed) % 3]));
  let s = createGame(rules, seats, rng);
  let steps = 0;
  while (s.phase !== 'game_end') {
    if (++steps > MAX_STEPS) throw new Error(`stuck seed=${seed}`);
    let acted = false;
    for (const p of awaited(s)) {
      const a = chooseBotAction(viewFor(s, p), prof[p]);
      if (!a) continue;
      // bot action must be legal — applyAction throws otherwise
      s = applyAction(s, p, a).state;
      acted = true;
      break;
    }
    if (!acted) throw new Error(`bot stalled seed=${seed}`);
    checkInvariants(s, rules.deckSize);
  }
  return { steps, state: s };
}

/** Random legal play including throw-ins by non-awaited players. */
function playRandom(rules: Rules, n: number, seed: number) {
  const rng = seededRng(seed * 7919);
  const seats = Array.from({ length: n }, (_, i) => `p${i}`);
  let s = createGame(rules, seats, rng);
  let steps = 0;
  while (s.phase !== 'game_end') {
    if (++steps > MAX_STEPS) throw new Error(`stuck random seed=${seed}`);
    const options: { p: string; a: GameAction }[] = [];
    for (const p of seats) {
      const L = legalFor(s, p);
      L.attack.forEach((card) => options.push({ p, a: { type: 'attack', card } }));
      Object.entries(L.defend).forEach(([t, cs]) => cs.forEach((card) => options.push({ p, a: { type: 'defend', card, target: +t } })));
      L.transfer.forEach((card) => options.push({ p, a: { type: 'transfer', card } }));
      if (L.take) options.push({ p, a: { type: 'take' } });
      if (L.pass) options.push({ p, a: { type: 'pass' } });
    }
    if (!options.length) {
      s = applyTimeout(s).state;
    } else {
      const o = options[Math.floor(rng() * options.length)];
      s = applyAction(s, o.p, o.a).state;
    }
    checkInvariants(s, rules.deckSize);
  }
  return s;
}

const MODES = [
  { podkidnoy: true, perevodnoy: true },
  { podkidnoy: true, perevodnoy: false },
  { podkidnoy: false, perevodnoy: true },
  { podkidnoy: false, perevodnoy: false },
];
const DECKS: DeckSize[] = [24, 36, 52];

describe('bot simulations (100 seeded games per batch, step-limited)', () => {
  it('100 seeded bot games across modes/decks/player counts finish without illegal moves', () => {
    let seed = 1;
    let finished = 0;
    for (let i = 0; i < 100; i++) {
      const mode = MODES[i % 4];
      const deck = DECKS[i % 3];
      const n = 2 + (i % (maxPlayersForDeck(deck) - 1));
      const rules: Rules = { deckSize: deck, maxPlayers: n, ...mode, throwInAll: i % 2 === 0, turnSeconds: 30 };
      const { state } = playBots(rules, n, seed++);
      expect(state.phase).toBe('game_end');
      finished++;
    }
    expect(finished).toBe(100);
  });

  it('every mode × deck × 2/4/6 players completes', () => {
    let seed = 1000;
    for (const mode of MODES)
      for (const deck of DECKS)
        for (const n of [2, 4, 6]) {
          if (n > maxPlayersForDeck(deck)) continue;
          for (const throwInAll of [true, false]) {
            const rules: Rules = { deckSize: deck, maxPlayers: n, ...mode, throwInAll, turnSeconds: 0 };
            expect(playBots(rules, n, seed++).state.phase).toBe('game_end');
          }
        }
  });

  it('300 random-legal games (any player, any legal action) keep invariants', () => {
    for (let i = 0; i < 300; i++) {
      const mode = MODES[i % 4];
      const deck = DECKS[i % 3];
      const n = 2 + (i % (maxPlayersForDeck(deck) - 1));
      const rules: Rules = { deckSize: deck, maxPlayers: n, ...mode, throwInAll: i % 3 !== 0, turnSeconds: 15 };
      const s = playRandom(rules, n, i + 1);
      expect(s.phase).toBe('game_end');
      if (!s.draw) expect(s.loser).not.toBeNull();
    }
  });
});
