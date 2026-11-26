/**
 * Bot decision making. Bots receive ONLY their personal GameView (own hand + public state),
 * the same object a human client gets, so they cannot see the deck or other hands.
 * Profiles are heuristics, not bonuses — every returned action is taken from `view.legal`.
 */
import { CardId, beats, cardCost, rankValue, suitOf } from './cards.js';
import type { GameAction } from './engine.js';
import type { GameView } from './view.js';

export type BotProfile = 'masha' | 'meglin' | 'matthew';

interface Tuning {
  /** max rank (2..14) of non-trump cards the bot throws in during defense */
  throwMaxRank: number;
  /** throws trumps once the deck is empty */
  throwTrumpsLate: boolean;
  /** max rank of trump the bot will spend while the deck still has more than `trumpSaveDeck` cards */
  trumpSpendMax: number;
  trumpSaveDeck: number;
  /** transfers even with a trump card */
  transferWithTrump: boolean;
}

export const BOT_TUNING: Record<BotProfile, Tuning> = {
  // Маша — сбалансированная
  masha: { throwMaxRank: 11, throwTrumpsLate: true, trumpSpendMax: 14, trumpSaveDeck: 99, transferWithTrump: false },
  // Меглин — экономит козыри
  meglin: { throwMaxRank: 9, throwTrumpsLate: false, trumpSpendMax: 10, trumpSaveDeck: 6, transferWithTrump: false },
  // Мэттью — чаще подкидывает
  matthew: { throwMaxRank: 14, throwTrumpsLate: true, trumpSpendMax: 14, trumpSaveDeck: 99, transferWithTrump: true },
};

/** Greedy plan: beat each unbeaten card with the cheapest card that beats it. Returns null if impossible. */
export function planDefense(view: GameView): { target: number; card: CardId }[] | null {
  const trump = view.trumpSuit;
  const hand = [...view.hand];
  const targets = view.table
    .map((p, i) => ({ p, i }))
    .filter((x) => !x.p.d)
    // beat the most expensive attack card first so cheap answers stay for cheap attacks
    .sort((a, b) => cardCost(b.p.a, trump) - cardCost(a.p.a, trump));
  const plan: { target: number; card: CardId }[] = [];
  for (const { p, i } of targets) {
    const options = hand.filter((c) => beats(p.a, c, trump)).sort((a, b) => cardCost(a, trump) - cardCost(b, trump));
    if (!options.length) return null;
    plan.push({ target: i, card: options[0] });
    hand.splice(hand.indexOf(options[0]), 1);
  }
  return plan;
}

export function chooseBotAction(view: GameView, profile: BotProfile): GameAction | null {
  const L = view.legal;
  const me = view.me;
  if (!L || !me || view.phase === 'game_end') return null;
  if (!view.awaited.includes(me)) return null;
  const t = BOT_TUNING[profile];
  const trump = view.trumpSuit;
  const byCost = (a: CardId, b: CardId) => cardCost(a, trump) - cardCost(b, trump);

  // Lead an attack with the cheapest card; prefer ranks we hold several of (balanced).
  if (view.phase === 'attack' && L.attack.length) {
    const cards = [...L.attack].sort(byCost);
    if (profile !== 'meglin') {
      const nonTrump = cards.filter((c) => suitOf(c) !== trump);
      const counts = new Map<number, number>();
      for (const c of nonTrump) counts.set(rankValue(c), (counts.get(rankValue(c)) ?? 0) + 1);
      const pair = nonTrump.find((c) => (counts.get(rankValue(c)) ?? 0) >= 2 && rankValue(c) <= 10);
      if (pair) return { type: 'attack', card: pair };
    }
    return { type: 'attack', card: cards[0] };
  }

  // Defender
  if (view.phase === 'defend' && view.defender === me && view.unbeaten > 0) {
    const plan = planDefense(view);
    // transfer if allowed and profitable
    if (L.transfer.length) {
      const tr = [...L.transfer].sort(byCost);
      const nonTrump = tr.filter((c) => suitOf(c) !== trump);
      const pick = nonTrump[0] ?? (t.transferWithTrump || !plan ? tr[0] : undefined);
      const planCost = plan ? plan.reduce((n, x) => n + cardCost(x.card, trump), 0) : Infinity;
      if (pick && (!plan || planCost > cardCost(pick, trump) || profile === 'matthew')) return { type: 'transfer', card: pick };
    }
    if (!plan) return L.take ? { type: 'take' } : null;
    const step = plan[0];
    // Meglin: avoid spending high trumps early
    if (
      suitOf(step.card) === trump &&
      rankValue(step.card) > t.trumpSpendMax &&
      view.deckCount > t.trumpSaveDeck &&
      L.take
    )
      return { type: 'take' };
    if (L.defend[step.target]?.includes(step.card)) return { type: 'defend', target: step.target, card: step.card };
    return L.take ? { type: 'take' } : null;
  }

  // Thrower (all beaten, or defender is taking)
  if (L.attack.length) {
    const taking = view.phase === 'take_pending';
    const late = view.deckCount === 0;
    const useful = [...L.attack].sort(byCost).filter((c) => {
      const isTrump = suitOf(c) === trump;
      if (isTrump) return late && t.throwTrumpsLate;
      if (taking) return rankValue(c) <= Math.max(t.throwMaxRank, 12);
      return rankValue(c) <= t.throwMaxRank || late;
    });
    if (useful.length) return { type: 'attack', card: useful[0] };
  }
  if (L.pass) return { type: 'pass' };
  return null;
}

/** Fixed set of bot reactions (character emotion index 1/2 + short line). Not actions. */
export const BOT_LINES: Record<BotProfile, { win: string[]; take: string[]; tease: string[] }> = {
  masha: {
    win: ['Хозяйка стола 😉', 'Ну что, кто дурак?'],
    take: ['Ой, всё…', 'Это временно!'],
    tease: ['Забирай, милый 💋', 'Не грусти!'],
  },
  meglin: {
    win: ['Метод и интуиция.', 'Так и думал.'],
    take: ['Хм. Ладно.', 'Запомню.'],
    tease: ['Бери, бери.', 'Предсказуемо.'],
  },
  matthew: {
    win: ['Alright, alright, alright!', 'Риск — дело благородное 😎'],
    take: ['Это часть плана.', 'Ха! Ничего.'],
    tease: ['Подкидываю ещё!', 'Держи, друг!'],
  },
};
