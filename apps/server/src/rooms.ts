import crypto from 'node:crypto';
import {
  Ack,
  AvatarChoice,
  BOT_LINES,
  BotProfile,
  CHARACTERS,
  CHAT_MAX_LEN,
  CHAT_RATE,
  ChatMessage,
  GameAction,
  GameEvent,
  QUICK_EMOJI,
  Reaction,
  ReactionKind,
  RoomMode,
  RoomSnapshot,
  RuleError,
  Rules,
  applyAction,
  applyTimeout,
  awaited,
  chooseBotAction,
  createGame,
  defaultAction,
  maxPlayersForDeck,
  sanitizeRules,
  validateRules,
  viewFor,
} from '@durak/shared';
import type { SessionUser } from './auth.js';
import { log } from './log.js';
import type { Store } from './store.js';
import type { Member, RoomData } from './types.js';

export class AppError extends Error {
  constructor(public code: string) {
    super(code);
  }
}

/** Minimal socket surface used by the service (real Socket.IO sockets satisfy it). */
export interface ClientSocket {
  id: string;
  data: { user: SessionUser };
  emit(ev: string, payload: unknown): unknown;
}

interface Live {
  data: RoomData;
  queue: Promise<unknown>;
  timer: NodeJS.Timeout | null;
  sockets: Set<ClientSocket>;
  chatIds: Map<string, ChatMessage>;
  chatRate: Map<string, number[]>;
  reactRate: Map<string, number[]>;
  lastBotReaction: number;
}

export interface ServiceOptions {
  now?: () => number;
  rng?: () => number;
  botDelayMs?: [number, number];
  absentAutoMs?: number;
  roomCloseMs?: number;
}

const cryptoRng = () => crypto.randomInt(0, 2 ** 32) / 2 ** 32;
const BOT_NAMES: Record<BotProfile, string> = { masha: 'Маша', meglin: 'Меглин', matthew: 'Мэттью' };
const CHAR_IDS = CHARACTERS.map((c) => c.id) as string[];

function isAvatar(a: unknown): a is AvatarChoice {
  return a === 'tg' || CHAR_IDS.includes(a as string);
}

interface Ctx {
  events: GameEvent[];
  gameChanged: boolean;
}

export class RoomService {
  rooms = new Map<string, Live>();
  private byInvite = new Map<string, string>();
  private now: () => number;
  private rng: () => number;
  private botDelay: [number, number];
  private absentMs: number;
  private closeMs: number;
  private sweepTimer: NodeJS.Timeout | null = null;

  constructor(private store: Store, opts: ServiceOptions = {}) {
    this.now = opts.now ?? Date.now;
    this.rng = opts.rng ?? cryptoRng;
    this.botDelay = opts.botDelayMs ?? [400, 1000];
    this.absentMs = opts.absentAutoMs ?? 120_000;
    this.closeMs = opts.roomCloseMs ?? 600_000;
  }

  // ---------------- lifecycle ----------------

  /** Restores rooms after a restart (timers are recomputed from persisted deadlines). */
  async restore() {
    const rooms = await this.store.loadActiveRooms(24 * 3600 * 1000);
    const t = this.now();
    for (const d of rooms) {
      for (const m of d.members) if (!m.isBot) m.disconnectedAt = m.disconnectedAt ?? t;
      d.emptySince = d.emptySince ?? t;
      const live = this.mkLive(d);
      this.rooms.set(d.id, live);
      this.byInvite.set(d.inviteToken, d.id);
      this.reschedule(live);
    }
    log('info', 'rooms restored', { count: rooms.length });
    return rooms.length;
  }

  startSweeper(intervalMs = 30_000) {
    this.sweepTimer = setInterval(() => void this.sweep(), intervalMs);
    this.sweepTimer.unref?.();
  }

  async shutdown() {
    if (this.sweepTimer) clearInterval(this.sweepTimer);
    for (const l of this.rooms.values()) if (l.timer) clearTimeout(l.timer);
    await Promise.all([...this.rooms.values()].map((l) => l.queue.catch(() => {})));
  }

