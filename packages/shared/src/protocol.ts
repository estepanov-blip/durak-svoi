import type { BotProfile } from './bot.js';
import type { GameAction } from './engine.js';
import type { Rules } from './rules.js';
import type { GameView } from './view.js';

export type RoomMode = 'practice' | 'friends';
export type RoomStatus = 'lobby' | 'playing' | 'results' | 'closed';
export type CharacterId = BotProfile;
/** 'tg' = Telegram photo (if any), else a character id */
export type AvatarChoice = 'tg' | CharacterId;

export const CHARACTERS: { id: CharacterId; name: string; tagline: string; emotions: [string, string, string] }[] = [
  { id: 'masha', name: 'Маша', tagline: 'Хозяйка стола', emotions: ['neutral', 'laugh', 'kiss'] },
  { id: 'meglin', name: 'Меглин', tagline: 'Метод и интуиция', emotions: ['neutral', 'hair', 'smoke'] },
  { id: 'matthew', name: 'Мэттью', tagline: 'Риск и харизма', emotions: ['neutral', 'laugh', 'smoke'] },
];

export interface MemberView {
  id: string;
  name: string;
  avatar: AvatarChoice;
  photoUrl: string | null;
  isBot: boolean;
  botProfile: BotProfile | null;
  ready: boolean;
  connected: boolean;
  isHost: boolean;
  left: boolean;
}

export interface ResultsView {
  loser: string | null;
  draw: boolean;
  places: Record<string, number>;
  gamesPlayed: number;
  /** durak counts per member across games in this room */
  durakCount: Record<string, number>;
}

export interface RoomSnapshot {
  roomId: string;
  code: string;
  mode: RoomMode;
  status: RoomStatus;
  version: number;
  hostId: string;
  inviteToken: string | null;
  rules: Rules;
  members: MemberView[];
  game: GameView | null;
  /** epoch ms when the current turn auto-resolves; null = no timer */
  deadline: number | null;
  serverNow: number;
  results: ResultsView | null;
}

export interface ChatMessage {
  id: number;
  roomId: string;
  userId: string;
  name: string;
  text: string;
  ts: number;
}

export type ReactionKind = 'emoji' | 'emotion';
export interface Reaction {
  roomId: string;
  from: string;
  kind: ReactionKind;
  /** emoji char, or emotion index 1|2 for characters */
  value: string;
  text?: string;
  isBot: boolean;
  ts: number;
}

export const QUICK_EMOJI = ['😂', '😎', '😡', '👍', '🔥', '🤡', '😱', '💋'];

export interface Ack<T = unknown> {
  ok: boolean;
  error?: string;
  data?: T;
  duplicate?: boolean;
  version?: number;
}

/** Every mutating command carries actionId + expectedVersion. */
export interface Cmd {
  roomId: string;
  actionId: string;
  expectedVersion: number;
}

export interface ClientToServer {
  'room:create': (p: { actionId: string; mode: RoomMode; rules: Rules; bots?: BotProfile[]; avatar?: AvatarChoice }, ack: (a: Ack<{ roomId: string }>) => void) => void;
  'room:join': (p: { inviteToken: string; avatar?: AvatarChoice }, ack: (a: Ack<{ roomId: string }>) => void) => void;
  'room:resume': (p: { roomId: string }, ack: (a: Ack<RoomSnapshot>) => void) => void;
  'room:ready': (p: Cmd & { ready: boolean }, ack: (a: Ack) => void) => void;
  'room:settings': (p: Cmd & { rules: Rules }, ack: (a: Ack) => void) => void;
  'room:avatar': (p: Cmd & { avatar: AvatarChoice }, ack: (a: Ack) => void) => void;
  'room:addBot': (p: Cmd & { profile: BotProfile }, ack: (a: Ack) => void) => void;
  'room:removeBot': (p: Cmd & { botId: string }, ack: (a: Ack) => void) => void;
  'room:start': (p: Cmd, ack: (a: Ack) => void) => void;
  'room:rematch': (p: Cmd, ack: (a: Ack) => void) => void;
  'room:leave': (p: Cmd, ack: (a: Ack) => void) => void;
  'game:attack': (p: Cmd & { card: string }, ack: (a: Ack) => void) => void;
  'game:defend': (p: Cmd & { card: string; target: number }, ack: (a: Ack) => void) => void;
  'game:transfer': (p: Cmd & { card: string }, ack: (a: Ack) => void) => void;
  'game:pass': (p: Cmd, ack: (a: Ack) => void) => void;
  'game:take': (p: Cmd, ack: (a: Ack) => void) => void;
  'chat:send': (p: { roomId: string; actionId: string; text: string }, ack: (a: Ack<ChatMessage>) => void) => void;
  'chat:history': (p: { roomId: string }, ack: (a: Ack<ChatMessage[]>) => void) => void;
  'chat:react': (p: { roomId: string; kind: ReactionKind; value: string }, ack: (a: Ack) => void) => void;
  'state:sync': (p: { roomId: string }, ack: (a: Ack<RoomSnapshot>) => void) => void;
}

