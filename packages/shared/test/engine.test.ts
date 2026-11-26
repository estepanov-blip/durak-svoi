import { describe, expect, it } from 'vitest';
import {
  GameState,
  Rules,
  applyAction,
  applyTimeout,
  awaited,
  beats,
  createGame,
  legalFor,
  makeDeck,
  seededRng,
  totalCards,
  validateRules,
  viewFor,
} from '../src/index.js';

const R = (o: Partial<Rules> = {}): Rules => ({
  deckSize: 36,
  maxPlayers: 6,
  podkidnoy: true,
  perevodnoy: true,
  throwInAll: true,
  turnSeconds: 30,
  ...o,
});

/** Build a crafted mid-game state (trump = hearts by default). */
function mk(o: Partial<GameState> & { hands: Record<string, string[]> }): GameState {
  const seats = o.seats ?? Object.keys(o.hands);
  return {
    rules: R(),
    seats,
    deck: [],
    discard: [],
    trumpSuit: 'H',
    trumpCard: '6H',
    table: [],
    phase: 'attack',
    attacker: seats[0],
    defender: seats[1],
    roundStarter: seats[0],
    limit: 6,
    passed: [],
    out: [],
    places: {},
    loser: null,
    draw: false,
    round: 2,
    transfers: 0,
    ...o,
  };
}

describe('cards', () => {
  it('deck sizes', () => {
    expect(makeDeck(24)).toHaveLength(24);
    expect(makeDeck(36)).toHaveLength(36);
    expect(makeDeck(52)).toHaveLength(52);
    expect(new Set(makeDeck(52)).size).toBe(52);
    expect(makeDeck(24).every((c) => !c.startsWith('8'))).toBe(true);
  });
  it('beats', () => {
    expect(beats('6S', '7S', 'H')).toBe(true);
    expect(beats('7S', '6S', 'H')).toBe(false);
    expect(beats('AS', '6H', 'H')).toBe(true);
    expect(beats('6H', 'AS', 'H')).toBe(false);
    expect(beats('7H', '6H', 'H')).toBe(false);
    expect(beats('7H', '8H', 'H')).toBe(true);
    expect(beats('7S', '8C', 'H')).toBe(false);
  });
});

describe('rules validation', () => {
  it('24 cards max 4 players', () => {
    expect(validateRules(R({ deckSize: 24, maxPlayers: 5 }))).toBe('RULES_DECK_PLAYERS');
    expect(validateRules(R({ deckSize: 24, maxPlayers: 4 }))).toBeNull();
    expect(validateRules(R({ deckSize: 52, maxPlayers: 6 }))).toBeNull();
    expect(validateRules(R({ maxPlayers: 7 }))).toBe('RULES_PLAYERS');
    expect(validateRules(R({ turnSeconds: 20 as any }))).toBe('RULES_TIMER');
  });
  it('createGame rejects 5 players with 24 cards', () => {
    expect(() => createGame(R({ deckSize: 24, maxPlayers: 4 }), ['a', 'b', 'c', 'd', 'e'], seededRng(1))).toThrow();
  });
});

describe('createGame', () => {
  it('deals 6 cards, trump is bottom card, lowest trump attacks', () => {
    for (let seed = 1; seed < 30; seed++) {
      const g = createGame(R({ maxPlayers: 4 }), ['a', 'b', 'c', 'd'], seededRng(seed));
      for (const p of g.seats) expect(g.hands[p]).toHaveLength(6);
      expect(g.deck).toHaveLength(12);
      expect(g.deck[g.deck.length - 1]).toBe(g.trumpCard);
      expect(totalCards(g)).toBe(36);
      const trumps = g.seats.flatMap((p) => g.hands[p].filter((c) => c.endsWith(g.trumpSuit)).map((c) => ({ p, c })));
      if (trumps.length) {
        const order = ['6', '7', '8', '9', '10', 'J', 'Q', 'K', 'A'];
        trumps.sort((x, y) => order.indexOf(x.c.slice(0, -1)) - order.indexOf(y.c.slice(0, -1)));
        expect(g.attacker).toBe(trumps[0].p);
      }
      expect(g.defender).toBe(g.seats[(g.seats.indexOf(g.attacker) + 1) % 4]);
    }
  });
  it('36 cards / 6 players: deck empty after deal, trump known', () => {
    const g = createGame(R(), ['a', 'b', 'c', 'd', 'e', 'f'], seededRng(7));
    expect(g.deck).toHaveLength(0);
    expect(g.trumpSuit).toBe(g.trumpCard.slice(-1));
  });
});