  async sweep() {
    const t = this.now();
    for (const live of [...this.rooms.values()]) {
      const d = live.data;
      if (d.emptySince !== null && t - d.emptySince >= this.closeMs) {
        await this.exec(live.data.id, null, { actionId: `sys:close:${t}`, type: 'sys:close' }, (dd) => {
          dd.status = 'closed';
        });
      }
    }
    await this.store.purge(24 * 3600 * 1000, 7 * 24 * 3600 * 1000).catch((e) => log('error', 'purge failed', { err: String(e) }));
  }

  private mkLive(d: RoomData): Live {
    return { data: d, queue: Promise.resolve(), timer: null, sockets: new Set(), chatIds: new Map(), chatRate: new Map(), reactRate: new Map(), lastBotReaction: 0 };
  }

  // ---------------- helpers ----------------

  private member(d: RoomData, uid: string) {
    return d.members.find((m) => m.id === uid);
  }
  private humans(d: RoomData) {
    return d.members.filter((m) => !m.isBot && !m.left);
  }
  isConnected(live: Live, uid: string) {
    for (const s of live.sockets) if (s.data.user.uid === uid) return true;
    return false;
  }

  snapshotFor(live: Live, uid: string): RoomSnapshot {
    const d = live.data;
    return {
      roomId: d.id,
      code: d.code,
      mode: d.mode,
      status: d.status,
      version: d.version,
      hostId: d.hostId,
      inviteToken: d.mode === 'friends' ? d.inviteToken : null,
      rules: { ...d.rules },
      members: d.members.map((m) => ({
        id: m.id,
        name: m.name,
        avatar: m.avatar,
        photoUrl: m.avatar === 'tg' ? m.photoUrl : null,
        isBot: m.isBot,
        botProfile: m.botProfile,
        ready: m.isBot ? true : m.ready,
        connected: m.isBot ? true : this.isConnected(live, m.id),
        isHost: m.id === d.hostId,
        left: m.left,
      })),
      game: d.game ? viewFor(d.game, uid) : null,
      deadline: d.deadline,
      serverNow: this.now(),
      results: d.results,
    };
  }

  private broadcast(live: Live) {
    for (const s of live.sockets) s.emit('state:sync', this.snapshotFor(live, s.data.user.uid));
  }
  private emitAll(live: Live, ev: string, payload: unknown) {
    for (const s of live.sockets) s.emit(ev, payload);
  }

  /** Serializes all commands of one room. */
  private enqueue<T>(live: Live, fn: () => Promise<T>): Promise<T> {
    const p = live.queue.then(fn, fn);
    live.queue = p.catch(() => {});
    return p;
  }

  /**
   * Core command pipeline: membership → idempotency (actionId) → version check → mutate a draft →
   * persist transactionally → commit in memory → broadcast personal snapshots.
   */
  private exec(
    roomId: string,
    userId: string | null,
    o: { actionId: string; expectedVersion?: number; requireVersion?: number; type: string; payload?: unknown; allowNonMember?: boolean },
    mutate: (d: RoomData, ctx: Ctx) => void,
  ): Promise<Ack> {
    const live = this.rooms.get(roomId);
    if (!live) return Promise.resolve({ ok: false, error: 'ROOM_NOT_FOUND' });
    return this.enqueue(live, async () => {
      const d0 = live.data;
      if (d0.status === 'closed') return { ok: false, error: 'ROOM_NOT_FOUND' };
      if (userId && !o.allowNonMember) {
        const m = this.member(d0, userId);
        if (!m || m.left) return { ok: false, error: 'NOT_MEMBER' };
      }
      if (d0.recentActions.includes(o.actionId)) return { ok: true, duplicate: true, version: d0.version };
      if (o.expectedVersion !== undefined && o.expectedVersion !== d0.version) {
        if (userId) this.sendTo(live, userId);
        return { ok: false, error: 'VERSION_MISMATCH', version: d0.version };
      }
      if (o.requireVersion !== undefined && o.requireVersion !== d0.version) return { ok: false, error: 'STALE' };

      const d = structuredClone(d0);
      const ctx: Ctx = { events: [], gameChanged: false };
      try {
        mutate(d, ctx);
      } catch (e) {
        if (e instanceof RuleError || e instanceof AppError) return { ok: false, error: e.code, version: d0.version };
        log('error', 'mutate failed', { roomId, type: o.type, err: String(e) });
        return { ok: false, error: 'INTERNAL' };
      }
      const t = this.now();
      d.version = d0.version + 1;
      d.updatedAt = t;
      d.recentActions = [...d0.recentActions, o.actionId].slice(-200);
      if (ctx.gameChanged) d.deadline = d.status === 'playing' && d.rules.turnSeconds > 0 ? t + d.rules.turnSeconds * 1000 : null;
      if (d.status !== 'playing') d.deadline = null;

      try {
        await this.store.saveRoom(d, { actionId: o.actionId, userId, type: o.type, payload: o.payload, version: d.version });
      } catch (e) {
        log('error', 'persist failed', { roomId, type: o.type, err: String(e) });
        return { ok: false, error: 'STORAGE_ERROR' };
      }
      live.data = d;
      this.afterCommit(live, ctx, d0);
      return { ok: true, version: d.version };
    });
  }

