import { useSyncExternalStore } from 'react';
import type { Ack, ChatMessage, Reaction, RoomSnapshot } from '@durak/shared';
import { ERROR_TEXT_RU } from '@durak/shared';
import { inTelegram, startParam, tg } from './telegram';

export interface Me {
  id: string;
  name: string;
  photo: string | null;
}
export interface ServerConfig {
  devAuth: boolean;
  botUsername: string | null;
  miniAppShortName: string | null;
}

export interface Toast {
  id: number;
  text: string;
  kind: 'info' | 'error' | 'chat';
}

interface State {
  me: Me | null;
  config: ServerConfig | null;
  connected: boolean;
  everConnected: boolean;
  snap: RoomSnapshot | null;
  clockOffset: number;
  chat: ChatMessage[];
  unread: number;
  chatOpen: boolean;
  reactions: Reaction[];
  toasts: Toast[];
  mutedUsers: string[];
  mutePopups: boolean;
  authError: string | null;
  pendingStartParam: string | null;
  roomPending: boolean;
}

const SS = sessionStorage;
const LS = localStorage;

let state: State = {
  me: null,
  config: null,
  connected: false,
  everConnected: false,
  snap: null,
  clockOffset: 0,
  chat: [],
  unread: 0,
  chatOpen: false,
  reactions: [],
  toasts: [],
  mutedUsers: JSON.parse(LS.getItem('durak.muted') ?? '[]'),
  mutePopups: LS.getItem('durak.mutePopups') === '1',
  authError: null,
  pendingStartParam: startParam(),
  roomPending: false,
};
const listeners = new Set<() => void>();
function set(p: Partial<State>) {
  state = { ...state, ...p };
  listeners.forEach((l) => l());
}
export function useStore<T>(sel: (s: State) => T): T {
  return useSyncExternalStore(
    (l) => {
      listeners.add(l);
      return () => listeners.delete(l);
    },
    () => sel(state),
  );
}
export const getState = () => state;

let token: string | null = null;
let ws: WebSocket | null = null;
let wsRoom: string | null = null;
let backoff = 500;
let reqSeq = 0;
let retryTimer: ReturnType<typeof setTimeout> | null = null;
let pingTimer: ReturnType<typeof setInterval> | null = null;
let lastPong = 0;
const pending = new Map<number, (a: Ack<any>) => void>();
const openWaiters: (() => void)[] = [];
let toastSeq = 0;

export function toast(text: string, kind: Toast['kind'] = 'info', ms = 2600) {
  const t = { id: ++toastSeq, text, kind };
  set({ toasts: [...state.toasts, t].slice(-3) });
  setTimeout(() => set({ toasts: state.toasts.filter((x) => x.id !== t.id) }), ms);
}
export const errText = (code?: string) => (code && ERROR_TEXT_RU[code]) || `Ошибка: ${code ?? 'неизвестно'}`;

const uuid = () => (crypto.randomUUID ? crypto.randomUUID() : `${Date.now()}-${Math.random().toString(36).slice(2)}`);

// ---------------- auth ----------------

export async function loadConfig(): Promise<ServerConfig> {
  const r = await fetch('/api/config');
  const c = (await r.json()) as ServerConfig;
  set({ config: c });
  return c;
}

function onAuthed(t: string, me: Me) {
  token = t;
  set({ me, connected: true, authError: null });
  const roomId = SS.getItem('durak.room');
  if (roomId) openRoom(roomId);
}