describe('attack/defend/throw-in', () => {
  it('only attacker may lead; defender beats; bito when nobody can throw', () => {
    const s = mk({ hands: { a: ['6S', '9C'], b: ['7S', '8D'], c: ['10D'] }, deck: ['QS', 'KS', 'AS', 'JC', 'QC', 'KC', 'AC', '6H'] });
    expect(() => applyAction(s, 'b', { type: 'attack', card: '7S' })).toThrow('NOT_YOUR_TURN');
    let r = applyAction(s, 'a', { type: 'attack', card: '6S' });
    expect(r.state.phase).toBe('defend');
    expect(() => applyAction(r.state, 'b', { type: 'defend', card: '8D', target: 0 })).toThrow('ILLEGAL_CARD');
    r = applyAction(r.state, 'b', { type: 'defend', card: '7S', target: 0 });
    // nobody has 6 or 7 → bito, b attacks next
    expect(r.events.some((e) => e.type === 'bito')).toBe(true);
    expect(r.state.attacker).toBe('b');
    expect(r.state.defender).toBe('c');
    expect(r.state.discard).toEqual(['6S', '7S']);
  });

  it('podkidnoy OFF: no throw-ins', () => {
    const s = mk({ rules: R({ podkidnoy: false }), hands: { a: ['6S', '6C', '7D'], b: ['7S', '8C', '9C'], c: ['6D'] }, deck: ['AS', 'AC', 'AD'] });
    let r = applyAction(s, 'a', { type: 'attack', card: '6S' });
    expect(legalFor(r.state, 'a').attack).toEqual([]);
    expect(legalFor(r.state, 'c').attack).toEqual([]);
    r = applyAction(r.state, 'b', { type: 'defend', card: '7S', target: 0 });
    expect(r.events.some((e) => e.type === 'bito')).toBe(true);
  });

  it('throwInAll OFF: only attacker throws; ON: all except defender', () => {
    const hands = { a: ['6S', '7D'], b: ['7S', '8C', '9C', 'JD'], c: ['6C', 'QD'] };
    let s = mk({ rules: R({ throwInAll: false, perevodnoy: false }), hands, deck: ['AS'] });
    let r = applyAction(s, 'a', { type: 'attack', card: '6S' });
    expect(legalFor(r.state, 'c').attack).toEqual([]);
    expect(() => applyAction(r.state, 'c', { type: 'attack', card: '6C' })).toThrow();
    s = mk({ rules: R({ throwInAll: true, perevodnoy: false }), hands, deck: ['AS'] });
    r = applyAction(s, 'a', { type: 'attack', card: '6S' });
    expect(legalFor(r.state, 'c').attack).toEqual(['6C']);
    expect(legalFor(r.state, 'b').attack).toEqual([]);
    r = applyAction(r.state, 'c', { type: 'attack', card: '6C' });
    expect(r.state.table).toHaveLength(2);
  });

  it('limit = min(6, defender hand at defense start)', () => {
    const s = mk({
      rules: R({ perevodnoy: false }),
      hands: { a: ['6S', '6C', '6D', '7S'], b: ['AS', 'AC'], c: ['9D'] },
      deck: ['KD'],
    });
    let r = applyAction(s, 'a', { type: 'attack', card: '6S' });
    expect(r.state.limit).toBe(2);
    r = applyAction(r.state, 'a', { type: 'attack', card: '6C' });
    expect(legalFor(r.state, 'a').attack).toEqual([]);
    expect(() => applyAction(r.state, 'a', { type: 'attack', card: '6D' })).toThrow();
  });

  it('take with final throw-in, then defender skips attack', () => {
    const s = mk({
      rules: R({ perevodnoy: false }),
      hands: { a: ['6S', '6C', '9D'], b: ['7C', '8C', '9C', '10C', 'JC'], c: ['QS', '6D'] },
      deck: ['AS', 'KS', 'QD', 'JD', '10D', '9S', '8S', '7S', '6H'],
    });
    let r = applyAction(s, 'a', { type: 'attack', card: '6S' });
    r = applyAction(r.state, 'b', { type: 'take' });
    expect(r.state.phase).toBe('take_pending');
    expect(awaited(r.state).sort()).toEqual(['a', 'c']);
    r = applyAction(r.state, 'c', { type: 'attack', card: '6D' });
    r = applyAction(r.state, 'a', { type: 'attack', card: '6C' });
    // nobody can throw anything else → resolved automatically
    expect(r.state.phase).toBe('attack');
    expect(r.state.hands.b).toHaveLength(8);
    expect(r.state.attacker).toBe('c');
    expect(r.state.defender).toBe('a');
    // draw order: a (round starter) then c, defender last
    expect(r.state.hands.a).toEqual(['9D', 'AS', 'KS', 'QD', 'JD', '10D']);
    expect(r.state.hands.c).toEqual(['QS', '9S', '8S', '7S', '6H']);
  });

  it('pass needed from each eligible thrower before bito', () => {
    const s = mk({ rules: R({ perevodnoy: false }), hands: { a: ['6S', '7C', 'AD'], b: ['7S', '9S', 'KD'], c: ['6C', 'QD'] }, deck: ['AS'] });
    let r = applyAction(s, 'a', { type: 'attack', card: '6S' });
    r = applyAction(r.state, 'b', { type: 'defend', card: '7S', target: 0 });
    expect(r.state.phase).toBe('defend');
    expect(awaited(r.state).sort()).toEqual(['a', 'c']);
    r = applyAction(r.state, 'a', { type: 'pass' });
    expect(r.state.phase).toBe('defend');
    r = applyAction(r.state, 'c', { type: 'pass' });
    expect(r.events.some((e) => e.type === 'bito')).toBe(true);
  });
});