  private afterCommit(live: Live, ctx: Ctx, prev: RoomData) {
    const d = live.data;
    if (d.status === 'closed') {
      if (live.timer) clearTimeout(live.timer);
      this.emitAll(live, 'room:closed', { roomId: d.id, reason: 'closed' });
      this.rooms.delete(d.id);
      this.byInvite.delete(d.inviteToken);
      void this.store.deleteChat(d.id).catch(() => {});
      log('info', 'room closed', { roomId: d.id });
      return;
    }
    // presence is tracked outside the command queue; re-derive it for the committed draft
    for (const m of d.members) {
      if (m.isBot) continue;
      const on = this.isConnected(live, m.id);
      if (on) m.disconnectedAt = null;
      else if (m.disconnectedAt === null) m.disconnectedAt = this.now();
    }
    // drop sockets of members who left the room entirely
    for (const s of [...live.sockets]) if (!this.member(d, s.data.user.uid) || this.member(d, s.data.user.uid)!.left) live.sockets.delete(s);
    if (ctx.events.length) this.emitAll(live, 'game:events', { roomId: d.id, version: d.version, events: ctx.events });
    this.broadcast(live);
    if (ctx.events.length) this.botReactions(live, ctx.events, prev);
    this.reschedule(live);
  }

  private sendTo(live: Live, uid: string) {
    for (const s of live.sockets) if (s.data.user.uid === uid) s.emit('state:sync', this.snapshotFor(live, uid));
  }

  // ---------------- timers & bots ----------------

  private reschedule(live: Live) {
    if (live.timer) clearTimeout(live.timer);
    live.timer = null;
    const d = live.data;
    if (d.status !== 'playing' || !d.game || d.game.phase === 'game_end') return;
    const t = this.now();
    const version = d.version;
    const candidates: { at: number; kind: 'timeout' | 'bot' | 'auto'; pid?: string }[] = [];
    if (d.deadline) candidates.push({ at: d.deadline, kind: 'timeout' });
    const [lo, hi] = this.botDelay;
    for (const pid of awaited(d.game)) {
      const m = this.member(d, pid);
      if (!m) continue;
      if (m.isBot) candidates.push({ at: t + lo + Math.floor(Math.random() * (hi - lo + 1)), kind: 'bot', pid });
      else if (m.left) candidates.push({ at: t + 300, kind: 'auto', pid });
      else if (!d.deadline && !this.isConnected(live, pid)) candidates.push({ at: (m.disconnectedAt ?? t) + this.absentMs, kind: 'auto', pid });
    }
    if (!candidates.length) return;
    candidates.sort((a, b) => a.at - b.at);
    const next = candidates[0];
    live.timer = setTimeout(() => void this.fire(d.id, version, next), Math.max(0, next.at - t));
    live.timer.unref?.();
  }