/** Telegram auth inside Telegram; otherwise dev auth (local only). */
export async function authenticate(devName?: string): Promise<boolean> {
  const cached = SS.getItem('durak.session');
  if (cached) {
    const c = JSON.parse(cached);
    if (c.exp > Date.now()) {
      onAuthed(c.token, c.me);
      return true;
    }
  }
  let res: Response;
  if (inTelegram) {
    res = await fetch('/api/auth/telegram', { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ initData: tg!.initData }) });
  } else {
    if (!state.config?.devAuth) {
      set({ authError: 'Откройте приложение в Telegram' });
      return false;
    }
    if (!devName) return false;
    let deviceId = SS.getItem('durak.device');
    if (!deviceId) {
      deviceId = uuid().replace(/-/g, '');
      SS.setItem('durak.device', deviceId);
    }
    res = await fetch('/api/auth/dev', { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ name: devName, deviceId }) });
  }
  const j = await res.json().catch(() => ({ ok: false, error: 'NO_CONNECTION' }));
  if (!j.ok) {
    set({ authError: errText(j.error) });
    return false;
  }
  SS.setItem('durak.session', JSON.stringify({ token: j.token, me: j.user, exp: Date.now() + 11 * 3600_000 }));
  onAuthed(j.token, j.user);
  return true;
}

async function api<T>(path: string, body: object): Promise<Ack<T>> {
  try {
    const r = await fetch(path, { method: 'POST', headers: { 'content-type': 'application/json', authorization: `Bearer ${token}` }, body: JSON.stringify(body) });
    if (r.status === 401) {
      SS.removeItem('durak.session');
      location.reload();
    }
    return (await r.json()) as Ack<T>;
  } catch {
    return { ok: false, error: 'NO_CONNECTION' };
  }
}

// ---------------- room WebSocket ----------------

function openRoom(roomId: string) {
  if (wsRoom === roomId && ws) return;
  closeWs();
  wsRoom = roomId;
  SS.setItem('durak.room', roomId);
  set({ roomPending: true });
  backoff = 500;
  connectWs();
}

function closeWs() {
  wsRoom = null;
  if (retryTimer) clearTimeout(retryTimer);
  if (pingTimer) clearInterval(pingTimer);
  const w = ws;
  ws = null;
  try {
    w?.close(1000, 'leave');
  } catch {
    /* ignore */
  }
  failPending();
}

function failPending() {
  for (const [, res] of pending) res({ ok: false, error: 'NO_CONNECTION' });
  pending.clear();
}

function connectWs() {
  if (!wsRoom || !token) return;
  const roomId = wsRoom;
  const proto = location.protocol === 'https:' ? 'wss' : 'ws';
  const w = new WebSocket(`${proto}://${location.host}/ws?room=${roomId}&token=${encodeURIComponent(token)}`);
  ws = w;
  w.onopen = () => {
    if (ws !== w) return;
    backoff = 500;
    lastPong = Date.now();
    set({ connected: true, everConnected: true });
    openWaiters.splice(0).forEach((f) => f());
    loadChat(roomId);
    if (pingTimer) clearInterval(pingTimer);
    pingTimer = setInterval(() => {
      if (ws !== w) return;
      if (Date.now() - lastPong > 45_000) return w.close(4000, 'stale');
      try {
        w.send('{"t":"ping"}');
      } catch {
        /* closing */
      }
    }, 20_000);
  };
  w.onmessage = (e) => {
    let m: any;
    try {
      m = JSON.parse(String(e.data));
    } catch {
      return;
    }
    if (m.t === 'pong') lastPong = Date.now();
    else if (m.t === 'ack') {
      const res = pending.get(m.id);
      pending.delete(m.id);
      res?.(m.a);
    } else if (m.t === 'ev') onEvent(m.ev, m.p);
  };
  w.onclose = (e) => {
    if (ws !== w) return;
    ws = null;
    if (pingTimer) clearInterval(pingTimer);
    failPending();
    if (e.code === 4401) {
      SS.removeItem('durak.session');
      location.reload();
      return;
    }
    if (e.code === 4404) {
      leaveLocal();
      return;
    }
    set({ connected: false });
    if (wsRoom === roomId) {
      retryTimer = setTimeout(connectWs, backoff);
      backoff = Math.min(backoff * 2, 5000);
    }
  };
}

