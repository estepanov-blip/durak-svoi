import { io, Socket } from 'socket.io-client';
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

let socket: Socket | null = null;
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

/** Telegram auth inside Telegram; otherwise dev auth (local only). */
export async function authenticate(devName?: string): Promise<boolean> {
  const cached = SS.getItem('durak.session');
  if (cached) {
    const c = JSON.parse(cached);
    if (c.exp > Date.now()) {
      set({ me: c.me });
      connect(c.token);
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
  const j = await res.json();
  if (!j.ok) {
    set({ authError: errText(j.error) });
    return false;
  }
  SS.setItem('durak.session', JSON.stringify({ token: j.token, me: j.user, exp: Date.now() + 11 * 3600_000 }));
  set({ me: j.user, authError: null });
  connect(j.token);
  return true;
}

// ---------------- socket ----------------

function connect(token: string) {
  socket?.close();
  socket = io({ auth: { token }, transports: ['websocket', 'polling'], reconnectionDelay: 500, reconnectionDelayMax: 4000 });
  socket.on('connect', async () => {
    set({ connected: true, everConnected: true });
    const roomId = state.snap?.roomId ?? SS.getItem('durak.room');
    if (roomId) {
      const a = await emit<RoomSnapshot>('room:resume', { roomId });
      if (a.ok && a.data) {
        applySnap(a.data);
        loadChat(roomId);
      } else {
        SS.removeItem('durak.room');
        set({ snap: null });
      }
    }
  });
  socket.on('disconnect', () => set({ connected: false }));
  socket.on('connect_error', (e) => {
    if (e.message === 'UNAUTHORIZED' || e.message === 'SESSION_EXPIRED') {
      SS.removeItem('durak.session');
      location.reload();
    }
  });
  socket.on('state:sync', (s: RoomSnapshot) => applySnap(s));
  socket.on('chat:message', (m: ChatMessage) => {
    if (state.snap?.roomId !== m.roomId || state.chat.some((x) => x.id === m.id)) return;
    const mine = m.userId === state.me?.id;
    const muted = state.mutedUsers.includes(m.userId);
    set({ chat: [...state.chat, m].slice(-200), unread: state.chatOpen || mine || muted ? state.unread : state.unread + 1 });
    if (!state.chatOpen && !mine && !muted && !state.mutePopups) toast(`${m.name}: ${m.text.slice(0, 80)}`, 'chat', 3500);
  });
  socket.on('room:reaction', (r: Reaction) => {
    if (state.snap?.roomId !== r.roomId || state.mutedUsers.includes(r.from)) return;
    set({ reactions: [...state.reactions.filter((x) => x.from !== r.from), r] });
    setTimeout(() => set({ reactions: state.reactions.filter((x) => x !== r) }), 3000);
  });
  socket.on('room:closed', () => {
    toast('Стол закрыт', 'error');
    leaveLocal();
  });
}

function applySnap(s: RoomSnapshot) {
  const cur = state.snap;
  if (cur && cur.roomId === s.roomId && s.version < cur.version) return;
  if (!cur || cur.roomId !== s.roomId) set({ chat: [], unread: 0, reactions: [] });
  SS.setItem('durak.room', s.roomId);
  set({ snap: s, clockOffset: s.serverNow - Date.now() });
}

export function emit<T = unknown>(ev: string, payload: object, timeoutMs = 8000): Promise<Ack<T>> {
  return new Promise((res) => {
    if (!socket) return res({ ok: false, error: 'NO_CONNECTION' });
    socket.timeout(timeoutMs).emit(ev, payload, (err: unknown, a: Ack<T>) => res(err ? { ok: false, error: 'TIMEOUT' } : a));
  });
}

/** Room command with actionId + expectedVersion. Retries the SAME actionId on transport timeout (idempotent). */
export async function cmd(ev: string, extra: object = {}, { silent = false } = {}): Promise<Ack> {
  const s = state.snap;
  if (!s) return { ok: false, error: 'NO_ROOM' };
  const payload = { roomId: s.roomId, actionId: uuid(), expectedVersion: s.version, ...extra };
  let a = await emit(ev, payload);
  for (let i = 0; i < 2 && a.error === 'TIMEOUT'; i++) a = await emit(ev, payload);
  if (!a.ok && !silent) toast(errText(a.error), 'error');
  return a;
}

export async function createRoom(p: object): Promise<Ack<{ roomId: string }>> {
  const a = await emit<{ roomId: string }>('room:create', { actionId: uuid(), ...p });
  if (!a.ok) toast(errText(a.error), 'error');
  return a;
}

export async function joinRoom(inviteToken: string, avatar?: string) {
  const a = await emit<{ roomId: string }>('room:join', { inviteToken, avatar });
  if (!a.ok) toast(errText(a.error), 'error');
  else if (a.data) loadChat(a.data.roomId);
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
  SS.removeItem('durak.room');
  set({ snap: null, chat: [], unread: 0, reactions: [], chatOpen: false });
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
