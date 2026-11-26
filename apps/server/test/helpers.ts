import { io as ioc, Socket } from 'socket.io-client';
import { Ack, BotProfile, ChatMessage, Reaction, RoomSnapshot, Rules, chooseBotAction } from '@durak/shared';
import type { AddressInfo } from 'node:net';
import pg from 'pg';
import { createApp, App } from '../src/app.js';
import { loadConfig } from '../src/config.js';
import { PgStore } from '../src/store.js';

export const TEST_DB = process.env.TEST_DATABASE_URL ?? 'postgres://durak:durak@localhost:5432/durak_test';
process.env.LOG_SILENT = '1';

export async function resetDb() {
  const pool = new pg.Pool({ connectionString: TEST_DB });
  await pool.query('DROP TABLE IF EXISTS chat_messages, room_events, rooms, users, schema_migrations CASCADE');
  await pool.end();
}

export async function startServer(extra: Record<string, string> = {}): Promise<{ app: App; url: string }> {
  const cfg = loadConfig({
    NODE_ENV: 'test',
    DEV_AUTH: '1',
    DATABASE_URL: TEST_DB,
    BOT_DELAY_MIN_MS: '5',
    BOT_DELAY_MAX_MS: '15',
    TELEGRAM_BOT_TOKEN: '123456:TEST_TOKEN',
    CLIENT_DIST: '/nonexistent',
    ...extra,
  });
  const app = await createApp(cfg, new PgStore(TEST_DB));
  await new Promise<void>((r) => app.server.listen(0, r));
  const port = (app.server.address() as AddressInfo).port;
  return { app, url: `http://127.0.0.1:${port}` };
}

export async function devLogin(url: string, name: string, deviceId?: string) {
  const r = await fetch(`${url}/api/auth/dev`, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ name, deviceId }) });
  return (await r.json()) as { ok: boolean; token: string; user: { id: string; name: string } };
}

let seq = 0;
export const aid = () => `t-${Date.now()}-${++seq}-${Math.random().toString(36).slice(2, 8)}`;

export class Player {
  socket!: Socket;
  snap: RoomSnapshot | null = null;
  chat: ChatMessage[] = [];
  reactions: Reaction[] = [];
  closed = false;
  uid = '';
  private waiters: (() => void)[] = [];
  constructor(public url: string, public token: string, public name: string) {}

  static async create(url: string, name: string, deviceId?: string) {
    const l = await devLogin(url, name, deviceId);
    const p = new Player(url, l.token, name);
    p.uid = l.user.id;
    await p.connect();
    return p;
  }

  connect() {
    this.socket = ioc(this.url, { auth: { token: this.token }, transports: ['websocket'], forceNew: true, reconnection: false });
    this.socket.on('state:sync', (s: RoomSnapshot) => {
      if (!this.snap || s.roomId !== this.snap.roomId || s.version >= this.snap.version) this.snap = s;
      this.flush();
    });
    this.socket.on('chat:message', (m: ChatMessage) => {
      this.chat.push(m);
      this.flush();
    });
    this.socket.on('room:reaction', (r: Reaction) => this.reactions.push(r));
    this.socket.on('room:closed', () => {
      this.closed = true;
      this.flush();
    });
    return new Promise<void>((res, rej) => {
      this.socket.once('connect', () => res());
      this.socket.once('connect_error', (e) => rej(e));
    });
  }
  private flush() {
    const w = this.waiters;
    this.waiters = [];
    w.forEach((f) => f());
  }
  emit<T = unknown>(ev: string, payload: object): Promise<Ack<T>> {
    return new Promise((res) => this.socket.emit(ev, payload, (a: Ack<T>) => res(a)));
  }
  cmd<T = unknown>(ev: string, extra: object = {}): Promise<Ack<T>> {
    return this.emit<T>(ev, { roomId: this.snap!.roomId, actionId: aid(), expectedVersion: this.snap!.version, ...extra });
  }
  async waitFor(pred: () => boolean, ms = 15000, what = 'condition') {
    const end = Date.now() + ms;
    while (!pred()) {
      if (Date.now() > end) throw new Error(`timeout waiting for ${what} (${this.name})`);
      await new Promise<void>((r) => {
        this.waiters.push(r);
        setTimeout(r, 50);
      });
    }
  }
  async createRoom(mode: 'practice' | 'friends', rules: Rules, bots: BotProfile[] = []) {
    const a = await this.emit<{ roomId: string }>('room:create', { actionId: aid(), mode, rules, bots });
    if (!a.ok) throw new Error(`create failed: ${a.error}`);
    await this.waitFor(() => this.snap?.roomId === a.data!.roomId, 5000, 'snapshot after create');
    return a.data!.roomId;
  }
  async join(token: string) {
    const a = await this.emit<{ roomId: string }>('room:join', { inviteToken: token });
    if (a.ok) await this.waitFor(() => this.snap?.roomId === a.data!.roomId, 5000, 'snapshot after join');
    return a;
  }
  /** One step of auto-play using the server-provided legal actions. Returns true if acted. */
  async step(): Promise<boolean> {
    const s = this.snap;
    if (!s || s.status !== 'playing' || !s.game) return false;
    const a = chooseBotAction(s.game, 'masha');
    if (!a) return false;
    const map = { attack: 'game:attack', defend: 'game:defend', transfer: 'game:transfer', pass: 'game:pass', take: 'game:take' } as const;
    const r = await this.cmd(map[a.type], a);
    if (!r.ok && r.error !== 'VERSION_MISMATCH' && r.error !== 'STALE') throw new Error(`${this.name} action ${a.type} failed: ${r.error}`);
    return r.ok;
  }
  close() {
    this.socket.close();
  }
}

/** Drives human players until the game ends. */
export async function playToEnd(players: Player[], maxMs = 60000) {
  const end = Date.now() + maxMs;
  while (Date.now() < end) {
    if (players.every((p) => p.snap?.status === 'results')) return;
    let acted = false;
    for (const p of players) if (await p.step()) acted = true;
    if (!acted) await new Promise((r) => setTimeout(r, 20));
  }
  throw new Error('game did not finish');
}

export const rules = (o: Partial<Rules> = {}): Rules => ({
  deckSize: 36,
  maxPlayers: 6,
  podkidnoy: true,
  perevodnoy: true,
  throwInAll: true,
  turnSeconds: 0,
  ...o,
});