/** Drop a socket we believe is dead and reconnect at once (don't wait for the browser's close timeout). */
function forceReconnect(w: WebSocket) {
  if (ws !== w) return;
  ws = null;
  w.onclose = null;
  try {
    w.close(4000, 'stale');
  } catch {
    /* ignore */
  }
  if (pingTimer) clearInterval(pingTimer);
  failPending();
  set({ connected: false });
  backoff = 500;
  connectWs();
}

/** After the app returns from background (Telegram minimized, screen off), verify the socket in ~3 s. */
function checkAlive() {
  if (!wsRoom || !token) return;
  const w = ws;
  if (!w) {
    if (retryTimer) clearTimeout(retryTimer);
    backoff = 500;
    return connectWs();
  }
  if (w.readyState !== WebSocket.OPEN) return;
  const sentAt = Date.now();
  try {
    w.send('{"t":"ping"}');
  } catch {
    return forceReconnect(w);
  }
  setTimeout(() => {
    if (ws === w && lastPong < sentAt) forceReconnect(w);
  }, 3500);
}
if (typeof document !== 'undefined') {
  document.addEventListener('visibilitychange', () => document.visibilityState === 'visible' && checkAlive());
  window.addEventListener('online', checkAlive);
  window.addEventListener('focus', checkAlive);
}

function onEvent(ev: string, p: any) {
  switch (ev) {
    case 'state:sync':
      return applySnap(p as RoomSnapshot);
    case 'chat:message': {
      const m = p as ChatMessage;
      if (state.snap?.roomId !== m.roomId || state.chat.some((x) => x.id === m.id)) return;
      const mine = m.userId === state.me?.id;
      const muted = state.mutedUsers.includes(m.userId);
      set({ chat: [...state.chat, m].slice(-200), unread: state.chatOpen || mine || muted ? state.unread : state.unread + 1 });
      if (!state.chatOpen && !mine && !muted && !state.mutePopups) toast(`${m.name}: ${m.text.slice(0, 80)}`, 'chat', 3500);
      return;
    }
    case 'room:reaction': {
      const r = p as Reaction;
      if (state.snap?.roomId !== r.roomId || state.mutedUsers.includes(r.from)) return;
      set({ reactions: [...state.reactions.filter((x) => x.from !== r.from), r] });
      setTimeout(() => set({ reactions: state.reactions.filter((x) => x !== r) }), 3000);
      return;
    }
    case 'room:closed':
      toast('Стол закрыт', 'error');
      return leaveLocal();
    case 'room:error':
      toast(errText(p?.error), 'error');
      return leaveLocal();
  }
}

function applySnap(s: RoomSnapshot) {
  const cur = state.snap;
  if (cur && cur.roomId === s.roomId && s.version < cur.version) return;
  if (!cur || cur.roomId !== s.roomId) set({ chat: [], unread: 0, reactions: [] });
  set({ snap: s, clockOffset: s.serverNow - Date.now(), roomPending: false });
}

function waitOpen(ms: number): Promise<boolean> {
  if (ws && ws.readyState === WebSocket.OPEN) return Promise.resolve(true);
  return new Promise((res) => {
    const t = setTimeout(() => res(false), ms);
    openWaiters.push(() => {
      clearTimeout(t);
      res(true);
    });
  });
}

export async function emit<T = unknown>(ev: string, p: object, timeoutMs = 8000): Promise<Ack<T>> {
  if (!wsRoom) return { ok: false, error: 'NO_ROOM' };
  if (!(await waitOpen(timeoutMs))) return { ok: false, error: 'TIMEOUT' };
  const id = ++reqSeq;
  return new Promise((res) => {
    const t = setTimeout(() => {
      pending.delete(id);
      res({ ok: false, error: 'TIMEOUT' });
    }, timeoutMs);
    pending.set(id, (a) => {
      clearTimeout(t);
      res(a as Ack<T>);
    });
    try {
      ws!.send(JSON.stringify({ t: 'req', id, ev, p }));
    } catch {
      pending.delete(id);
      clearTimeout(t);
      res({ ok: false, error: 'TIMEOUT' });
    }
  });
}