  private async fire(roomId: string, version: number, job: { kind: 'timeout' | 'bot' | 'auto'; pid?: string }) {
    const actionId = `sys:${job.kind}:${version}:${job.pid ?? ''}`;
    await this.exec(roomId, null, { actionId, requireVersion: version, type: `sys:${job.kind}`, payload: { pid: job.pid } }, (d, ctx) => {
      const g = d.game!;
      if (job.kind === 'timeout') {
        const r = applyTimeout(g);
        if (!r.events.length) throw new AppError('NOOP');
        this.applyGame(d, ctx, r.state, r.events);
        return;
      }
      const pid = job.pid!;
      let action: GameAction | null;
      if (job.kind === 'bot') {
        const m = this.member(d, pid)!;
        // Bot sees only its personal view — identical to what a human client receives.
        action = chooseBotAction(viewFor(g, pid), m.botProfile!);
      } else action = defaultAction(g, pid);
      if (!action) throw new AppError('NOOP');
      const r = applyAction(g, pid, action);
      this.applyGame(d, ctx, r.state, r.events);
    });
  }

  private applyGame(d: RoomData, ctx: Ctx, state: RoomData['game'], events: GameEvent[]) {
    d.game = state;
    ctx.events.push(...events);
    ctx.gameChanged = true;
    if (state && state.phase === 'game_end') {
      d.status = 'results';
      d.gamesPlayed++;
      if (state.loser) d.durakCount[state.loser] = (d.durakCount[state.loser] ?? 0) + 1;
      d.results = { loser: state.loser, draw: state.draw, places: { ...state.places }, gamesPlayed: d.gamesPlayed, durakCount: { ...d.durakCount } };
    }
  }

  private startGame(d: RoomData, ctx: Ctx) {
    const seats = d.members.filter((m) => !m.left).map((m) => m.id);
    const g = createGame(d.rules, seats, this.rng);
    d.status = 'playing';
    d.results = null;
    d.game = g;
    ctx.gameChanged = true;
    ctx.events.push({ type: 'round', attacker: g.attacker, defender: g.defender });
  }

  private botReactions(live: Live, events: GameEvent[], prev: RoomData) {
    const d = live.data;
    const t = this.now();
    if (t - live.lastBotReaction < 2500) return;
    const bots = d.members.filter((m) => m.isBot);
    if (!bots.length) return;
    const pick = <T>(a: T[]) => a[Math.floor(Math.random() * a.length)];
    let r: { bot: Member; emotion: '1' | '2'; text: string } | null = null;
    for (const e of events) {
      if (e.type === 'taken') {
        const b = bots.find((x) => x.id === e.defender);
        if (b) r = { bot: b, emotion: b.botProfile === 'matthew' ? '2' : '1', text: pick(BOT_LINES[b.botProfile!].take) };
        else if (Math.random() < 0.45) {
          const b2 = pick(bots);
          r = { bot: b2, emotion: b2.botProfile === 'matthew' ? '1' : '2', text: pick(BOT_LINES[b2.botProfile!].tease) };
        }
      } else if (e.type === 'out') {
        const b = bots.find((x) => e.players.includes(x.id));
        if (b) r = { bot: b, emotion: '1', text: pick(BOT_LINES[b.botProfile!].win) };
      } else if (e.type === 'game_end' && e.loser && !bots.some((b) => b.id === e.loser)) {
        const b = pick(bots);
        r = { bot: b, emotion: '1', text: pick(BOT_LINES[b.botProfile!].win) };
      }
    }
    void prev;
    if (!r) return;
    live.lastBotReaction = t;
    const reaction: Reaction = { roomId: d.id, from: r.bot.id, kind: 'emotion', value: r.emotion, text: r.text, isBot: true, ts: t };
    this.emitAll(live, 'room:reaction', reaction);
  }

  // ---------------- socket attachment / presence ----------------

  attach(live: Live, socket: ClientSocket) {
    const uid = socket.data.user.uid;
    const wasConnected = this.isConnected(live, uid);
    live.sockets.add(socket);
    const m = this.member(live.data, uid);
    if (m) m.disconnectedAt = null;
    live.data.emptySince = null;
    if (!wasConnected) {
      this.broadcast(live);
      this.reschedule(live);
    } else socket.emit('state:sync', this.snapshotFor(live, uid));
  }

  detach(socket: ClientSocket) {
    for (const live of this.rooms.values()) {
      if (!live.sockets.delete(socket)) continue;
      const uid = socket.data.user.uid;
      if (this.isConnected(live, uid)) continue;
      const m = this.member(live.data, uid);
      if (m) m.disconnectedAt = this.now();
      if (!this.humans(live.data).some((h) => this.isConnected(live, h.id))) live.data.emptySince = this.now();
      this.broadcast(live);
      this.reschedule(live);
    }
  }

