/**
 * Authoritative Durak rules engine. Pure functions over a serializable GameState.
 * Executed ONLY on the server; the client receives personal views (see view.ts).
 */
import { CardId, Suit, beats, cardCost, makeDeck, rankOf, suitOf, rankValue } from './cards.js';
import { FIRST_ROUND_LIMIT, HAND_SIZE, ROUND_LIMIT, Rules, maxPlayersForDeck, validateRules } from './rules.js';

export type Rng = () => number; // [0,1)

export type Phase = 'attack' | 'defend' | 'take_pending' | 'game_end';

export interface TablePair {
  a: CardId;
  d: CardId | null;
  /** who placed the attack card */
  by: string;
}

export interface GameState {
  rules: Rules;
  seats: string[];
  hands: Record<string, CardId[]>;
  /** deck[0] is top; the last element is the face-up trump card (drawn last). Never sent to clients. */
  deck: CardId[];
  discard: CardId[];
  trumpSuit: Suit;
  trumpCard: CardId;
  table: TablePair[];
  phase: Phase;
  attacker: string;
  defender: string;
  /** attacker at the start of the round (draw order, transfer restriction) */
  roundStarter: string;
  /** max attack cards on table this round */
  limit: number;
  passed: string[];
  /** players who finished (have no cards after deck is empty) */
  out: string[];
  /** finishing place (1 = first out). Simultaneous exits share a place. */
  places: Record<string, number>;
  loser: string | null;
  draw: boolean;
  round: number;
  transfers: number;
}

export type GameAction =
  | { type: 'attack'; card: CardId }
  | { type: 'defend'; card: CardId; target: number }
  | { type: 'transfer'; card: CardId }
  | { type: 'take' }
  | { type: 'pass' };

export type GameEvent =
  | { type: 'attack'; by: string; card: CardId; throwIn: boolean }
  | { type: 'defend'; by: string; card: CardId; target: number }
  | { type: 'transfer'; by: string; card: CardId; to: string }
  | { type: 'take_declared'; by: string }
  | { type: 'pass'; by: string }
  | { type: 'bito'; defender: string; cards: number }
  | { type: 'taken'; defender: string; cards: number }
  | { type: 'out'; players: string[] }
  | { type: 'round'; attacker: string; defender: string }
  | { type: 'game_end'; loser: string | null; draw: boolean };

export interface Legal {
  /** Cards that may be played as a lead (attack phase) or thrown in. */
  attack: CardId[];
  /** For each unbeaten table index — cards that can beat it. */
  defend: Record<number, CardId[]>;
  transfer: CardId[];
  take: boolean;
  pass: boolean;
}

export class RuleError extends Error {
  constructor(public code: string) {
    super(code);
  }
}

export function shuffle<T>(arr: T[], rng: Rng): T[] {
  const a = [...arr];
  for (let i = a.length - 1; i > 0; i--) {
    const j = Math.floor(rng() * (i + 1));
    [a[i], a[j]] = [a[j], a[i]];
  }
  return a;
}

/** Deterministic PRNG for tests only. */
export function seededRng(seed: number): Rng {
  let t = seed >>> 0;
  return () => {
    t += 0x6d2b79f5;
    let r = Math.imul(t ^ (t >>> 15), 1 | t);
    r ^= r + Math.imul(r ^ (r >>> 7), 61 | r);
    return ((r ^ (r >>> 14)) >>> 0) / 4294967296;
  };
}

// ---------- helpers ----------

export function isActive(s: GameState, pid: string): boolean {
  return s.seats.includes(pid) && !s.out.includes(pid);
}
export function activePlayers(s: GameState): string[] {
  return s.seats.filter((p) => !s.out.includes(p));
}
/** Next active player clockwise after `from` (excluding `from`). */
export function nextActive(s: GameState, from: string): string {
  const n = s.seats.length;
  const i = s.seats.indexOf(from);
  for (let k = 1; k <= n; k++) {
    const p = s.seats[(i + k) % n];
    if (p !== from && !s.out.includes(p)) return p;
  }
  return from;
}
export function unbeatenCount(s: GameState): number {
  return s.table.filter((p) => !p.d).length;
}
function tableRanks(s: GameState): Set<string> {
  const r = new Set<string>();
  for (const p of s.table) {
    r.add(rankOf(p.a));
    if (p.d) r.add(rankOf(p.d));
  }
  return r;
}