/** Room command with actionId + expectedVersion. Retries the SAME actionId after a dropped connection (idempotent). */
export async function cmd(ev: string, extra: object = {}, { silent = false } = {}): Promise<Ack> {
  const s = state.snap;
  if (!s) return { ok: false, error: 'NO_ROOM' };
  const payload = { roomId: s.roomId, actionId: uuid(), expectedVersion: s.version, ...extra };
  let a = await emit(ev, payload, 6000);
  if (a.error === 'TIMEOUT' || a.error === 'NO_CONNECTION') {
    if (ws) forceReconnect(ws); // the socket is probably dead — reconnect and retry the SAME actionId once
    a = await emit(ev, payload, 6000);
  }
  if (!a.ok && !silent) toast(errText(a.error), 'error');
  return a;
}

export async function createRoom(p: object): Promise<Ack<{ roomId: string }>> {
  const body = { actionId: uuid(), ...p };
  let a = await api<{ roomId: string }>('/api/rooms', body);
  if (a.error === 'NO_CONNECTION') a = await api<{ roomId: string }>('/api/rooms', body);
  if (!a.ok) toast(errText(a.error), 'error');
  else openRoom(a.data!.roomId);
  return a;
}

export async function joinRoom(inviteToken: string, avatar?: string) {
  const a = await api<{ roomId: string }>('/api/join', { inviteToken, avatar });
  if (!a.ok) toast(errText(a.error), 'error');
  else openRoom(a.data!.roomId);
  return a;
}

export async function loadChat(roomId: string) {
  const a = await emit<ChatMessage[]>('chat:history', { roomId });
  if (a.ok && a.data && state.snap?.roomId === roomId) set({ chat: a.data });
}

export async function sendChat(text: string) {
  const s = state.snap;
  if (!s) return false;
  const a = await emit('chat:send', { roomId: s.roomId, actionId: uuid(), text });
  if (!a.ok) toast(errText(a.error), 'error');
  return a.ok;
}

export async function react(kind: 'emoji' | 'emotion', value: string) {
  const s = state.snap;
  if (!s) return;
  const a = await emit('chat:react', { roomId: s.roomId, kind, value });
  if (!a.ok) toast(errText(a.error), 'error');
}

export function setChatOpen(open: boolean) {
  set({ chatOpen: open, unread: open ? 0 : state.unread });
}
export function toggleMuteUser(uid: string) {
  const m = state.mutedUsers.includes(uid) ? state.mutedUsers.filter((x) => x !== uid) : [...state.mutedUsers, uid];
  LS.setItem('durak.muted', JSON.stringify(m));
  set({ mutedUsers: m });
}
export function toggleMutePopups() {
  LS.setItem('durak.mutePopups', state.mutePopups ? '0' : '1');
  set({ mutePopups: !state.mutePopups });
}

export async function leaveRoom() {
  if (state.snap && state.snap.status !== 'closed') await cmd('room:leave', {}, { silent: true });
  leaveLocal();
}
export function leaveLocal() {
  closeWs();
  SS.removeItem('durak.room');
  set({ snap: null, chat: [], unread: 0, reactions: [], chatOpen: false, connected: true, roomPending: false });
}
export function consumeStartParam(): string | null {
  const p = state.pendingStartParam;
  if (p) {
    set({ pendingStartParam: null });
    const u = new URL(location.href);
    u.searchParams.delete('join');
    u.searchParams.delete('startapp');
    history.replaceState(null, '', u.toString());
  }
  return p;
}

export function inviteLink(token: string): string {
  const c = state.config;
  if (c?.botUsername) {
    return c.miniAppShortName ? `https://t.me/${c.botUsername}/${c.miniAppShortName}?startapp=${token}` : `https://t.me/${c.botUsername}?startapp=${token}`;
  }
  return `${location.origin}/?join=${token}`;
}
