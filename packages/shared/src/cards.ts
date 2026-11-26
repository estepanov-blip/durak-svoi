export const SUITS = ['S', 'C', 'D', 'H'] as const;
export type Suit = (typeof SUITS)[number];
export const RANKS = ['2', '3', '4', '5', '6', '7', '8', '9', '10', 'J', 'Q', 'K', 'A'] as const;
export type Rank = (typeof RANKS)[number];
/** Card id, e.g. "10H", "AS", "QD". */
export type CardId = string;
export type DeckSize = 24 | 36 | 52;

export const SUIT_SYMBOL: Record<Suit, string> = { S: '♠', C: '♣', D: '♦', H: '♥' };
export const SUIT_NAME_RU: Record<Suit, string> = { S: 'пики', C: 'трефы', D: 'бубны', H: 'червы' };

export function suitOf(card: CardId): Suit {
  return card.slice(-1) as Suit;
}
export function rankOf(card: CardId): Rank {
  return card.slice(0, -1) as Rank;
}
/** 2..14 */
export function rankValue(card: CardId): number {
  return RANKS.indexOf(rankOf(card)) + 2;
}
export function isValidCard(card: unknown): card is CardId {
  if (typeof card !== 'string') return false;
  const s = card.slice(-1);
  const r = card.slice(0, -1);
  return (SUITS as readonly string[]).includes(s) && (RANKS as readonly string[]).includes(r);
}

export function minRankFor(deckSize: DeckSize): number {
  return deckSize === 24 ? 9 : deckSize === 36 ? 6 : 2;
}

export function makeDeck(deckSize: DeckSize): CardId[] {
  const min = minRankFor(deckSize);
  const out: CardId[] = [];
  for (const s of SUITS) for (const r of RANKS) {
    const c = r + s;
    if (rankValue(c) >= min) out.push(c);
  }
  return out;
}

/** Does `defense` beat `attack` given trump suit? */
export function beats(attack: CardId, defense: CardId, trump: Suit): boolean {
  const sa = suitOf(attack);
  const sd = suitOf(defense);
  if (sa === sd) return rankValue(defense) > rankValue(attack);
  return sd === trump && sa !== trump;
}

/** Ordering for "cheapness": non-trumps by rank, then trumps by rank. */
export function cardCost(card: CardId, trump: Suit): number {
  return rankValue(card) + (suitOf(card) === trump ? 100 : 0);
}

export function sortHand(hand: CardId[], trump: Suit): CardId[] {
  const suitOrder: Record<Suit, number> = { S: 0, C: 1, D: 2, H: 3 };
  return [...hand].sort((a, b) => {
    const ta = suitOf(a) === trump ? 1 : 0;
    const tb = suitOf(b) === trump ? 1 : 0;
    if (ta !== tb) return ta - tb;
    if (suitOf(a) !== suitOf(b)) return suitOrder[suitOf(a)] - suitOrder[suitOf(b)];
    return rankValue(a) - rankValue(b);
  });
}
