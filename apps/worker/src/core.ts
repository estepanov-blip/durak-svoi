/**
 * Authoritative logic of ONE room. Platform-agnostic: the Durable Object provides storage, sockets and alarms
 * through CoreDeps, unit tests provide fakes. Everything is synchronous — a Durable Object processes one
 * event at a time and its SQLite storage is synchronous, so commands of a room are naturally serialized.
 */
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
  GameCommandName,
  GameEvent,
  QUICK_EMOJI,
  Reaction,
  RoomMode,
  RoomSnapshot,
  RuleError,
  Rules,
  applyAction,
  applyTimeout,
  awaited,
  chooseBotAction,
  commandToAction,
  createGame,
  defaultAction,
  maxPlayersForDeck,
  sanitizeRules,
  validateRules,
  viewFor,
} from '@durak/shared';
import type { Conn, CoreDeps, CoreOptions, Job, Member, RoomData, SessionUser } from './types.js';

export class AppError extends Error {
  constructor(public code: string) {
    super(code);
  }
}

const BOT_NAMES: Record<BotProfile, string> = { masha: 'Маша', meglin: 'Меглин', matthew: 'Мэттью' };
const CHAR_IDS = CHARACTERS.map((c) => c.id) as string[];
const isAvatar = (a: unknown): a is AvatarChoice => a === 'tg' || CHAR_IDS.includes(a as string);

interface Ctx {
  events: GameEvent[];
  gameChanged: boolean;
}

export const DEFAULT_CORE_OPTIONS: CoreOptions = {
  botDelayMs: [400, 1000],
  absentAutoMs: 120_000,
  roomCloseMs: 600_000,
  closedPurgeMs: 7 * 24 * 3600_000,
};

export interface CreateParams {
  roomId: string;
  actionId: string;
  user: SessionUser;
  mode: RoomMode;
  rules: Rules;
  bots?: BotProfile[];
  avatar?: AvatarChoice;
}

export class RoomCore {
  d: RoomData | null;
  private chatIds = new Map<string, ChatMessage>();
  private chatRate = new Map<string, number[]>();
  private reactRate = new Map<string, number[]>();
  private lastBotReaction = 0;

  constructor(private deps: CoreDeps, data: RoomData | null, private opt: CoreOptions = DEFAULT_CORE_OPTIONS) {
    this.d = data;
  }

  // ---------------- helpers ----------------

  private member(d: RoomData, uid: string) {
    return d.members.find((m) => m.id === uid);
  }
  private humans(d: RoomData) {
    return d.members.filter((m) => !m.isBot && !m.left);
  }
  isConnected(uid: string) {
    return this.deps.conns().some((c) => c.user.uid === uid);
  }
  isActiveMember(uid: string) {
    const m = this.d && this.member(this.d, uid);
    return !!m && !m.left && this.d!.status !== 'closed';
  }

  inviteToken(d = this.d!) {
    return `${d.id}-${d.inviteSecret}`;
  }

  snapshotFor(uid: string): RoomSnapshot {
    const d = this.d!;
    return {
      roomId: d.id,
      code: d.code,
      mode: d.mode,
      status: d.status,
      version: d.version,
      hostId: d.hostId,
      inviteToken: d.mode === 'friends' ? this.inviteToken(d) : null,
      rules: { ...d.rules },
      members: d.members.map((m) => ({
        id: m.id,
        name: m.name,
        avatar: m.avatar,
        photoUrl: m.avatar === 'tg' ? m.photoUrl : null,
        isBot: m.isBot,
        botProfile: m.botProfile,
        ready: m.isBot ? true : m.ready,
        connected: m.isBot ? true : this.isConnected(m.id),
        isHost: m.id === d.hostId,
        left: m.left,
      })),
      game: d.game ? viewFor(d.game, uid) : null,
      deadline: d.deadline,
      serverNow: this.deps.now(),
      results: d.results,
    };
  }