export function throwers(s: GameState): string[] {
  if (!s.rules.podkidnoy) return [];
  if (s.rules.throwInAll) return activePlayers(s).filter((p) => p !== s.defender);
  return isActive(s, s.attacker) && s.attacker !== s.defender ? [s.attacker] : [];
}

function throwCards(s: GameState, pid: string): CardId[] {
  if (s.phase !== 'defend' && s.phase !== 'take_pending') return [];
  if (!throwers(s).includes(pid)) return [];
  if (s.table.length >= s.limit) return [];
  if (s.phase === 'defend' && unbeatenCount(s) + 1 > s.hands[s.defender].length) return [];
  const ranks = tableRanks(s);
  return s.hands[pid].filter((c) => ranks.has(rankOf(c)));
}

export function eligibleThrowers(s: GameState): string[] {
  return throwers(s).filter((p) => throwCards(s, p).length > 0);
}

function transferTarget(s: GameState): string | null {
  if (!s.rules.perevodnoy || s.phase !== 'defend') return null;
  if (s.table.length === 0 || s.table.some((p) => p.d)) return null;
  if (activePlayers(s).length <= 2) return null;
  const rank = rankOf(s.table[0].a);
  if (s.table.some((p) => rankOf(p.a) !== rank)) return null;
  const next = nextActive(s, s.defender);
  if (next === s.roundStarter || next === s.defender) return null;
  const count = s.table.length + 1;
  if (count > Math.min(ROUND_LIMIT, s.hands[next].length)) return null;
  return next;
}

function transferCards(s: GameState, pid: string): CardId[] {
  if (pid !== s.defender) return [];
  if (!transferTarget(s)) return [];
  const rank = rankOf(s.table[0].a);
  return s.hands[pid].filter((c) => rankOf(c) === rank);
}

export function legalFor(s: GameState, pid: string): Legal {
  const L: Legal = { attack: [], defend: {}, transfer: [], take: false, pass: false };
  if (!isActive(s, pid) || s.phase === 'game_end') return L;
  if (s.phase === 'attack') {
    if (pid === s.attacker) L.attack = [...s.hands[pid]];
    return L;
  }
  L.attack = throwCards(s, pid);
  if (s.phase === 'defend' && pid === s.defender) {
    s.table.forEach((p, i) => {
      if (!p.d) {
        const cs = s.hands[pid].filter((c) => beats(p.a, c, s.trumpSuit));
        if (cs.length) L.defend[i] = cs;
      }
    });
    L.transfer = transferCards(s, pid);
    L.take = unbeatenCount(s) > 0;
  }
  const allBeaten = unbeatenCount(s) === 0;
  if ((s.phase === 'take_pending' || (s.phase === 'defend' && allBeaten)) && eligibleThrowers(s).includes(pid) && !s.passed.includes(pid))
    L.pass = true;
  return L;
}

/** Players the game is currently waiting for (timer applies to them). */
export function awaited(s: GameState): string[] {
  switch (s.phase) {
    case 'attack':
      return [s.attacker];
    case 'defend':
      if (unbeatenCount(s) > 0) return [s.defender];
      return eligibleThrowers(s).filter((p) => !s.passed.includes(p));
    case 'take_pending':
      return eligibleThrowers(s).filter((p) => !s.passed.includes(p));
    default:
      return [];
  }
}

function cheapest(hand: CardId[], trump: Suit): CardId {
  return [...hand].sort((a, b) => cardCost(a, trump) - cardCost(b, trump))[0];
}

/** Action applied on timeout / for absent players. */
export function defaultAction(s: GameState, pid: string): GameAction | null {
  if (!awaited(s).includes(pid)) return null;
  if (s.phase === 'attack') return { type: 'attack', card: cheapest(s.hands[pid], s.trumpSuit) };
  if (s.phase === 'defend' && pid === s.defender) return { type: 'take' };
  return { type: 'pass' };
}

// ---------- creation ----------