describe('transfer (переводной)', () => {
  const base = () =>
    mk({
      hands: { a: ['6S', 'AD'], b: ['6C', '7S', 'KD'], c: ['8C', '9C', '10C'], d: ['JS', 'QS'] },
      deck: ['AS', 'AC'],
    });
  it('transfer moves attack to next player', () => {
    let r = applyAction(base(), 'a', { type: 'attack', card: '6S' });
    expect(legalFor(r.state, 'b').transfer).toEqual(['6C']);
    r = applyAction(r.state, 'b', { type: 'transfer', card: '6C' });
    expect(r.state.defender).toBe('c');
    expect(r.state.attacker).toBe('b');
    expect(r.state.table).toHaveLength(2);
  });
  it('perevodnoy OFF forbids transfer', () => {
    const s = base();
    s.rules.perevodnoy = false;
    const r = applyAction(s, 'a', { type: 'attack', card: '6S' });
    expect(legalFor(r.state, 'b').transfer).toEqual([]);
    expect(() => applyAction(r.state, 'b', { type: 'transfer', card: '6C' })).toThrow('TRANSFER_NOT_ALLOWED');
  });
  it('forbidden after first beat', () => {
    const s = base();
    s.hands.a.push('6D');
    let r = applyAction(s, 'a', { type: 'attack', card: '6S' });
    r = applyAction(r.state, 'b', { type: 'defend', card: '7S', target: 0 });
    r = applyAction(r.state, 'a', { type: 'attack', card: '6D' });
    expect(legalFor(r.state, 'b').transfer).toEqual([]);
  });
  it('forbidden when next is the original attacker or only two remain', () => {
    const s3 = mk({ hands: { a: ['6S', 'AD'], b: ['6C', 'KD'], c: ['6D', '9C', '10C'] }, deck: ['AS'] });
    let r = applyAction(s3, 'a', { type: 'attack', card: '6S' });
    r = applyAction(r.state, 'b', { type: 'transfer', card: '6C' });
    expect(r.state.defender).toBe('c');
    expect(legalFor(r.state, 'c').transfer).toEqual([]); // next is a = round starter
    const s2 = mk({ hands: { a: ['6S', 'AD'], b: ['6C', 'KD'] }, deck: ['AS'] });
    r = applyAction(s2, 'a', { type: 'attack', card: '6S' });
    expect(legalFor(r.state, 'b').transfer).toEqual([]);
  });
  it('forbidden when next player has not enough cards', () => {
    const s = mk({ hands: { a: ['6S', '6D', 'AD'], b: ['6C', 'KD', 'QD'], c: ['8C'], d: ['9S'] }, deck: ['AS'] });
    let r = applyAction(s, 'a', { type: 'attack', card: '6S' });
    r = applyAction(r.state, 'a', { type: 'attack', card: '6D' });
    expect(legalFor(r.state, 'b').transfer).toEqual([]);
  });
});

