import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { RoomSnapshot, Rules } from '@durak/shared';
import { AuthError, signInitDataForTest, signSession, verifySession, verifyTelegramInitData } from '../src/auth.js';
import { ClientSocket, RoomService } from '../src/rooms.js';
import { MemoryStore } from '../src/store.js';

process.env.LOG_SILENT = '1';

const rules = (o: Partial<Rules> = {}): Rules => ({ deckSize: 36, maxPlayers: 4, podkidnoy: true, perevodnoy: false, throwInAll: true, turnSeconds: 15, ...o });

class FakeSocket implements ClientSocket {
  id = Math.random().toString(36);
  snaps: RoomSnapshot[] = [];
  other: { ev: string; p: any }[] = [];
  constructor(public data: { user: { uid: string; name: string; photo: null } }) {}
  emit(ev: string, p: any) {
    if (ev === 'state:sync') this.snaps.push(p);
    else this.other.push({ ev, p });
  }
  get last() {
    return this.snaps[this.snaps.length - 1];
  }
}
const user = (uid: string) => ({ uid, name: uid, photo: null });
let n = 0;
const id = () => `a${++n}`;

async function twoPlayerRoom(svc: RoomService, r: Rules) {
  const A = new FakeSocket({ user: user('A') });
  const B = new FakeSocket({ user: user('B') });
  const c = await svc.createRoom(A.data.user, { actionId: id(), mode: 'friends', rules: r }, A);
  const roomId = c.data!.roomId;
  await svc.joinByInvite(B.data.user, { inviteToken: A.last.inviteToken! }, B);
  await svc.setReady(B.data.user, { roomId, actionId: id(), expectedVersion: B.last.version, ready: true });
  const s = await svc.start(A.data.user, { roomId, actionId: id(), expectedVersion: A.last.version });
  expect(s.ok).toBe(true);
  return { A, B, roomId };
}

describe('telegram initData', () => {
  const token = '123456:ABC';
  const now = 1_800_000_000;
  const good = () =>
    signInitDataForTest({ auth_date: String(now - 10), query_id: 'q', user: JSON.stringify({ id: 42, first_name: 'Иван' }), start_param: 'tok' }, token);
  it('accepts valid data', () => {
    const r = verifyTelegramInitData(good(), token, 3600, now);
    expect(r.user.id).toBe(42);
    expect(r.startParam).toBe('tok');
  });
  it('rejects tampered data', () => {
    const tampered = good().replace('%D0%98%D0%B2%D0%B0%D0%BD', 'Hacker');
    expect(() => verifyTelegramInitData(tampered, token, 3600, now)).toThrow(AuthError);
    expect(() => verifyTelegramInitData(good(), '999:other', 3600, now)).toThrow('INITDATA_BAD_HASH');
  });
  it('rejects expired auth_date', () => {
    expect(() => verifyTelegramInitData(good(), token, 5, now)).toThrow('INITDATA_EXPIRED');
  });
  it('session tokens: signed + expiring', () => {
    const t = signSession({ uid: 'u', name: 'n', photo: null }, 's'.repeat(32), 60, 1000);
    expect(verifySession(t, 's'.repeat(32), 1010).uid).toBe('u');
    expect(() => verifySession(t, 's'.repeat(32), 2000)).toThrow('SESSION_EXPIRED');
    expect(() => verifySession(t, 'x'.repeat(32), 1010)).toThrow('UNAUTHORIZED');
    expect(() => verifySession(t.slice(0, -2) + 'AA', 's'.repeat(32), 1010)).toThrow();
  });
});