export function createGame(rules: Rules, seats: string[], rng: Rng): GameState {
  const err = validateRules(rules);
  if (err) throw new RuleError(err);
  if (seats.length < 2 || seats.length > 6) throw new RuleError('PLAYERS_COUNT');
  if (seats.length > maxPlayersForDeck(rules.deckSize) || seats.length > rules.maxPlayers) throw new RuleError('PLAYERS_COUNT');
  if (new Set(seats).size !== seats.length) throw new RuleError('PLAYERS_DUP');

  const deck = shuffle(makeDeck(rules.deckSize), rng);
  const trumpCard = deck[deck.length - 1];
  const trumpSuit = suitOf(trumpCard);
  const hands: Record<string, CardId[]> = {};
  for (const p of seats) hands[p] = [];
  for (let k = 0; k < HAND_SIZE; k++) for (const p of seats) hands[p].push(deck.shift()!);

  // first attacker: lowest trump in hands; otherwise random
  let attacker: string | null = null;
  let best = Infinity;
  for (const p of seats)
    for (const c of hands[p])
      if (suitOf(c) === trumpSuit && rankValue(c) < best) {
        best = rankValue(c);
        attacker = p;
      }
  if (!attacker) attacker = seats[Math.floor(rng() * seats.length)];

  const s: GameState = {
    rules: { ...rules },
    seats: [...seats],
    hands,
    deck,
    discard: [],
    trumpSuit,
    trumpCard,
    table: [],
    phase: 'attack',
    attacker,
    defender: '',
    roundStarter: attacker,
    limit: FIRST_ROUND_LIMIT,
    passed: [],
    out: [],
    places: {},
    loser: null,
    draw: false,
    round: 1,
    transfers: 0,
  };
  s.defender = nextActive(s, attacker);
  return s;
}

// ---------- reducer ----------

function removeCard(hand: CardId[], card: CardId) {
  const i = hand.indexOf(card);
  if (i < 0) throw new RuleError('CARD_NOT_IN_HAND');
  hand.splice(i, 1);
}

export interface ApplyResult {
  state: GameState;
  events: GameEvent[];
}

/** Validates and applies an action. Throws RuleError on illegal action. Input state is not mutated. */
export function applyAction(input: GameState, pid: string, action: GameAction): ApplyResult {
  const s: GameState = structuredClone(input);
  const events: GameEvent[] = [];
  if (s.phase === 'game_end') throw new RuleError('GAME_OVER');
  if (!isActive(s, pid)) throw new RuleError('NOT_A_PLAYER');
  if (!action || typeof action !== 'object') throw new RuleError('BAD_ACTION');
  const legal = legalFor(s, pid);

  switch (action.type) {
    case 'attack': {
      if (!legal.attack.includes(action.card)) throw new RuleError(s.phase === 'attack' && pid !== s.attacker ? 'NOT_YOUR_TURN' : 'ILLEGAL_CARD');
      removeCard(s.hands[pid], action.card);
      const throwIn = s.phase !== 'attack';
      if (s.phase === 'attack') {
        s.phase = 'defend';
        s.limit = Math.min(s.round === 1 ? FIRST_ROUND_LIMIT : ROUND_LIMIT, s.hands[s.defender].length);
        s.passed = [];
      }
      s.table.push({ a: action.card, d: null, by: pid });
      events.push({ type: 'attack', by: pid, card: action.card, throwIn });
      break;
    }
    case 'defend': {
      const t = action.target;
      if (s.phase !== 'defend' || pid !== s.defender) throw new RuleError('NOT_YOUR_TURN');
      if (typeof t !== 'number' || !legal.defend[t]?.includes(action.card)) throw new RuleError('ILLEGAL_CARD');
      removeCard(s.hands[pid], action.card);
      s.table[t].d = action.card;
      s.passed = [];
      events.push({ type: 'defend', by: pid, card: action.card, target: t });
      break;
    }
    case 'transfer': {
      if (!legal.transfer.includes(action.card)) throw new RuleError('TRANSFER_NOT_ALLOWED');
      const to = transferTarget(s)!;
      removeCard(s.hands[pid], action.card);
      s.table.push({ a: action.card, d: null, by: pid });
      s.attacker = pid;
      s.defender = to;
      s.limit = Math.min(ROUND_LIMIT, s.hands[to].length);
      s.passed = [];
      s.transfers++;
      events.push({ type: 'transfer', by: pid, card: action.card, to });
      break;
    }
    case 'take': {
      if (!legal.take) throw new RuleError('TAKE_NOT_ALLOWED');
      events.push({ type: 'take_declared', by: pid });
      s.phase = 'take_pending';
      s.passed = [];
      break;
    }
    case 'pass': {
      if (!legal.pass) throw new RuleError('PASS_NOT_ALLOWED');
      s.passed.push(pid);
      events.push({ type: 'pass', by: pid });
      break;
    }
    default:
      throw new RuleError('BAD_ACTION');
  }

  resolveIfDone(s, events);
  return { state: s, events };
}

