import { ChatMessage, RoomSnapshot, Rules, chooseBotAction } from '@durak/shared';
import { DEFAULT_CORE_OPTIONS, RoomCore } from '../src/core.js';
import type { Conn, CoreOptions, RoomData, SessionUser, StoredEvent } from '../src/types.js';

let seq = 0;
export const aid = () => `a${++seq}`;
export const user = (uid: string): SessionUser => ({ uid, name: uid, photo: null });
export const rules = (o: Partial<Rules> = {}): Rules => ({ deckSize: 36, maxPlayers: 6, podkidnoy: true, perevodnoy: true, throwInAll: true, turnSeconds: 0, ...o });

/** In-memory stand-in for the Durable Object: storage, sockets, alarm, manual clock. */
export class FakeRoom {
  now = 1_000_000;
  stored: RoomData | null = null;
  events: StoredEvent[] = [];
  chat: ChatMessage[] = [];
  alarmAt: number | null = null;
  conns: FakeConn[] = [];
  failNext = false;
  purged = false;
  core: RoomCore;
  constructor(opt: Partial<CoreOptions> = {}) {
    this.core = this.boot({ ...DEFAULT_CORE_OPTIONS, botDelayMs: [400, 1000], ...opt });
  }
  boot(opt: CoreOptions) {
    const self = this;
    let r = 0x1234;
    return new RoomCore(
      {
        now: () => self.now,
        rng: () => ((r = (r * 1103515245 + 12345) >>> 0) / 2 ** 32),
        randomHex: (n) => Array.from({ length: n * 2 }, () => '0123456789abcdef'[Math.floor(Math.random() * 16)]).join(''),
        conns: () => self.conns.filter((c) => c.open),
        persist(d, ev) {
          if (self.failNext) {
            self.failNext = false;
            throw new Error('simulated storage failure');
          }
          if (ev && self.events.some((e) => e.actionId === ev.actionId)) throw new Error('UNIQUE constraint');
          self.stored = structuredClone(d);
          if (ev) self.events.push(ev);
        },
        setAlarm: (at) => (self.alarmAt = at),
        addChat: (m) => {
          const msg = { ...m, id: self.chat.length + 1 };
          self.chat.push(msg);
          return msg;
        },
        chatHistory: (limit) => self.chat.slice(-limit),
        deleteChat: () => (self.chat = []),
        deleteAll: () => {
          self.stored = null;
          self.purged = true;
        },
      },
      this.stored ? structuredClone(this.stored) : null,
      opt,
    );
  }
  /** Simulates Durable Object eviction/restart: a fresh core from persisted state only. */
  restart(opt: Partial<CoreOptions> = {}) {
    this.core = this.boot({ ...DEFAULT_CORE_OPTIONS, ...opt });
  }
  connect(uid: string) {
    const c = new FakeConn(this, user(uid));
    this.conns.push(c);
    const err = this.core.onConnect(c);
    if (err) c.open = false;
    return { c, err };
  }
  /** Advances the clock and fires due alarms (like the DO runtime). */
  advance(ms: number) {
    const end = this.now + ms;
    for (let i = 0; i < 10_000; i++) {
      if (this.alarmAt === null || this.alarmAt > end) break;
      this.now = Math.max(this.now, this.alarmAt);
      this.alarmAt = null;
      this.core.onAlarm();
    }
    this.now = end;
  }
}

export class FakeConn implements Conn {
  id = Math.random().toString(36).slice(2);
  open = true;
  inbox: { ev: string; p: any }[] = [];
  closedWith: number | null = null;
  constructor(private room: FakeRoom, public user: SessionUser) {}
  send(ev: string, p: unknown) {
    if (this.open) this.inbox.push({ ev, p });
  }
  close(code: number) {
    this.open = false;
    this.closedWith = code;
  }
  get snap(): RoomSnapshot {
    for (let i = this.inbox.length - 1; i >= 0; i--) if (this.inbox[i].ev === 'state:sync') return this.inbox[i].p;
    throw new Error('no snapshot');
  }
  of(ev: string) {
    return this.inbox.filter((m) => m.ev === ev).map((m) => m.p);
  }
  disconnect() {
    this.open = false;
    this.room.core.onDisconnect();
  }
  cmd(ev: string, extra: object = {}) {
    return this.room.core.handle(this.user, ev, { actionId: aid(), expectedVersion: this.room.core.d!.version, ...extra });
  }
  /** plays one legal action if awaited (uses the same bot heuristic on the personal view) */
  step(): boolean {
    const s = this.snap;
    if (s.status !== 'playing' || !s.game) return false;
    const a = chooseBotAction(s.game, 'masha');
    if (!a) return false;
    const r = this.cmd(`game:${a.type}`, a);
    if (!r.ok) throw new Error(`${this.user.uid} ${a.type}: ${r.error}`);
    return true;
  }
}

/** Drive humans (and bot alarms) until results. */
export function playToEnd(room: FakeRoom, players: FakeConn[], maxSteps = 20000) {
  for (let i = 0; i < maxSteps; i++) {
    if (room.core.d!.status === 'results') return;
    let acted = false;
    for (const p of players) if (p.open && p.step()) acted = true;
    if (!acted) room.advance(1100);
  }
  throw new Error('game did not finish');
}

/** Creates a friends room with n humans, all ready. */
export function friends(n: number, r: Rules = rules()) {
  const room = new FakeRoom();
  const ack = room.core.create({ roomId: 'f'.repeat(32), actionId: aid(), user: user('h0'), mode: 'friends', rules: r });
  if (!ack.ok) throw new Error(ack.error);
  const ps = [room.connect('h0').c];
  const secret = room.core.d!.inviteSecret;
  for (let i = 1; i < n; i++) {
    const j = room.core.join(user(`h${i}`), { secret });
    if (!j.ok) throw new Error(j.error);
    const c = room.connect(`h${i}`).c;
    c.cmd('room:ready', { ready: true });
    ps.push(c);
  }
  return { room, ps };
}
