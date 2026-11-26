/** Durable Object: one instance per room. SQLite storage + WebSocket Hibernation + alarms. */
import { DurableObject } from 'cloudflare:workers';
import type { ChatMessage } from '@durak/shared';
import { CreateParams, DEFAULT_CORE_OPTIONS, RoomCore } from './core.js';
import type { Env } from './env.js';
import type { Conn, CoreDeps, RoomData, SessionUser, StoredEvent } from './types.js';

interface Attachment {
  id: string;
  user: SessionUser;
}

const hex = (n: number) => [...crypto.getRandomValues(new Uint8Array(n))].map((x) => x.toString(16).padStart(2, '0')).join('');

export class Room extends DurableObject<Env> {
  private core: RoomCore;
  private sql: SqlStorage;
  /** sockets in the middle of closing — excluded from presence */
  private closing = new Set<string>();

  constructor(ctx: DurableObjectState, env: Env) {
    super(ctx, env);
    this.sql = ctx.storage.sql;
    // keep-alive pings are answered by the runtime without waking the object
    ctx.setWebSocketAutoResponse(new WebSocketRequestResponsePair('{"t":"ping"}', '{"t":"pong"}'));
    this.sql.exec(`
      CREATE TABLE IF NOT EXISTS kv (k TEXT PRIMARY KEY, v TEXT NOT NULL);
      CREATE TABLE IF NOT EXISTS events (version INTEGER NOT NULL, action_id TEXT NOT NULL UNIQUE, user_id TEXT, type TEXT NOT NULL, payload TEXT, ts INTEGER NOT NULL);
      CREATE TABLE IF NOT EXISTS chat (id INTEGER PRIMARY KEY AUTOINCREMENT, user_id TEXT NOT NULL, name TEXT NOT NULL, text TEXT NOT NULL, ts INTEGER NOT NULL);
    `);
    const row = this.sql.exec<{ v: string }>(`SELECT v FROM kv WHERE k='room'`).toArray()[0];
    const data = row ? (JSON.parse(row.v) as RoomData) : null;
    const num = (v: string | undefined, d: number) => (v && Number.isFinite(Number(v)) ? Number(v) : d);
    this.core = new RoomCore(this.deps(), data, {
      botDelayMs: [num(env.BOT_DELAY_MIN_MS, DEFAULT_CORE_OPTIONS.botDelayMs[0]), num(env.BOT_DELAY_MAX_MS, DEFAULT_CORE_OPTIONS.botDelayMs[1])],
      absentAutoMs: num(env.ABSENT_AUTO_MS, DEFAULT_CORE_OPTIONS.absentAutoMs),
      roomCloseMs: num(env.ROOM_CLOSE_MS, DEFAULT_CORE_OPTIONS.roomCloseMs),
      closedPurgeMs: DEFAULT_CORE_OPTIONS.closedPurgeMs,
    });
  }

  private deps(): CoreDeps {
    return {
      now: () => Date.now(),
      rng: () => crypto.getRandomValues(new Uint32Array(1))[0] / 2 ** 32,
      randomHex: hex,
      conns: () => this.conns(),
      persist: (d: RoomData, ev: StoredEvent | null) => {
        this.ctx.storage.transactionSync(() => {
          this.sql.exec(`INSERT INTO kv(k, v) VALUES ('room', ?) ON CONFLICT(k) DO UPDATE SET v = excluded.v`, JSON.stringify(d));
          if (ev)
            this.sql.exec(
              `INSERT INTO events(version, action_id, user_id, type, payload, ts) VALUES (?, ?, ?, ?, ?, ?)`,
              ev.version,
              ev.actionId,
              ev.userId,
              ev.type,
              ev.payload === undefined ? null : JSON.stringify(ev.payload),
              Date.now(),
            );
        });
      },
      setAlarm: (at) => {
        if (at === null) void this.ctx.storage.deleteAlarm();
        else void this.ctx.storage.setAlarm(Math.max(at, Date.now() + 1));
      },
      addChat: (m) => {
        const r = this.sql
          .exec<{ id: number }>(`INSERT INTO chat(user_id, name, text, ts) VALUES (?, ?, ?, ?) RETURNING id`, m.userId, m.name, m.text, m.ts)
          .one();
        return { ...m, id: r.id } as ChatMessage;
      },
      chatHistory: (limit) => {
        const roomId = this.core.d?.id ?? '';
        return this.sql
          .exec<{ id: number; user_id: string; name: string; text: string; ts: number }>(`SELECT * FROM (SELECT * FROM chat ORDER BY id DESC LIMIT ?) ORDER BY id`, limit)
          .toArray()
          .map((r) => ({ id: r.id, roomId, userId: r.user_id, name: r.name, text: r.text, ts: r.ts }));
      },
      deleteChat: () => {
        this.sql.exec(`DELETE FROM chat`);
      },
      deleteAll: () => {
        void this.ctx.storage.deleteAll();
      },
    };
  }