describe('RoomService timers', () => {
  beforeEach(() => vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout', 'setInterval', 'Date'] }));
  afterEach(() => vi.useRealTimers());

  it('turn timer: attacker auto-plays, defender auto-takes; chat does not pause timer', async () => {
    const svc = new RoomService(new MemoryStore());
    const { A, B, roomId } = await twoPlayerRoom(svc, rules({ turnSeconds: 15 }));
    const s0 = A.last;
    expect(s0.deadline).toBe(Date.now() + 15000);
    await svc.chatSend(B.data.user, { roomId, actionId: id(), text: 'жду' });
    expect(svc._live(roomId)!.data.deadline).toBe(s0.deadline);
    await vi.advanceTimersByTimeAsync(15001);
    expect(A.last.game!.table).toHaveLength(1); // auto attack
    await vi.advanceTimersByTimeAsync(15001);
    // defender auto-took; either resolved, or final throw-in window (same timer) is open
    if (A.last.game!.phase === 'take_pending') await vi.advanceTimersByTimeAsync(15001);
    expect(A.last.game!.round).toBe(2);
  });

  it('no-limit: disconnected awaited player gets auto action after 120s; seat not replaced', async () => {
    const svc = new RoomService(new MemoryStore(), { absentAutoMs: 120_000 });
    const { A, B, roomId } = await twoPlayerRoom(svc, rules({ turnSeconds: 0 }));
    const attacker = A.last.game!.attacker;
    const sock = attacker === 'A' ? A : B;
    const other = attacker === 'A' ? B : A;
    svc.detach(sock);
    await vi.advanceTimersByTimeAsync(119_000);
    expect(other.last.game!.table).toHaveLength(0);
    await vi.advanceTimersByTimeAsync(2_000);
    expect(other.last.game!.table).toHaveLength(1);
    expect(other.last.members.find((m) => m.id === attacker)!.isBot).toBe(false);
    void roomId;
  });

  it('room closes after all humans are absent for 10 minutes', async () => {
    const store = new MemoryStore();
    const svc = new RoomService(store, { roomCloseMs: 600_000 });
    const { A, B, roomId } = await twoPlayerRoom(svc, rules({ turnSeconds: 0 }));
    svc.detach(A);
    svc.detach(B);
    vi.setSystemTime(Date.now() + 599_000);
    await svc.sweep();
    expect(svc._live(roomId)).toBeDefined();
    vi.setSystemTime(Date.now() + 2_000);
    await svc.sweep();
    expect(svc._live(roomId)).toBeUndefined();
    expect(store.rooms.get(roomId)!.status).toBe('closed');
  });

  it('storage failure rolls back in-memory state', async () => {
    const store = new MemoryStore();
    const svc = new RoomService(store);
    const { A, roomId } = await twoPlayerRoom(svc, rules({ turnSeconds: 0 }));
    const live = svc._live(roomId)!;
    const g = live.data.game!;
    const who = g.attacker;
    store.failNextSave = true;
    const v = live.data.version;
    const r = await svc.gameAction(user(who), { roomId, actionId: id(), expectedVersion: v }, { type: 'attack', card: g.hands[who][0] });
    expect(r.error).toBe('STORAGE_ERROR');
    expect(live.data.version).toBe(v);
    expect(live.data.game!.table).toHaveLength(0);
    void A;
  });

  it('bots act with 400–1000 ms delay and stale bot tasks are cancelled', async () => {
    const svc = new RoomService(new MemoryStore(), { botDelayMs: [400, 1000] });
    const P = new FakeSocket({ user: user('P') });
    const c = await svc.createRoom(P.data.user, { actionId: id(), mode: 'practice', rules: rules({ turnSeconds: 0 }), bots: ['masha'] }, P);
    const roomId = c.data!.roomId;
    const live = svc._live(roomId)!;
    if (live.data.game!.attacker === 'P') {
      // human leads, bot must respond within the window
      const v = live.data.version;
      await svc.gameAction(user('P'), { roomId, actionId: id(), expectedVersion: v }, { type: 'attack', card: live.data.game!.hands.P[0] });
    }
    const v1 = live.data.version;
    await vi.advanceTimersByTimeAsync(399);
    expect(live.data.version).toBe(v1);
    await vi.advanceTimersByTimeAsync(700);
    expect(live.data.version).toBeGreaterThan(v1);
    // leaving the room cancels pending bot tasks (room closes, no timer)
    await svc.leave(user('P'), { roomId, actionId: id() });
    expect(svc._live(roomId)).toBeUndefined();
  });
});
