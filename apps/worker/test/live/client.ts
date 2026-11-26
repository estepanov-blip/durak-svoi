import { Ack, ChatMessage, Reaction, RoomSnapshot, Rules, chooseBotAction } from '@durak/shared';
import { LIVE_PORT } from './setup.js';

export const BASE = `http://127.0.0.1:${LIVE_PORT}`;
let seq = 0;
export const aid = () => `live-${Date.now()}-${++seq}-${Math.random().toString(36).slice(2, 7)}`;
export const rules = (o: Partial<Rules> = {}): Rules => ({ deckSize: 36, maxPlayers: 6, podkidnoy: true, perevodnoy: true, throwInAll: true, turnSeconds: 0, ...o });

export async function post<T = any>(path: string, body: object, token?: string): Promise<{ status: number; j: T }> {
  const r = await fetch(BASE + path, { method: 'POST', headers: { 'content-type': 'application/json', ...(token ? { authorization: `Bearer ${token}` } : {}) }, body: JSON.stringify(body) });
  return { status: r.status, j: (await r.json()) as T };
}

/** Real WebSocket client speaking the production protocol. */
export class LivePlayer {
  ws: WebSocket | null = null;
  snap: RoomSnapshot | null = null;
  chat: ChatMessage[] = [];
  reactions: Reaction[] = [];
  closeCode: number | null = null;
  roomId = '';
  private pending = new Map<number, (a: Ack<any>) => void>();
  private n = 0;
  constructor(public token: string, public uid: string, public name: string) {}

  static async login(name: string) {
    const { j } = await post('/api/auth/dev', { name });
    return new LivePlayer(j.token, j.user.id, name);
  }
  async create(mode: 'practice' | 'friends', r: Rules, bots: string[] = []) {
    const { j } = await post('/api/rooms', { actionId: aid(), mode, rules: r, bots }, this.token);
    if (!j.ok) throw new Error(`create: ${j.error}`);
    await this.open(j.data.roomId);
    return j.data.roomId as string;
  }
  async join(invite: string) {
    const { j } = await post('/api/join', { inviteToken: invite }, this.token);
    if (j.ok) await this.open(j.data.roomId);
    return j as Ack<{ roomId: string }>;
  }
  open(roomId: string, waitSnap = true): Promise<void> {
    this.roomId = roomId;
    this.closeCode = null;
    const ws = new WebSocket(`ws://127.0.0.1:${LIVE_PORT}/ws?room=${roomId}&token=${encodeURIComponent(this.token)}`);
    this.ws = ws;
    ws.onmessage = (e) => {
      const m = JSON.parse(String(e.data));
      if (m.t === 'ack') {
        this.pending.get(m.id)?.(m.a);
        this.pending.delete(m.id);
      } else if (m.t === 'ev') {
        if (m.ev === 'state:sync' && (!this.snap || this.snap.roomId !== m.p.roomId || m.p.version >= this.snap.version)) this.snap = m.p;
        if (m.ev === 'chat:message') this.chat.push(m.p);
        if (m.ev === 'room:reaction') this.reactions.push(m.p);
      }
    };
    ws.onclose = (e) => (this.closeCode = e.code);
    return new Promise((res, rej) => {
      ws.onopen = async () => {
        if (!waitSnap) return res();
        try {
          await this.waitFor(() => this.snap?.roomId === roomId || this.closeCode !== null, 5000, 'first snapshot');
          res();
        } catch (e) {
          rej(e);
        }
      };
      ws.onerror = () => rej(new Error('ws error'));
    });
  }
  emit<T = any>(ev: string, p: object): Promise<Ack<T>> {
    const id = ++this.n;
    return new Promise((res) => {
      this.pending.set(id, res);
      this.ws!.send(JSON.stringify({ t: 'req', id, ev, p }));
      setTimeout(() => {
        if (this.pending.delete(id)) res({ ok: false, error: 'TIMEOUT' });
      }, 8000);
    });
  }
  cmd<T = any>(ev: string, extra: object = {}) {
    return this.emit<T>(ev, { roomId: this.roomId, actionId: aid(), expectedVersion: this.snap!.version, ...extra });
  }
  async waitFor(pred: () => boolean, ms = 15000, what = 'condition') {
    const end = Date.now() + ms;
    while (!pred()) {
      if (Date.now() > end) throw new Error(`timeout: ${what} (${this.name})`);
      await new Promise((r) => setTimeout(r, 25));
    }
  }
  async step() {
    const s = this.snap;
    if (!s || s.status !== 'playing' || !s.game) return false;
    const a = chooseBotAction(s.game, 'masha');
    if (!a) return false;
    const r = await this.cmd(`game:${a.type}`, a);
    if (!r.ok && r.error !== 'VERSION_MISMATCH') throw new Error(`${this.name} ${a.type}: ${r.error}`);
    return r.ok;
  }
  close() {
    this.ws?.close();
  }
}

export async function playToEnd(ps: LivePlayer[], ms = 60000) {
  const end = Date.now() + ms;
  while (Date.now() < end) {
    if (ps.every((p) => p.snap?.status === 'results')) return;
    let acted = false;
    for (const p of ps) if (await p.step()) acted = true;
    if (!acted) await new Promise((r) => setTimeout(r, 25));
  }
  throw new Error('game did not finish');
}