function resolveIfDone(s: GameState, events: GameEvent[]) {
  if (s.phase === 'defend' && s.table.length > 0 && unbeatenCount(s) === 0) {
    if (eligibleThrowers(s).filter((p) => !s.passed.includes(p)).length === 0) endRound(s, false, events);
  } else if (s.phase === 'take_pending') {
    if (eligibleThrowers(s).filter((p) => !s.passed.includes(p)).length === 0) endRound(s, true, events);
  }
}

function endRound(s: GameState, taken: boolean, events: GameEvent[]) {
  const cards = s.table.flatMap((p) => (p.d ? [p.a, p.d] : [p.a]));
  const defender = s.defender;
  if (taken) {
    s.hands[defender].push(...cards);
    events.push({ type: 'taken', defender, cards: cards.length });
  } else {
    s.discard.push(...cards);
    events.push({ type: 'bito', defender, cards: cards.length });
  }
  s.table = [];
  s.passed = [];

  // draw: round starter, then clockwise, final defender last
  const order: string[] = [];
  const n = s.seats.length;
  const start = s.seats.indexOf(s.roundStarter);
  for (let k = 0; k < n; k++) {
    const p = s.seats[(start + k) % n];
    if (p !== defender && !s.out.includes(p)) order.push(p);
  }
  order.push(defender);
  for (const p of order) while (s.hands[p].length < HAND_SIZE && s.deck.length > 0) s.hands[p].push(s.deck.shift()!);

  // exits
  if (s.deck.length === 0) {
    const exiting = activePlayers(s).filter((p) => s.hands[p].length === 0);
    if (exiting.length) {
      const place = s.out.length + 1;
      for (const p of exiting) {
        s.out.push(p);
        s.places[p] = place;
      }
      events.push({ type: 'out', players: exiting });
    }
  }

  const remaining = activePlayers(s);
  if (remaining.length <= 1) {
    s.phase = 'game_end';
    s.loser = remaining[0] ?? null;
    s.draw = remaining.length === 0;
    if (s.loser) s.places[s.loser] = s.seats.length;
    events.push({ type: 'game_end', loser: s.loser, draw: s.draw });
    return;
  }

  let attacker: string;
  if (!taken && !s.out.includes(defender)) attacker = defender;
  else attacker = nextActive(s, defender);
  s.attacker = attacker;
  s.defender = nextActive(s, attacker);
  s.roundStarter = attacker;
  s.phase = 'attack';
  s.round++;
  s.transfers = 0;
  s.limit = ROUND_LIMIT;
  events.push({ type: 'round', attacker, defender: s.defender });
}

/** Apply default actions for everyone currently awaited (turn timer expired). */
export function applyTimeout(input: GameState): ApplyResult {
  let s = input;
  const events: GameEvent[] = [];
  for (const pid of awaited(input)) {
    const a = defaultAction(s, pid);
    if (!a) continue;
    const r = applyAction(s, pid, a);
    s = r.state;
    events.push(...r.events);
  }
  return { state: s, events };
}

export function totalCards(s: GameState): number {
  return (
    s.deck.length + s.discard.length + s.table.reduce((n, p) => n + (p.d ? 2 : 1), 0) + Object.values(s.hands).reduce((n, h) => n + h.length, 0)
  );
}