  // ---------------- commands ----------------

  async createRoom(
    user: SessionUser,
    p: { actionId: string; mode: RoomMode; rules: Rules; bots?: BotProfile[]; avatar?: AvatarChoice },
    socket?: ClientSocket,
  ): Promise<Ack<{ roomId: string }>> {
    if (p.mode !== 'practice' && p.mode !== 'friends') return { ok: false, error: 'BAD_MODE' };
    const rerr = validateRules(p.rules);
    if (rerr) return { ok: false, error: rerr };
    const rules = sanitizeRules(p.rules);
    // idempotent create: same actionId by same user → same room
    for (const l of this.rooms.values())
      if (l.data.recentActions.includes(p.actionId) && l.data.members.some((m) => m.id === user.uid)) {
        if (socket) this.attach(l, socket);
        return { ok: true, duplicate: true, data: { roomId: l.data.id } };
      }
    const bots = Array.isArray(p.bots) ? p.bots.filter((b) => CHAR_IDS.includes(b)) : [];
    if (p.mode === 'practice') {
      if (bots.length < 1 || bots.length > 5) return { ok: false, error: 'BOTS_COUNT' };
      if (1 + bots.length > maxPlayersForDeck(rules.deckSize)) return { ok: false, error: 'RULES_DECK_PLAYERS' };
      rules.maxPlayers = 1 + bots.length;
    } else if (bots.length) return { ok: false, error: 'BOTS_ONLY_IN_LOBBY' };

    const t = this.now();
    const id = crypto.randomUUID();
    const d: RoomData = {
      id,
      code: String(1000 + crypto.randomInt(0, 9000)),
      mode: p.mode,
      status: 'lobby',
      version: 0,
      hostId: user.uid,
      inviteToken: crypto.randomBytes(18).toString('base64url'),
      rules,
      members: [this.newHuman(user, isAvatar(p.avatar) ? p.avatar : user.photo ? 'tg' : 'masha', true)],
      game: null,
      deadline: null,
      results: null,
      gamesPlayed: 0,
      durakCount: {},
      recentActions: [],
      createdAt: t,
      updatedAt: t,
      emptySince: null,
    };
    const counts: Record<string, number> = {};
    for (const b of bots) d.members.push(this.newBot(b, counts));
    const live = this.mkLive(d);
    this.rooms.set(id, live);
    this.byInvite.set(d.inviteToken, id);
    if (socket) live.sockets.add(socket);
    const ack = await this.exec(id, user.uid, { actionId: p.actionId, type: 'room:create', payload: { mode: p.mode, rules, bots } }, (dd, ctx) => {
      if (dd.mode === 'practice') this.startGame(dd, ctx);
    });
    if (!ack.ok) {
      this.rooms.delete(id);
      this.byInvite.delete(d.inviteToken);
      return ack as Ack<{ roomId: string }>;
    }
    log('info', 'room created', { roomId: id, mode: p.mode });
    return { ok: true, data: { roomId: id }, version: ack.version };
  }

  private newHuman(user: SessionUser, avatar: AvatarChoice, ready: boolean): Member {
    return { id: user.uid, name: user.name, photoUrl: user.photo, avatar, isBot: false, botProfile: null, ready, left: false, disconnectedAt: null };
  }
  private newBot(profile: BotProfile, counts: Record<string, number>): Member {
    counts[profile] = (counts[profile] ?? 0) + 1;
    const n = counts[profile];
    return {
      id: `bot:${profile}:${crypto.randomBytes(4).toString('hex')}`,
      name: n > 1 ? `${BOT_NAMES[profile]} ${n}` : BOT_NAMES[profile],
      photoUrl: null,
      avatar: profile,
      isBot: true,
      botProfile: profile,
      ready: true,
      left: false,
      disconnectedAt: null,
    };
  }

