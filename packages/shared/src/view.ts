import type { CardId, Suit } from './cards.js';
import { GameState, Legal, Phase, TablePair, awaited, legalFor, unbeatenCount } from './engine.js';
import type { Rules } from './rules.js';

export interface SeatView {
  id: string;
  cards: number;
  out: boolean;
  place: number | null;
}

/** Personal, sanitized view of a game. Never contains other hands or the deck order. */
export interface GameView {
  me: string | null;
  rules: Rules;
  phase: Phase;
  seats: SeatView[];
  hand: CardId[];
  table: TablePair[];
  trumpSuit: Suit;
  trumpCard: CardId;
  deckCount: number;
  discardCount: number;
  attacker: string;
  defender: string;
  roundStarter: string;
  limit: number;
  unbeaten: number;
  passed: string[];
  awaited: string[];
  legal: Legal | null;
  loser: string | null;
  draw: boolean;
  round: number;
}

export function viewFor(s: GameState, pid: string | null): GameView {
  const isPlayer = !!pid && s.seats.includes(pid);
  return {
    me: isPlayer ? pid : null,
    rules: { ...s.rules },
    phase: s.phase,
    seats: s.seats.map((id) => ({ id, cards: s.hands[id].length, out: s.out.includes(id), place: s.places[id] ?? null })),
    hand: isPlayer ? [...s.hands[pid!]] : [],
    table: s.table.map((p) => ({ ...p })),
    trumpSuit: s.trumpSuit,
    trumpCard: s.trumpCard,
    deckCount: s.deck.length,
    discardCount: s.discard.length,
    attacker: s.attacker,
    defender: s.defender,
    roundStarter: s.roundStarter,
    limit: s.limit,
    unbeaten: unbeatenCount(s),
    passed: [...s.passed],
    awaited: awaited(s),
    legal: isPlayer ? legalFor(s, pid!) : null,
    loser: s.loser,
    draw: s.draw,
    round: s.round,
  };
}
