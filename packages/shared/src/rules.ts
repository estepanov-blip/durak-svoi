import type { DeckSize } from './cards.js';

export type TurnSeconds = 0 | 15 | 30 | 60;

export interface Rules {
  deckSize: DeckSize;
  /** Table capacity, 2..6 (24-card deck: max 4). */
  maxPlayers: number;
  /** Подкидной: allow throwing in cards of ranks on the table. */
  podkidnoy: boolean;
  /** Переводной: allow transferring the attack. */
  perevodnoy: boolean;
  /** «Подкидывают все»: every active non-defender may throw in (only meaningful with podkidnoy). */
  throwInAll: boolean;
  /** 0 = no limit. */
  turnSeconds: TurnSeconds;
}

export const HAND_SIZE = 6;
/** Max attack cards in the first round. Working default per SPEC (not separately confirmed). */
export const FIRST_ROUND_LIMIT = 6;
export const ROUND_LIMIT = 6;

export const DEFAULT_RULES: Rules = {
  deckSize: 36,
  maxPlayers: 4,
  podkidnoy: true,
  perevodnoy: false,
  throwInAll: true,
  turnSeconds: 30,
};

export function maxPlayersForDeck(deckSize: DeckSize): number {
  return deckSize === 24 ? 4 : 6;
}

/** Returns an error code or null when rules are valid. */
export function validateRules(r: unknown): string | null {
  if (!r || typeof r !== 'object') return 'RULES_INVALID';
  const x = r as Record<string, unknown>;
  if (![24, 36, 52].includes(x.deckSize as number)) return 'RULES_DECK';
  if (typeof x.maxPlayers !== 'number' || !Number.isInteger(x.maxPlayers) || x.maxPlayers < 2 || x.maxPlayers > 6)
    return 'RULES_PLAYERS';
  if (x.maxPlayers > maxPlayersForDeck(x.deckSize as DeckSize)) return 'RULES_DECK_PLAYERS';
  for (const k of ['podkidnoy', 'perevodnoy', 'throwInAll'] as const) if (typeof x[k] !== 'boolean') return 'RULES_FLAGS';
  if (![0, 15, 30, 60].includes(x.turnSeconds as number)) return 'RULES_TIMER';
  return null;
}

export function sanitizeRules(r: Rules): Rules {
  return {
    deckSize: r.deckSize,
    maxPlayers: r.maxPlayers,
    podkidnoy: r.podkidnoy,
    perevodnoy: r.perevodnoy,
    throwInAll: r.throwInAll,
    turnSeconds: r.turnSeconds,
  };
}
