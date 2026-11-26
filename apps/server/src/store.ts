import pg from 'pg';
import type { ChatMessage } from '@durak/shared';
import type { RoomData } from './types.js';

export interface StoredEvent {
  actionId: string;
  userId: string | null;
  type: string;
  payload: unknown;
  version: number;
}

export interface Store {
  init(): Promise<void>;
  ping(): Promise<boolean>;
  upsertUser(u: { id: string; tgId: number | null; name: string; photoUrl: string | null }): Promise<void>;
  /** Transactionally writes the room snapshot and the event that produced it. */
  saveRoom(room: RoomData, event: StoredEvent): Promise<void>;
  loadActiveRooms(maxAgeMs: number): Promise<RoomData[]>;
  addChat(m: Omit<ChatMessage, 'id'>): Promise<ChatMessage>;
  chatHistory(roomId: string, limit: number): Promise<ChatMessage[]>;
  deleteChat(roomId: string): Promise<void>;
  purge(chatTtlMs: number, closedRoomTtlMs: number): Promise<void>;
  close(): Promise<void>;
}

export const MIGRATIONS: { id: number; sql: string }[] = [
  {
    id: 1,
    sql: `
CREATE TABLE IF NOT EXISTS users (
  id text PRIMARY KEY,
  tg_id bigint,
  name text NOT NULL,
  photo_url text,
  created_at timestamptz NOT NULL DEFAULT now(),
  last_seen timestamptz NOT NULL DEFAULT now()
);
CREATE TABLE IF NOT EXISTS rooms (
  id text PRIMARY KEY,
  invite_token text UNIQUE NOT NULL,
  mode text NOT NULL,
  status text NOT NULL,
  host_id text NOT NULL,
  version integer NOT NULL,
  data jsonb NOT NULL,
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX IF NOT EXISTS rooms_status_updated ON rooms(status, updated_at);
CREATE TABLE IF NOT EXISTS room_events (
  id bigserial PRIMARY KEY,
  room_id text NOT NULL REFERENCES rooms(id) ON DELETE CASCADE,
  version integer NOT NULL,
  action_id text NOT NULL,
  user_id text,
  type text NOT NULL,
  payload jsonb,
  created_at timestamptz NOT NULL DEFAULT now(),
  UNIQUE (room_id, action_id)
);
CREATE TABLE IF NOT EXISTS chat_messages (
  id bigserial PRIMARY KEY,
  room_id text NOT NULL REFERENCES rooms(id) ON DELETE CASCADE,
  user_id text NOT NULL,
  name text NOT NULL,
  text text NOT NULL,
  created_at timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX IF NOT EXISTS chat_room_id ON chat_messages(room_id, id);
`,
  },
];

export async function migrate(pool: pg.Pool): Promise<number[]> {
  const client = await pool.connect();
  const applied: number[] = [];
  try {
    await client.query('SELECT pg_advisory_lock(424242)');
    await client.query('CREATE TABLE IF NOT EXISTS schema_migrations (id integer PRIMARY KEY, applied_at timestamptz NOT NULL DEFAULT now())');
    const { rows } = await client.query('SELECT id FROM schema_migrations');
    const done = new Set(rows.map((r) => r.id));
    for (const m of MIGRATIONS) {
      if (done.has(m.id)) continue;
      await client.query('BEGIN');
      try {
        await client.query(m.sql);
        await client.query('INSERT INTO schema_migrations(id) VALUES ($1)', [m.id]);
        await client.query('COMMIT');
        applied.push(m.id);
      } catch (e) {
        await client.query('ROLLBACK');
        throw e;
      }
    }
  } finally {
    await client.query('SELECT pg_advisory_unlock(424242)').catch(() => {});
    client.release();
  }
  return applied;
}

