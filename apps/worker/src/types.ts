import type { AvatarChoice, BotProfile, ChatMessage, GameState, ResultsView, RoomMode, RoomStatus, Rules } from '@durak/shared';

export interface SessionUser {
  uid: string;
  name: string;
  photo: string | null;
}

export interface Member {
  id: string;
  name: string;
  photoUrl: string | null;
  avatar: AvatarChoice;
  isBot: boolean;
  botProfile: BotProfile | null;
  ready: boolean;
  left: boolean;
  disconnectedAt: number | null;
}

export type JobKind = 'timeout' | 'bot' | 'auto' | 'close' | 'purge';
export interface Job {
  at: number;
  kind: JobKind;
  pid?: string;
  version: number;
}

/** Full authoritative room record. Persisted in Durable Object SQLite; NEVER sent to clients as-is. */
export interface RoomData {
  id: string;
  code: string;
  mode: RoomMode;
  status: RoomStatus;
  version: number;
  hostId: string;
  /** secret half of the invite token (`<roomId>-<secret>`) */
  inviteSecret: string;
  rules: Rules;
  members: Member[];
  game: GameState | null;
  deadline: number | null;
  results: ResultsView | null;
  gamesPlayed: number;
  durakCount: Record<string, number>;
  recentActions: string[];
  createdAt: number;
  updatedAt: number;
  emptySince: number | null;
  job: Job | null;
}

export interface StoredEvent {
  actionId: string;
  userId: string | null;
  type: string;
  payload: unknown;
  version: number;
}

/** A connected client (WebSocket) as seen by the room core. */
export interface Conn {
  id: string;
  user: SessionUser;
  send(ev: string, payload: unknown): void;
  close(code: number, reason: string): void;
}

/** Platform services the core needs. All storage calls are synchronous (DO SQLite). */
export interface CoreDeps {
  now(): number;
  /** game RNG (crypto in production) */
  rng(): number;
  randomHex(bytes: number): string;
  conns(): Conn[];
  /** Persist snapshot (+ event when given) atomically. Throws on failure. */
  persist(d: RoomData, ev: StoredEvent | null): void;
  setAlarm(at: number | null): void;
  addChat(m: Omit<ChatMessage, 'id'>): ChatMessage;
  chatHistory(limit: number): ChatMessage[];
  deleteChat(): void;
  deleteAll(): void;
}

export interface CoreOptions {
  botDelayMs: [number, number];
  absentAutoMs: number;
  roomCloseMs: number;
  closedPurgeMs: number;
}