  private conns(): Conn[] {
    const out: Conn[] = [];
    for (const ws of this.ctx.getWebSockets()) {
      const a = ws.deserializeAttachment() as Attachment | null;
      if (!a || this.closing.has(a.id)) continue;
      out.push({
        id: a.id,
        user: a.user,
        send: (ev, payload) => {
          try {
            ws.send(JSON.stringify({ t: 'ev', ev, p: payload }));
          } catch {
            /* socket gone */
          }
        },
        close: (code, reason) => {
          this.closing.add(a.id);
          try {
            ws.close(code, reason);
          } catch {
            /* already closed */
          }
        },
      });
    }
    return out;
  }

  // ---------- internal HTTP API (called only by the Worker) ----------

  async fetch(req: Request): Promise<Response> {
    const url = new URL(req.url);
    const json = (b: unknown, status = 200) => Response.json(b, { status });
    if (url.pathname === '/create' && req.method === 'POST') {
      const p = (await req.json()) as CreateParams;
      return json(this.core.create(p));
    }
    if (url.pathname === '/join' && req.method === 'POST') {
      const p = (await req.json()) as { user: SessionUser; secret: string; avatar?: never };
      return json(this.core.join(p.user, p));
    }
    if (url.pathname === '/ws') {
      if (req.headers.get('Upgrade') !== 'websocket') return new Response('expected websocket', { status: 426 });
      const user = JSON.parse(req.headers.get('x-user') ?? 'null') as SessionUser | null;
      if (!user) return new Response('unauthorized', { status: 401 });
      const pair = new WebSocketPair();
      const [client, server] = [pair[0], pair[1]];
      const denied = this.core.connectError(user);
      if (denied) {
        // plain (non-hibernating) socket: deliver the reason and close immediately
        server.accept();
        server.send(JSON.stringify({ t: 'ev', ev: 'room:error', p: { error: denied } }));
        server.close(4404, denied);
        return new Response(null, { status: 101, webSocket: client });
      }
      const id = hex(8);
      this.ctx.acceptWebSocket(server);
      server.serializeAttachment({ id, user } satisfies Attachment);
      this.core.onConnect({ id, user, send() {}, close() {} });
      return new Response(null, { status: 101, webSocket: client });
    }
    return new Response('not found', { status: 404 });
  }

  async webSocketMessage(ws: WebSocket, message: string | ArrayBuffer) {
    const a = ws.deserializeAttachment() as Attachment | null;
    if (!a || typeof message !== 'string' || message.length > 32 * 1024) return;
    let msg: { t?: string; id?: number; ev?: string; p?: unknown };
    try {
      msg = JSON.parse(message);
    } catch {
      return;
    }
    if (msg.t === 'ping') return ws.send(JSON.stringify({ t: 'pong' }));
    if (msg.t !== 'req' || typeof msg.ev !== 'string') return;
    let ack;
    if (!this.core.isActiveMember(a.user.uid)) ack = { ok: false, error: 'NOT_MEMBER' };
    else {
      try {
        ack = this.core.handle(a.user, msg.ev, msg.p);
      } catch (e) {
        console.error(JSON.stringify({ level: 'error', msg: 'handler failed', ev: msg.ev, err: String(e) }));
        ack = { ok: false, error: 'INTERNAL' };
      }
    }
    try {
      ws.send(JSON.stringify({ t: 'ack', id: msg.id, a: ack }));
    } catch {
      /* closed */
    }
  }

  async webSocketClose(ws: WebSocket, code: number) {
    const a = ws.deserializeAttachment() as Attachment | null;
    if (a) this.closing.add(a.id);
    try {
      ws.close(code === 1005 || code === 1006 ? 1000 : code, 'bye');
    } catch {
      /* already closed */
    }
    this.core.onDisconnect();
  }

  async webSocketError(ws: WebSocket) {
    await this.webSocketClose(ws, 1011);
  }

  async alarm() {
    this.core.onAlarm();
  }
}