  async joinByInvite(user: SessionUser, p: { inviteToken: string; avatar?: AvatarChoice }, socket?: ClientSocket): Promise<Ack<{ roomId: string }>> {
    if (typeof p.inviteToken !== 'string' || p.inviteToken.length > 64) return { ok: false, error: 'INVITE_INVALID' };
    const roomId = this.byInvite.get(p.inviteToken);
    const live = roomId ? this.rooms.get(roomId) : undefined;
    if (!live || live.data.mode !== 'friends') return { ok: false, error: 'INVITE_INVALID' };
    const ack = await this.exec(live.data.id, user.uid, { actionId: `join:${user.uid}:${live.data.version}`, type: 'room:join', allowNonMember: true }, (d) => {
      const existing = this.member(d, user.uid);
      if (existing && !existing.left) throw new AppError('ALREADY_MEMBER');
      if (existing && existing.left) {
        if (d.status !== 'playing') throw new AppError('GAME_IN_PROGRESS');
        existing.left = false; // return to own seat
        return;
      }
      if (d.status !== 'lobby') throw new AppError('GAME_IN_PROGRESS');
      if (d.members.filter((m) => !m.left).length >= d.rules.maxPlayers) throw new AppError('ROOM_FULL');
      d.members.push(this.newHuman(user, isAvatar(p.avatar) ? p.avatar : user.photo ? 'tg' : 'masha', false));
    });
    if (!ack.ok && ack.error !== 'ALREADY_MEMBER') return ack as Ack<{ roomId: string }>;
    if (socket) this.attach(live, socket);
    return { ok: true, data: { roomId: live.data.id } };
  }

  resume(user: SessionUser, roomId: string, socket: ClientSocket): Ack<RoomSnapshot> {
    const live = this.rooms.get(roomId);
    if (!live) return { ok: false, error: 'ROOM_NOT_FOUND' };
    const m = this.member(live.data, user.uid);
    if (!m || m.left) return { ok: false, error: 'NOT_MEMBER' };
    this.attach(live, socket);
    return { ok: true, data: this.snapshotFor(live, user.uid) };
  }

  sync(user: SessionUser, roomId: string): Ack<RoomSnapshot> {
    const live = this.rooms.get(roomId);
    if (!live) return { ok: false, error: 'ROOM_NOT_FOUND' };
    const m = this.member(live.data, user.uid);
    if (!m || m.left) return { ok: false, error: 'NOT_MEMBER' };
    return { ok: true, data: this.snapshotFor(live, user.uid) };
  }

  setReady(user: SessionUser, p: { roomId: string; actionId: string; expectedVersion: number; ready: boolean }) {
    return this.exec(p.roomId, user.uid, { ...p, type: 'room:ready', payload: { ready: !!p.ready } }, (d) => {
      if (d.status !== 'lobby') throw new AppError('GAME_IN_PROGRESS');
      this.member(d, user.uid)!.ready = !!p.ready;
    });
  }

  setAvatar(user: SessionUser, p: { roomId: string; actionId: string; expectedVersion: number; avatar: AvatarChoice }) {
    return this.exec(p.roomId, user.uid, { ...p, type: 'room:avatar', payload: { avatar: p.avatar } }, (d) => {
      if (!isAvatar(p.avatar)) throw new AppError('BAD_AVATAR');
      this.member(d, user.uid)!.avatar = p.avatar;
    });
  }

  updateSettings(user: SessionUser, p: { roomId: string; actionId: string; expectedVersion: number; rules: Rules }) {
    return this.exec(p.roomId, user.uid, { ...p, type: 'room:settings', payload: { rules: p.rules } }, (d) => {
      if (d.hostId !== user.uid) throw new AppError('NOT_HOST');
      if (d.status !== 'lobby') throw new AppError('GAME_IN_PROGRESS');
      if (d.mode !== 'friends') throw new AppError('BAD_MODE');
      const err = validateRules(p.rules);
      if (err) throw new AppError(err);
      const rules = sanitizeRules(p.rules);
      if (d.members.filter((m) => !m.left).length > rules.maxPlayers) throw new AppError('CAPACITY_BELOW_MEMBERS');
      d.rules = rules;
      for (const m of d.members) if (!m.isBot && m.id !== d.hostId) m.ready = false;
    });
  }