  broadcast() {
    for (const c of this.deps.conns()) if (this.isActiveMember(c.user.uid)) c.send('state:sync', this.snapshotFor(c.user.uid));
  }
  private emitAll(ev: string, payload: unknown) {
    for (const c of this.deps.conns()) if (this.isActiveMember(c.user.uid)) c.send(ev, payload);
  }
  private sendTo(uid: string) {
    for (const c of this.deps.conns()) if (c.user.uid === uid) c.send('state:sync', this.snapshotFor(uid));
  }

  /**
   * Command pipeline: membership → idempotency (actionId) → version check → mutate a draft →
   * persist transactionally → commit in memory → personal snapshots.
   */
  private exec(
    userId: string | null,
    o: { actionId: string; expectedVersion?: number; requireVersion?: number; type: string; payload?: unknown; allowNonMember?: boolean },
    mutate: (d: RoomData, ctx: Ctx) => void,
  ): Ack {
    const d0 = this.d;
    if (!d0 || d0.status === 'closed') return { ok: false, error: 'ROOM_NOT_FOUND' };
    if (userId && !o.allowNonMember) {
      const m = this.member(d0, userId);
      if (!m || m.left) return { ok: false, error: 'NOT_MEMBER' };
    }
    if (d0.recentActions.includes(o.actionId)) return { ok: true, duplicate: true, version: d0.version };
    if (o.expectedVersion !== undefined && o.expectedVersion !== d0.version) {
      if (userId) this.sendTo(userId);
      return { ok: false, error: 'VERSION_MISMATCH', version: d0.version };
    }
    if (o.requireVersion !== undefined && o.requireVersion !== d0.version) return { ok: false, error: 'STALE' };

    const d = structuredClone(d0);
    const ctx: Ctx = { events: [], gameChanged: false };
    try {
      mutate(d, ctx);
    } catch (e) {
      if (e instanceof RuleError || e instanceof AppError) return { ok: false, error: e.code, version: d0.version };
      console.error(JSON.stringify({ level: 'error', msg: 'mutate failed', type: o.type, err: String(e) }));
      return { ok: false, error: 'INTERNAL' };
    }
    const t = this.deps.now();
    d.version = d0.version + 1;
    d.updatedAt = t;
    d.recentActions = [...d0.recentActions, o.actionId].slice(-200);
    if (ctx.gameChanged) d.deadline = d.status === 'playing' && d.rules.turnSeconds > 0 ? t + d.rules.turnSeconds * 1000 : null;
    if (d.status !== 'playing') d.deadline = null;
    this.syncPresence(d);
    d.job = this.planJob(d);
    try {
      this.deps.persist(d, { actionId: o.actionId, userId, type: o.type, payload: o.payload, version: d.version });
    } catch (e) {
      console.error(JSON.stringify({ level: 'error', msg: 'persist failed', type: o.type, err: String(e) }));
      return { ok: false, error: 'STORAGE_ERROR' };
    }
    this.d = d;
    this.afterCommit(ctx);
    return { ok: true, version: d.version };
  }

  private afterCommit(ctx: Ctx) {
    const d = this.d!;
    if (d.status === 'closed') {
      for (const c of this.deps.conns()) {
        c.send('room:closed', { roomId: d.id, reason: 'closed' });
        c.close(4404, 'closed');
      }
      this.deps.deleteChat();
      this.deps.setAlarm(d.job?.at ?? null);
      return;
    }
    // members who left: stop sending and close their sockets
    for (const c of this.deps.conns())
      if (!this.isActiveMember(c.user.uid)) {
        c.send('room:left', { roomId: d.id });
        c.close(4404, 'left');
      }
    if (ctx.events.length) this.emitAll('game:events', { roomId: d.id, version: d.version, events: ctx.events });
    this.broadcast();
    if (ctx.events.length) this.botReactions(ctx.events);
    this.deps.setAlarm(d.job?.at ?? null);
  }