export interface ServerToClient {
  'state:sync': (s: RoomSnapshot) => void;
  'chat:message': (m: ChatMessage) => void;
  'room:reaction': (r: Reaction) => void;
  'game:events': (e: { roomId: string; version: number; events: unknown[] }) => void;
  'room:closed': (e: { roomId: string; reason: string }) => void;
}

export type GameCommandName = 'game:attack' | 'game:defend' | 'game:transfer' | 'game:pass' | 'game:take';
export function commandToAction(name: GameCommandName, p: { card?: string; target?: number }): GameAction {
  switch (name) {
    case 'game:attack':
      return { type: 'attack', card: String(p.card) };
    case 'game:defend':
      return { type: 'defend', card: String(p.card), target: Number(p.target) };
    case 'game:transfer':
      return { type: 'transfer', card: String(p.card) };
    case 'game:pass':
      return { type: 'pass' };
    case 'game:take':
      return { type: 'take' };
  }
}

export const CHAT_MAX_LEN = 500;
export const CHAT_RATE = { count: 5, windowMs: 10_000 };

export const ERROR_TEXT_RU: Record<string, string> = {
  VERSION_MISMATCH: 'Состояние стола обновилось — повторите действие',
  NOT_YOUR_TURN: 'Сейчас не ваш ход',
  ILLEGAL_CARD: 'Этой картой так сходить нельзя',
  TRANSFER_NOT_ALLOWED: 'Перевод сейчас невозможен',
  TAKE_NOT_ALLOWED: 'Взять сейчас нельзя',
  PASS_NOT_ALLOWED: 'Пас сейчас невозможен',
  ROOM_NOT_FOUND: 'Стол не найден или закрыт',
  INVITE_INVALID: 'Ссылка-приглашение недействительна или устарела',
  ROOM_FULL: 'Стол заполнен',
  NOT_MEMBER: 'Вы не участник этого стола',
  NOT_HOST: 'Только хост может это сделать',
  GAME_IN_PROGRESS: 'Партия уже идёт',
  NOT_ENOUGH_PLAYERS: 'Нужно минимум два готовых игрока',
  NOT_ALL_READY: 'Не все игроки готовы',
  RATE_LIMIT: 'Слишком часто — подождите немного',
  CHAT_EMPTY: 'Пустое сообщение',
  CHAT_TOO_LONG: 'Сообщение длиннее 500 символов',
  RULES_DECK_PLAYERS: 'Колода 24 карты — максимум 4 игрока',
  CAPACITY_BELOW_MEMBERS: 'За столом уже больше участников',
  UNAUTHORIZED: 'Требуется авторизация',
  CHAT_DISABLED: 'В практике чат недоступен',
  TELEGRAM_NOT_CONFIGURED: 'Сервер не настроен: не задан секрет TELEGRAM_BOT_TOKEN в Cloudflare',
  SESSION_SECRET_NOT_CONFIGURED: 'Сервер не настроен: секрет SESSION_SECRET не задан или короче 32 символов',
  INITDATA_BAD_HASH: 'Токен бота в Cloudflare не совпадает с ботом, через которого открыто приложение',
  INITDATA_EXPIRED: 'Сессия Telegram устарела — перезапустите приложение',
};