  addBot(user: SessionUser, p: { roomId: string; actionId: string; expectedVersion: number; profile: BotProfile }) {
    return this.exec(p.roomId, user.uid, { ...p, type: 'room:addBot', payload: { profile: p.profile } }, (d) => {
      if (d.hostId !== user.uid) throw new AppError('NOT_HOST');
      if (d.status !== 'lobby') throw new AppError('GAME_IN_PROGRESS');
      if (!CHAR_IDS.includes(p.profile)) throw new AppError('BAD_PROFILE');
      if (d.members.filter((m) => !m.left).length >= d.rules.maxPlayers) throw new AppError('ROOM_FULL');
      const counts: Record<string, number> = {};
      for (const m of d.members) if (m.botProfile) counts[m.botProfile] = (counts[m.botProfile] ?? 0) + 1;
      d.members.push(this.newBot(p.profile, counts));
    });
  }

  removeBot(user: SessionUser, p: { roomId: string; actionId: string; expectedVersion: number; botId: string }) {
    return this.exec(p.roomId, user.uid, { ...p, type: 'room:removeBot', payload: { botId: p.botId } }, (d) => {
      if (d.hostId !== user.uid) throw new AppError('NOT_HOST');
      if (d.status !== 'lobby') throw new AppError('GAME_IN_PROGRESS');
      const i = d.members.findIndex((m) => m.id === p.botId && m.isBot);
      if (i < 0) throw new AppError('BOT_NOT_FOUND');
      d.members.splice(i, 1);
    });
  }

  start(user: SessionUser, p: { roomId: string; actionId: string; expectedVersion: number }) {
    return this.exec(p.roomId, user.uid, { ...p, type: 'room:start' }, (d, ctx) => {
      if (d.hostId !== user.uid) throw new AppError('NOT_HOST');
      if (d.status !== 'lobby') throw new AppError('GAME_IN_PROGRESS');
      const humans = this.humans(d);
      if (d.mode === 'friends' && humans.length < 2) throw new AppError('NOT_ENOUGH_PLAYERS');
      if (humans.some((h) => h.id !== d.hostId && !h.ready)) throw new AppError('NOT_ALL_READY');
      const count = d.members.filter((m) => !m.left).length;
      if (count < 2 || count > d.rules.maxPlayers || count > maxPlayersForDeck(d.rules.deckSize)) throw new AppError('PLAYERS_COUNT');
      this.startGame(d, ctx);
    });
  }

  gameAction(user: SessionUser, p: { roomId: string; actionId: string; expectedVersion: number }, action: GameAction) {
    return this.exec(p.roomId, user.uid, { ...p, type: `game:${action.type}`, payload: action }, (d, ctx) => {
      if (d.status !== 'playing' || !d.game) throw new AppError('NO_GAME');
      const r = applyAction(d.game, user.uid, action);
      this.applyGame(d, ctx, r.state, r.events);
    });
  }

  rematch(user: SessionUser, p: { roomId: string; actionId: string; expectedVersion: number }) {
    return this.exec(p.roomId, user.uid, { ...p, type: 'room:rematch' }, (d, ctx) => {
      if (d.status !== 'results') throw new AppError('NO_RESULTS');
      d.members = d.members.filter((m) => !m.left);
      this.ensureHost(d);
      if (d.mode === 'practice') {
        this.startGame(d, ctx);
        return;
      }
      d.status = 'lobby';
      d.game = null;
      d.results = null;
      for (const m of d.members) if (!m.isBot) m.ready = m.id === d.hostId;
    });
  }

  leave(user: SessionUser, p: { roomId: string; actionId: string; expectedVersion?: number }) {
    return this.exec(p.roomId, user.uid, { actionId: p.actionId, type: 'room:leave' }, (d) => {
      const m = this.member(d, user.uid)!;
      if (d.status === 'playing') m.left = true;
      else d.members = d.members.filter((x) => x.id !== user.uid);
      if (!this.humans(d).length) {
        d.status = 'closed';
        return;
      }
      this.ensureHost(d);
    });
  }

  private ensureHost(d: RoomData) {
    const host = this.member(d, d.hostId);
    if (host && !host.left && !host.isBot) return;
    const live = this.rooms.get(d.id);
    const humans = this.humans(d);
    const startIdx = Math.max(0, d.members.findIndex((m) => m.id === d.hostId));
    const ordered = [...d.members.slice(startIdx + 1), ...d.members.slice(0, startIdx + 1)].filter((m) => humans.includes(m));
    const next = ordered.find((m) => live && this.isConnected(live, m.id)) ?? ordered[0];
    if (next) {
      d.hostId = next.id;
      next.ready = true;
    }
  }