describe('endgame', () => {
  it('last player with cards loses', () => {
    const s = mk({ hands: { a: ['6S'], b: ['7S', '8D'] } });
    let r = applyAction(s, 'a', { type: 'attack', card: '6S' });
    r = applyAction(r.state, 'b', { type: 'defend', card: '7S', target: 0 });
    expect(r.state.phase).toBe('game_end');
    expect(r.state.loser).toBe('b');
    expect(r.state.places.a).toBe(1);
  });
  it('draw when everybody exits simultaneously', () => {
    const s = mk({ hands: { a: ['6S'], b: ['7S'] } });
    let r = applyAction(s, 'a', { type: 'attack', card: '6S' });
    r = applyAction(r.state, 'b', { type: 'defend', card: '7S', target: 0 });
    expect(r.state.phase).toBe('game_end');
    expect(r.state.draw).toBe(true);
    expect(r.state.loser).toBeNull();
  });
  it('players exit after round, game continues', () => {
    const s = mk({ hands: { a: ['6S'], b: ['7S', '9D'], c: ['8C', 'JD'] } });
    let r = applyAction(s, 'a', { type: 'attack', card: '6S' });
    r = applyAction(r.state, 'b', { type: 'defend', card: '7S', target: 0 });
    expect(r.state.out).toEqual(['a']);
    expect(r.state.phase).toBe('attack');
    expect(r.state.attacker).toBe('b');
    expect(r.state.defender).toBe('c');
  });
});

describe('timeout', () => {
  it('attacker auto-leads cheapest; defender takes; throwers pass', () => {
    const s = mk({ rules: R({ perevodnoy: false }), hands: { a: ['AH', '9S', '6C'], b: ['7C', 'KD'], c: ['QS'] }, deck: ['AS', 'AC', 'AD'] });
    let r = applyTimeout(s);
    expect(r.state.table[0].a).toBe('6C');
    r = applyTimeout(r.state);
    // defender b takes; nobody can throw → resolved
    expect(r.events.some((e) => e.type === 'taken')).toBe(true);
    expect(r.state.attacker).toBe('c');
  });
});

describe('view hides private data', () => {
  it('no other hands, no deck order', () => {
    const g = createGame(R(), ['a', 'b', 'c'], seededRng(3));
    const v = viewFor(g, 'a');
    const json = JSON.stringify(v);
    for (const c of g.hands.b) expect(v.hand).not.toContain(c);
    expect(json).not.toContain('"deck"');
    expect(json).not.toContain('"hands"');
    for (const c of g.deck.slice(0, -1)) {
      if (!g.hands.a.includes(c)) expect(json.includes(`"${c}"`)).toBe(false);
    }
    expect(viewFor(g, 'zzz').legal).toBeNull();
    expect(viewFor(g, 'zzz').hand).toEqual([]);
  });
});