  private syncPresence(d: RoomData) {
    const t = this.deps.now();
    for (const m of d.members) {
      if (m.isBot) continue;
      if (this.isConnected(m.id)) m.disconnectedAt = null;
      else if (m.disconnectedAt === null) m.disconnectedAt = t;
    }
    const anyone = this.humans(d).some((h) => this.isConnected(h.id));
    if (anyone) d.emptySince = null;
    else if (d.emptySince === null) d.emptySince = t;
  }

  /** Save non-versioned changes (presence, schedule) and re-arm the alarm. */
  private saveQuiet() {
    const d = this.d!;
    this.syncPresence(d);
    d.job = this.planJob(d);
    try {
      this.deps.persist(d, null);
    } catch (e) {
      console.error(JSON.stringify({ level: 'error', msg: 'persist(quiet) failed', err: String(e) }));
    }
    this.deps.setAlarm(d.job?.at ?? null);
  }

  // ---------------- scheduling ----------------

  private planJob(d: RoomData): Job | null {
    const t = this.deps.now();
    if (d.status === 'closed') return { at: d.updatedAt + this.opt.closedPurgeMs, kind: 'purge', version: d.version };
    const c: Job[] = [];
    if (d.emptySince !== null) c.push({ at: d.emptySince + this.opt.roomCloseMs, kind: 'close', version: d.version });
    if (d.status === 'playing' && d.game && d.game.phase !== 'game_end') {
      if (d.deadline) c.push({ at: d.deadline, kind: 'timeout', version: d.version });
      const keep = d.job && d.job.version === d.version && d.job.kind === 'bot' ? d.job : null;
      const [lo, hi] = this.opt.botDelayMs;
      for (const pid of awaited(d.game)) {
        const m = this.member(d, pid);
        if (!m) continue;
        if (m.isBot) c.push(keep && keep.pid === pid ? keep : { at: t + lo + Math.floor(Math.random() * (hi - lo + 1)), kind: 'bot', pid, version: d.version });
        else if (m.left) c.push({ at: t + 300, kind: 'auto', pid, version: d.version });
        else if (!d.deadline && !this.isConnected(pid)) c.push({ at: (m.disconnectedAt ?? t) + this.opt.absentAutoMs, kind: 'auto', pid, version: d.version });
      }
    }
    if (!c.length) return null;
    c.sort((a, b) => a.at - b.at);
    return c[0];
  }

  /** Durable Object alarm entry point. */
  onAlarm() {
    const d = this.d;
    if (!d) return;
    const job = d.job;
    const t = this.deps.now();
    if (!job) return this.saveQuiet();
    if (t < job.at) return this.deps.setAlarm(job.at);
    if (job.kind === 'purge') {
      this.deps.deleteAll();
      this.d = null;
      return;
    }
    let r: Ack;
    if (job.kind === 'close') {
      r = this.exec(null, { actionId: `sys:close:${t}`, type: 'sys:close' }, (dd) => {
        dd.status = 'closed';
      });
    } else r = this.fire(job);
    if (!r.ok) this.saveQuiet();
  }