  // ---------------- chat & reactions ----------------

  private rateOk(map: Map<string, number[]>, uid: string, limit: number, windowMs: number) {
    const t = this.now();
    const arr = (map.get(uid) ?? []).filter((x) => t - x < windowMs);
    if (arr.length >= limit) {
      map.set(uid, arr);
      return false;
    }
    arr.push(t);
    map.set(uid, arr);
    return true;
  }

  async chatSend(user: SessionUser, p: { roomId: string; actionId: string; text: string }): Promise<Ack<ChatMessage>> {
    const live = this.rooms.get(p.roomId);
    if (!live) return { ok: false, error: 'ROOM_NOT_FOUND' };
    return this.enqueue(live, async () => {
      const d = live.data;
      const m = this.member(d, user.uid);
      if (!m || m.left) return { ok: false, error: 'NOT_MEMBER' };
      if (d.mode !== 'friends') return { ok: false, error: 'CHAT_DISABLED' };
      if (typeof p.actionId !== 'string') return { ok: false, error: 'BAD_REQUEST' };
      const dup = live.chatIds.get(`${user.uid}:${p.actionId}`);
      if (dup) return { ok: true, duplicate: true, data: dup };
      const text = String(p.text ?? '')
        .replace(/[\u0000-\u0008\u000b-\u001f\u007f]/g, '')
        .trim();
      if (!text) return { ok: false, error: 'CHAT_EMPTY' };
      if ([...text].length > CHAT_MAX_LEN) return { ok: false, error: 'CHAT_TOO_LONG' };
      if (!this.rateOk(live.chatRate, user.uid, CHAT_RATE.count, CHAT_RATE.windowMs)) return { ok: false, error: 'RATE_LIMIT' };
      let msg: ChatMessage;
      try {
        msg = await this.store.addChat({ roomId: d.id, userId: user.uid, name: m.name, text, ts: this.now() });
      } catch (e) {
        log('error', 'chat persist failed', { roomId: d.id, err: String(e) });
        return { ok: false, error: 'STORAGE_ERROR' };
      }
      live.chatIds.set(`${user.uid}:${p.actionId}`, msg);
      if (live.chatIds.size > 500) live.chatIds.delete(live.chatIds.keys().next().value!);
      this.emitAll(live, 'chat:message', msg);
      return { ok: true, data: msg };
    });
  }

  async chatHistory(user: SessionUser, roomId: string): Promise<Ack<ChatMessage[]>> {
    const live = this.rooms.get(roomId);
    if (!live) return { ok: false, error: 'ROOM_NOT_FOUND' };
    const m = this.member(live.data, user.uid);
    if (!m || m.left) return { ok: false, error: 'NOT_MEMBER' };
    if (live.data.mode !== 'friends') return { ok: true, data: [] };
    return { ok: true, data: await this.store.chatHistory(roomId, 100) };
  }

  react(user: SessionUser, p: { roomId: string; kind: ReactionKind; value: string }): Ack {
    const live = this.rooms.get(p.roomId);
    if (!live) return { ok: false, error: 'ROOM_NOT_FOUND' };
    const m = this.member(live.data, user.uid);
    if (!m || m.left) return { ok: false, error: 'NOT_MEMBER' };
    if (p.kind === 'emoji') {
      if (!QUICK_EMOJI.includes(p.value)) return { ok: false, error: 'BAD_REACTION' };
    } else if (p.kind === 'emotion') {
      if (m.avatar === 'tg' || !['1', '2'].includes(p.value)) return { ok: false, error: 'BAD_REACTION' };
    } else return { ok: false, error: 'BAD_REACTION' };
    if (!this.rateOk(live.reactRate, user.uid, 6, 10_000)) return { ok: false, error: 'RATE_LIMIT' };
    const r: Reaction = { roomId: p.roomId, from: user.uid, kind: p.kind, value: p.value, isBot: false, ts: this.now() };
    this.emitAll(live, 'room:reaction', r);
    return { ok: true };
  }

  /** Test helper */
  _live(roomId: string) {
    return this.rooms.get(roomId);
  }
}