export class PgStore implements Store {
  pool: pg.Pool;
  constructor(url: string) {
    this.pool = new pg.Pool({ connectionString: url, max: 10 });
  }
  async init() {
    await migrate(this.pool);
  }
  async ping() {
    try {
      await this.pool.query('SELECT 1');
      return true;
    } catch {
      return false;
    }
  }
  async upsertUser(u: { id: string; tgId: number | null; name: string; photoUrl: string | null }) {
    await this.pool.query(
      `INSERT INTO users(id, tg_id, name, photo_url) VALUES ($1,$2,$3,$4)
       ON CONFLICT (id) DO UPDATE SET name = EXCLUDED.name, photo_url = EXCLUDED.photo_url, last_seen = now()`,
      [u.id, u.tgId, u.name, u.photoUrl],
    );
  }
  async saveRoom(room: RoomData, ev: StoredEvent) {
    const c = await this.pool.connect();
    try {
      await c.query('BEGIN');
      await c.query(
        `INSERT INTO rooms(id, invite_token, mode, status, host_id, version, data, updated_at)
         VALUES ($1,$2,$3,$4,$5,$6,$7, now())
         ON CONFLICT (id) DO UPDATE SET status=EXCLUDED.status, host_id=EXCLUDED.host_id, version=EXCLUDED.version, data=EXCLUDED.data, updated_at=now()`,
        [room.id, room.inviteToken, room.mode, room.status, room.hostId, room.version, JSON.stringify(room)],
      );
      await c.query(
        `INSERT INTO room_events(room_id, version, action_id, user_id, type, payload) VALUES ($1,$2,$3,$4,$5,$6)`,
        [room.id, ev.version, ev.actionId, ev.userId, ev.type, ev.payload === undefined ? null : JSON.stringify(ev.payload)],
      );
      await c.query('COMMIT');
    } catch (e) {
      await c.query('ROLLBACK').catch(() => {});
      throw e;
    } finally {
      c.release();
    }
  }
  async loadActiveRooms(maxAgeMs: number) {
    const { rows } = await this.pool.query(
      `SELECT data FROM rooms WHERE status <> 'closed' AND updated_at > now() - ($1::bigint * interval '1 millisecond')`,
      [maxAgeMs],
    );
    return rows.map((r) => r.data as RoomData);
  }
  async addChat(m: Omit<ChatMessage, 'id'>) {
    const { rows } = await this.pool.query(
      `INSERT INTO chat_messages(room_id, user_id, name, text, created_at) VALUES ($1,$2,$3,$4, to_timestamp($5::double precision / 1000)) RETURNING id`,
      [m.roomId, m.userId, m.name, m.text, m.ts],
    );
    return { ...m, id: Number(rows[0].id) };
  }
  async chatHistory(roomId: string, limit: number) {
    const { rows } = await this.pool.query(
      `SELECT id, room_id, user_id, name, text, extract(epoch from created_at)*1000 AS ts FROM chat_messages
       WHERE room_id=$1 ORDER BY id DESC LIMIT $2`,
      [roomId, limit],
    );
    return rows
      .reverse()
      .map((r) => ({ id: Number(r.id), roomId: r.room_id, userId: r.user_id, name: r.name, text: r.text, ts: Math.round(Number(r.ts)) }));
  }
  async deleteChat(roomId: string) {
    await this.pool.query('DELETE FROM chat_messages WHERE room_id=$1', [roomId]);
  }
  async purge(chatTtlMs: number, closedRoomTtlMs: number) {
    await this.pool.query(`DELETE FROM chat_messages WHERE created_at < now() - ($1::bigint * interval '1 millisecond')`, [chatTtlMs]);
    await this.pool.query(`DELETE FROM rooms WHERE status='closed' AND updated_at < now() - ($1::bigint * interval '1 millisecond')`, [
      closedRoomTtlMs,
    ]);
  }
  async close() {
    await this.pool.end();
  }
}

/** In-memory store for unit tests / emergency dev without Postgres. */
export class MemoryStore implements Store {
  rooms = new Map<string, RoomData>();
  events: (StoredEvent & { roomId: string })[] = [];
  chat: ChatMessage[] = [];
  users = new Map<string, unknown>();
  failNextSave = false;
  async init() {}
  async ping() {
    return true;
  }
  async upsertUser(u: { id: string }) {
    this.users.set(u.id, u);
  }
  async saveRoom(room: RoomData, ev: StoredEvent) {
    if (this.failNextSave) {
      this.failNextSave = false;
      throw new Error('simulated storage failure');
    }
    if (this.events.some((e) => e.roomId === room.id && e.actionId === ev.actionId)) throw new Error('duplicate action');
    this.rooms.set(room.id, structuredClone(room));
    this.events.push({ ...ev, roomId: room.id });
  }
  async loadActiveRooms() {
    return [...this.rooms.values()].filter((r) => r.status !== 'closed').map((r) => structuredClone(r));
  }
  async addChat(m: Omit<ChatMessage, 'id'>) {
    const msg = { ...m, id: this.chat.length + 1 };
    this.chat.push(msg);
    return msg;
  }
  async chatHistory(roomId: string, limit: number) {
    return this.chat.filter((m) => m.roomId === roomId).slice(-limit);
  }
  async deleteChat(roomId: string) {
    this.chat = this.chat.filter((m) => m.roomId !== roomId);
  }
  async purge() {}
  async close() {}
}