  private fire(job: Job): Ack {
    const actionId = `sys:${job.kind}:${job.version}:${job.pid ?? ''}`;
    return this.exec(null, { actionId, requireVersion: job.version, type: `sys:${job.kind}`, payload: { pid: job.pid } }, (d, ctx) => {
      const g = d.game;
      if (!g || d.status !== 'playing') throw new AppError('NOOP');
      if (job.kind === 'timeout') {
        const r = applyTimeout(g);
        if (!r.events.length) throw new AppError('NOOP');
        this.applyGame(d, ctx, r.state, r.events);
        return;
      }
      const pid = job.pid!;
      let action: GameAction | null;
      if (job.kind === 'bot') {
        // the bot gets only its personal view — the same object a human client receives
        action = chooseBotAction(viewFor(g, pid), this.member(d, pid)!.botProfile!);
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
    const g = createGame(d.rules, seats, this.deps.rng);
    d.status = 'playing';
    d.results = null;
    d.game = g;
    ctx.gameChanged = true;
    ctx.events.push({ type: 'round', attacker: g.attacker, defender: g.defender });
  }

  private botReactions(events: GameEvent[]) {
    const d = this.d!;
    const t = this.deps.now();
    if (t - this.lastBotReaction < 2500) return;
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
    if (!r) return;
    this.lastBotReaction = t;
    const reaction: Reaction = { roomId: d.id, from: r.bot.id, kind: 'emotion', value: r.emotion, text: r.text, isBot: true, ts: t };
    this.emitAll('room:reaction', reaction);
  }

  // ---------------- connections ----------------

  /** Error code if this user may not open a socket to the room. */
  connectError(user: SessionUser): string | null {
    if (!this.d || this.d.status === 'closed') return 'ROOM_NOT_FOUND';
    if (!this.isActiveMember(user.uid)) return 'NOT_MEMBER';
    return null;
  }

  /** Returns an error code if the connection must be rejected. */
  onConnect(conn: Conn): string | null {
    const err = this.connectError(conn.user);
    if (err) return err;
    this.saveQuiet();
    this.broadcast(); // includes the new connection; presence changed for others
    return null;
  }

  onDisconnect() {
    if (!this.d || this.d.status === 'closed') return;
    this.saveQuiet();
    this.broadcast();
  }

  // ---------------- HTTP-level commands (before the socket exists) ----------------

  create(p: CreateParams): Ack<{ roomId: string }> {
    if (this.d) {
      // idempotent: the room id is derived from (user, actionId)
      if (this.d.recentActions.includes(p.actionId) && this.d.members.some((m) => m.id === p.user.uid)) return { ok: true, duplicate: true, data: { roomId: this.d.id } };
      return { ok: false, error: 'ROOM_EXISTS' };
    }
    if (p.mode !== 'practice' && p.mode !== 'friends') return { ok: false, error: 'BAD_MODE' };
    const rerr = validateRules(p.rules);
    if (rerr) return { ok: false, error: rerr };
    const rules = sanitizeRules(p.rules);
    const bots = Array.isArray(p.bots) ? p.bots.filter((b) => CHAR_IDS.includes(b)) : [];
    if (p.mode === 'practice') {
      if (bots.length < 1 || bots.length > 5) return { ok: false, error: 'BOTS_COUNT' };
      if (1 + bots.length > maxPlayersForDeck(rules.deckSize)) return { ok: false, error: 'RULES_DECK_PLAYERS' };
      rules.maxPlayers = 1 + bots.length;
    } else if (bots.length) return { ok: false, error: 'BOTS_ONLY_IN_LOBBY' };

    const t = this.deps.now();
    const d: RoomData = {
      id: p.roomId,
      code: String(1000 + Math.floor(this.deps.rng() * 9000)),
      mode: p.mode,
      status: 'lobby',
      version: 0,
      hostId: p.user.uid,
      inviteSecret: this.deps.randomHex(12),
      rules,
      members: [this.newHuman(p.user, isAvatar(p.avatar) ? p.avatar : p.user.photo ? 'tg' : 'masha', true)],
      game: null,
      deadline: null,
      results: null,
      gamesPlayed: 0,
      durakCount: {},
      recentActions: [],
      createdAt: t,
      updatedAt: t,
      emptySince: null,
      job: null,
    };
    const counts: Record<string, number> = {};
    for (const b of bots) d.members.push(this.newBot(b, counts));
    this.d = d;
    const ack = this.exec(p.user.uid, { actionId: p.actionId, type: 'room:create', payload: { mode: p.mode, rules, bots } }, (dd, ctx) => {
      if (dd.mode === 'practice') this.startGame(dd, ctx);
    });
    if (!ack.ok) {
      this.d = null;
      return ack as Ack<{ roomId: string }>;
    }
    return { ok: true, data: { roomId: d.id }, version: ack.version };
  }

  join(user: SessionUser, p: { secret: string; avatar?: AvatarChoice }): Ack<{ roomId: string }> {
    const d = this.d;
    if (!d || d.mode !== 'friends' || d.status === 'closed' || !safeEqual(p.secret, d.inviteSecret)) return { ok: false, error: 'INVITE_INVALID' };
    const ack = this.exec(user.uid, { actionId: `join:${user.uid}:${d.version}`, type: 'room:join', allowNonMember: true }, (dd) => {
      const existing = this.member(dd, user.uid);
      if (existing && !existing.left) throw new AppError('ALREADY_MEMBER');
      if (existing && existing.left) {
        if (dd.status !== 'playing') throw new AppError('GAME_IN_PROGRESS');
        existing.left = false; // back to own seat
        return;
      }
      if (dd.status !== 'lobby') throw new AppError('GAME_IN_PROGRESS');
      if (dd.members.filter((m) => !m.left).length >= dd.rules.maxPlayers) throw new AppError('ROOM_FULL');
      dd.members.push(this.newHuman(user, isAvatar(p.avatar) ? p.avatar : user.photo ? 'tg' : 'masha', false));
    });
    if (!ack.ok && ack.error !== 'ALREADY_MEMBER') return ack as Ack<{ roomId: string }>;
    return { ok: true, data: { roomId: d.id } };
  }

  private newHuman(user: SessionUser, avatar: AvatarChoice, ready: boolean): Member {
    return { id: user.uid, name: user.name, photoUrl: user.photo, avatar, isBot: false, botProfile: null, ready, left: false, disconnectedAt: null };
  }
  private newBot(profile: BotProfile, counts: Record<string, number>): Member {
    counts[profile] = (counts[profile] ?? 0) + 1;
    const n = counts[profile];
    return {
      id: `bot:${profile}:${this.deps.randomHex(4)}`,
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

  // ---------------- socket commands ----------------

  /** Dispatches a request from a connected member. */
  handle(user: SessionUser, ev: string, p: any): Ack<any> {
    if (!p || typeof p !== 'object') return { ok: false, error: 'BAD_REQUEST' };
    const cmdOk = typeof p.actionId === 'string' && p.actionId.length > 0 && p.actionId.length <= 80 && Number.isInteger(p.expectedVersion);
    const base = () => ({ actionId: p.actionId as string, expectedVersion: p.expectedVersion as number });
    const need = (f: () => Ack<any>) => (cmdOk ? f() : { ok: false, error: 'BAD_REQUEST' });
    switch (ev) {
      case 'state:sync':
        return this.isActiveMember(user.uid) ? { ok: true, data: this.snapshotFor(user.uid) } : { ok: false, error: 'NOT_MEMBER' };
      case 'room:ready':
        return need(() =>
          this.exec(user.uid, { ...base(), type: ev, payload: { ready: !!p.ready } }, (d) => {
            if (d.status !== 'lobby') throw new AppError('GAME_IN_PROGRESS');
            this.member(d, user.uid)!.ready = !!p.ready;
          }),
        );
      case 'room:avatar':
        return need(() =>
          this.exec(user.uid, { ...base(), type: ev, payload: { avatar: p.avatar } }, (d) => {
            if (!isAvatar(p.avatar)) throw new AppError('BAD_AVATAR');
            this.member(d, user.uid)!.avatar = p.avatar;
          }),
        );
      case 'room:settings':
        return need(() =>
          this.exec(user.uid, { ...base(), type: ev, payload: { rules: p.rules } }, (d) => {
            if (d.hostId !== user.uid) throw new AppError('NOT_HOST');
            if (d.status !== 'lobby') throw new AppError('GAME_IN_PROGRESS');
            if (d.mode !== 'friends') throw new AppError('BAD_MODE');
            const err = validateRules(p.rules);
            if (err) throw new AppError(err);
            const rules = sanitizeRules(p.rules);
            if (d.members.filter((m) => !m.left).length > rules.maxPlayers) throw new AppError('CAPACITY_BELOW_MEMBERS');
            d.rules = rules;
            for (const m of d.members) if (!m.isBot && m.id !== d.hostId) m.ready = false;
          }),
        );
      case 'room:addBot':
        return need(() =>
          this.exec(user.uid, { ...base(), type: ev, payload: { profile: p.profile } }, (d) => {
            if (d.hostId !== user.uid) throw new AppError('NOT_HOST');
            if (d.status !== 'lobby') throw new AppError('GAME_IN_PROGRESS');
            if (!CHAR_IDS.includes(p.profile)) throw new AppError('BAD_PROFILE');
            if (d.members.filter((m) => !m.left).length >= d.rules.maxPlayers) throw new AppError('ROOM_FULL');
            const counts: Record<string, number> = {};
            for (const m of d.members) if (m.botProfile) counts[m.botProfile] = (counts[m.botProfile] ?? 0) + 1;
            d.members.push(this.newBot(p.profile, counts));
          }),
        );
      case 'room:removeBot':
        return need(() =>
          this.exec(user.uid, { ...base(), type: ev, payload: { botId: p.botId } }, (d) => {
            if (d.hostId !== user.uid) throw new AppError('NOT_HOST');
            if (d.status !== 'lobby') throw new AppError('GAME_IN_PROGRESS');
            const i = d.members.findIndex((m) => m.id === p.botId && m.isBot);
            if (i < 0) throw new AppError('BOT_NOT_FOUND');
            d.members.splice(i, 1);
          }),
        );
      case 'room:start':
        return need(() =>
          this.exec(user.uid, { ...base(), type: ev }, (d, ctx) => {
            if (d.hostId !== user.uid) throw new AppError('NOT_HOST');
            if (d.status !== 'lobby') throw new AppError('GAME_IN_PROGRESS');
            const humans = this.humans(d);
            if (d.mode === 'friends' && humans.length < 2) throw new AppError('NOT_ENOUGH_PLAYERS');
            if (humans.some((h) => h.id !== d.hostId && !h.ready)) throw new AppError('NOT_ALL_READY');
            const count = d.members.filter((m) => !m.left).length;
            if (count < 2 || count > d.rules.maxPlayers || count > maxPlayersForDeck(d.rules.deckSize)) throw new AppError('PLAYERS_COUNT');
            this.startGame(d, ctx);
          }),
        );
      case 'room:rematch':
        return need(() =>
          this.exec(user.uid, { ...base(), type: ev }, (d, ctx) => {
            if (d.status !== 'results') throw new AppError('NO_RESULTS');
            d.members = d.members.filter((m) => !m.left);
            this.ensureHost(d);
            if (d.mode === 'practice') return this.startGame(d, ctx);
            d.status = 'lobby';
            d.game = null;
            d.results = null;
            for (const m of d.members) if (!m.isBot) m.ready = m.id === d.hostId;
          }),
        );
      case 'room:leave':
        if (typeof p.actionId !== 'string') return { ok: false, error: 'BAD_REQUEST' };
        return this.exec(user.uid, { actionId: p.actionId, type: ev }, (d) => {
          const m = this.member(d, user.uid)!;
          if (d.status === 'playing') m.left = true;
          else d.members = d.members.filter((x) => x.id !== user.uid);
          if (!this.humans(d).length) {
            d.status = 'closed';
            return;
          }
          this.ensureHost(d, user.uid);
        });
      case 'game:attack':
      case 'game:defend':
      case 'game:transfer':
      case 'game:pass':
      case 'game:take': {
        const action = commandToAction(ev as GameCommandName, p);
        return need(() =>
          this.exec(user.uid, { ...base(), type: ev, payload: action }, (d, ctx) => {
            if (d.status !== 'playing' || !d.game) throw new AppError('NO_GAME');
            const r = applyAction(d.game, user.uid, action);
            this.applyGame(d, ctx, r.state, r.events);
          }),
        );
      }
      case 'chat:send':
        return this.chatSend(user, p);
      case 'chat:history':
        if (!this.isActiveMember(user.uid)) return { ok: false, error: 'NOT_MEMBER' };
        return { ok: true, data: this.d!.mode === 'friends' ? this.deps.chatHistory(100) : [] };
      case 'chat:react':
        return this.react(user, p);
      default:
        return { ok: false, error: 'UNKNOWN_COMMAND' };
    }
  }

  private ensureHost(d: RoomData, leaving?: string) {
    const host = this.member(d, d.hostId);
    if (host && !host.left && !host.isBot) return;
    const humans = this.humans(d);
    const startIdx = Math.max(0, d.members.findIndex((m) => m.id === d.hostId));
    const ordered = [...d.members.slice(startIdx + 1), ...d.members.slice(0, startIdx + 1)].filter((m) => humans.includes(m));
    const next = ordered.find((m) => m.id !== leaving && this.isConnected(m.id)) ?? ordered[0];
    if (next) {
      d.hostId = next.id;
      next.ready = true;
    }
  }

  private rateOk(map: Map<string, number[]>, uid: string, limit: number, windowMs: number) {
    const t = this.deps.now();
    const arr = (map.get(uid) ?? []).filter((x) => t - x < windowMs);
    if (arr.length >= limit) {
      map.set(uid, arr);
      return false;
    }
    arr.push(t);
    map.set(uid, arr);
    return true;
  }

  private chatSend(user: SessionUser, p: any): Ack<ChatMessage> {
    const d = this.d;
    if (!d) return { ok: false, error: 'ROOM_NOT_FOUND' };
    const m = this.member(d, user.uid);
    if (!m || m.left) return { ok: false, error: 'NOT_MEMBER' };
    if (d.mode !== 'friends') return { ok: false, error: 'CHAT_DISABLED' };
    if (typeof p.actionId !== 'string' || p.actionId.length > 80) return { ok: false, error: 'BAD_REQUEST' };
    const dup = this.chatIds.get(`${user.uid}:${p.actionId}`);
    if (dup) return { ok: true, duplicate: true, data: dup };
    const text = String(p.text ?? '')
      .replace(/[\u0000-\u0008\u000b-\u001f\u007f]/g, '')
      .trim();
    if (!text) return { ok: false, error: 'CHAT_EMPTY' };
    if ([...text].length > CHAT_MAX_LEN) return { ok: false, error: 'CHAT_TOO_LONG' };
    if (!this.rateOk(this.chatRate, user.uid, CHAT_RATE.count, CHAT_RATE.windowMs)) return { ok: false, error: 'RATE_LIMIT' };
    let msg: ChatMessage;
    try {
      msg = this.deps.addChat({ roomId: d.id, userId: user.uid, name: m.name, text, ts: this.deps.now() });
    } catch {
      return { ok: false, error: 'STORAGE_ERROR' };
    }
    this.chatIds.set(`${user.uid}:${p.actionId}`, msg);
    if (this.chatIds.size > 500) this.chatIds.delete(this.chatIds.keys().next().value!);
    this.emitAll('chat:message', msg);
    return { ok: true, data: msg };
  }

  private react(user: SessionUser, p: any): Ack {
    const d = this.d;
    if (!d) return { ok: false, error: 'ROOM_NOT_FOUND' };
    const m = this.member(d, user.uid);
    if (!m || m.left) return { ok: false, error: 'NOT_MEMBER' };
    const value = String(p.value ?? '');
    if (p.kind === 'emoji') {
      if (!QUICK_EMOJI.includes(value)) return { ok: false, error: 'BAD_REACTION' };
    } else if (p.kind === 'emotion') {
      if (m.avatar === 'tg' || !['1', '2'].includes(value)) return { ok: false, error: 'BAD_REACTION' };
    } else return { ok: false, error: 'BAD_REACTION' };
    if (!this.rateOk(this.reactRate, user.uid, 6, 10_000)) return { ok: false, error: 'RATE_LIMIT' };
    const r: Reaction = { roomId: d.id, from: user.uid, kind: p.kind, value, isBot: false, ts: this.deps.now() };
    this.emitAll('room:reaction', r);
    return { ok: true };
  }
}

export function safeEqual(a: unknown, b: string): boolean {
  if (typeof a !== 'string' || a.length !== b.length) return false;
  let x = 0;
  for (let i = 0; i < a.length; i++) x |= a.charCodeAt(i) ^ b.charCodeAt(i);
  return x === 0;
}
