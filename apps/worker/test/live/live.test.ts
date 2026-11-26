import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { signInitDataForTest } from '../../src/auth.js';
import { BASE, LivePlayer, aid, playToEnd, post, rules } from './client.js';
import { startWrangler, stopWrangler } from './setup.js';

beforeAll(() => startWrangler(true));
afterAll(() => stopWrangler());

async function friends(n: number, r = rules()) {
  const host = await LivePlayer.login('Хост');
  await host.create('friends', r);
  const all = [host];
  for (let i = 1; i < n; i++) {
    const g = await LivePlayer.login(`Гость${i}`);
    expect((await g.join(host.snap!.inviteToken!)).ok).toBe(true);
    let a = await g.cmd('room:ready', { ready: true });
    while (!a.ok && a.error === 'VERSION_MISMATCH') a = await g.cmd('room:ready', { ready: true });
    expect(a.ok).toBe(true);
    all.push(g);
  }
  await host.waitFor(() => host.snap!.members.filter((m) => m.ready).length === n);
  return { host, all };
}

describe('HTTP API on workerd', () => {
  it('health, config, static', async () => {
    expect((await (await fetch(`${BASE}/api/health`)).json()).storage).toBe('durable-objects');
    expect((await fetch(`${BASE}/`)).status).toBe(200);
    expect((await fetch(`${BASE}/assets/cards/QH.svg`)).status).toBe(200);
  });
  it('telegram auth: valid / tampered', async () => {
    const initData = await signInitDataForTest({ auth_date: String(Math.floor(Date.now() / 1000)), user: JSON.stringify({ id: 777, first_name: 'Тест' }), start_param: 'x' }, '123456:LIVE_TEST');
    const ok = await post('/api/auth/telegram', { initData });
    expect(ok.j.ok).toBe(true);
    expect(ok.j.user.id).toBe('tg:777');
    const bad = await post('/api/auth/telegram', { initData: initData.replace('777', '778') });
    expect(bad.status).toBe(401);
  });
  it('rooms API requires a session; bad invites rejected', async () => {
    expect((await post('/api/rooms', { actionId: aid(), mode: 'practice', rules: rules(), bots: ['masha'] })).status).toBe(401);
    const p = await LivePlayer.login('X');
    expect((await post('/api/join', { inviteToken: 'nope' }, p.token)).j.error).toBe('INVITE_INVALID');
    expect((await post('/api/join', { inviteToken: `${'a'.repeat(32)}-${'b'.repeat(24)}` }, p.token)).j.error).toBe('INVITE_INVALID');
  });
  it('websocket with bad token is closed with 4401', async () => {
    const p = new LivePlayer('garbage', 'x', 'x');
    await p.open('a'.repeat(32), false);
    await p.waitFor(() => p.closeCode !== null);
    expect(p.closeCode).toBe(4401);
  });
});

describe('practice on Durable Objects', () => {
  it('1 human + 5 bots to results, then rematch', async () => {
    const p = await LivePlayer.login('Соло');
    await p.create('practice', rules({ deckSize: 52 }), ['masha', 'meglin', 'matthew', 'masha', 'meglin']);
    expect(p.snap!.status).toBe('playing');
    await playToEnd([p]);
    expect((await p.cmd('room:rematch')).ok).toBe(true);
    await p.waitFor(() => p.snap!.status === 'playing');
    p.close();
  });
  for (const mode of [
    { podkidnoy: true, perevodnoy: true },
    { podkidnoy: false, perevodnoy: false },
  ])
    it(`mode ${JSON.stringify(mode)} × 3 bots`, async () => {
      const p = await LivePlayer.login('M');
      await p.create('practice', rules(mode), ['masha', 'meglin', 'matthew']);
      await playToEnd([p]);
      p.close();
    });
});

describe('friends on Durable Objects', () => {
  it('two clients: hidden cards, chat during turn, game, rematch', async () => {
    const { host, all } = await friends(2, rules({ turnSeconds: 60 }));
    const g = all[1];
    expect((await g.cmd('room:start')).error).toBe('NOT_HOST');
    expect((await host.cmd('room:start')).ok).toBe(true);
    await g.waitFor(() => g.snap!.status === 'playing');
    for (const c of host.snap!.game!.hand) expect(g.snap!.game!.hand).not.toContain(c);
    expect(JSON.stringify(g.snap)).not.toContain('"deck"');
    const v = host.snap!.version;
    const dl = host.snap!.deadline;
    expect((await g.emit('chat:send', { roomId: g.roomId, actionId: aid(), text: '<b>привет</b>' })).ok).toBe(true);
    await host.waitFor(() => host.chat.length === 1);
    expect(host.chat[0].text).toBe('<b>привет</b>');
    expect(host.snap!.version).toBe(v);
    expect(host.snap!.deadline).toBe(dl);
    await playToEnd(all);
    expect((await g.cmd('room:rematch')).ok).toBe(true);
    await host.waitFor(() => host.snap!.status === 'lobby');
    all.forEach((p) => p.close());
  });

  it('six clients complete a game', async () => {
    const { host, all } = await friends(6, rules({ deckSize: 52 }));
    expect((await host.cmd('room:start')).ok).toBe(true);
    await Promise.all(all.map((p) => p.waitFor(() => p.snap?.status === 'playing')));
    await playToEnd(all, 90000);
    all.forEach((p) => p.close());
  });

  it('security: version, duplicate actionId, outsider cannot connect or read', async () => {
    const { host, all } = await friends(2);
    await host.cmd('room:start');
    await Promise.all(all.map((p) => p.waitFor(() => p.snap?.status === 'playing')));
    const att = all.find((p) => p.snap!.game!.attacker === p.uid)!;
    const card = att.snap!.game!.hand[0];
    expect((await att.emit('game:attack', { actionId: aid(), expectedVersion: att.snap!.version - 1, card })).error).toBe('VERSION_MISMATCH');
    const id = aid();
    const v = att.snap!.version;
    expect((await att.emit('game:attack', { actionId: id, expectedVersion: v, card })).ok).toBe(true);
    expect((await att.emit('game:attack', { actionId: id, expectedVersion: v, card })).duplicate).toBe(true);
    await att.waitFor(() => att.snap!.version === v + 1);
    expect(att.snap!.game!.table).toHaveLength(1);
    const spy = await LivePlayer.login('Шпион');
    await spy.open(host.roomId, false);
    await spy.waitFor(() => spy.closeCode !== null);
    expect(spy.closeCode).toBe(4404);
    expect(spy.snap).toBeNull();
    expect(spy.chat).toHaveLength(0);
    expect((await spy.join(host.snap!.inviteToken!)).error).toBe('GAME_IN_PROGRESS');
    all.forEach((p) => p.close());
  });

  it('reconnect keeps hand; runtime restart keeps rooms, timers and chat', async () => {
    const { host, all } = await friends(2, rules({ turnSeconds: 60 }));
    await host.cmd('room:start');
    const g = all[1];
    await g.waitFor(() => g.snap?.status === 'playing');
    await g.emit('chat:send', { roomId: g.roomId, actionId: aid(), text: 'до рестарта' });
    const hand = [...g.snap!.game!.hand].sort();
    g.close();
    await host.waitFor(() => host.snap!.members.find((m) => m.id === g.uid)!.connected === false);
    expect(host.snap!.members.find((m) => m.id === g.uid)!.isBot).toBe(false);
    g.snap = null;
    await g.open(host.roomId);
    expect([...g.snap!.game!.hand].sort()).toEqual(hand);

    const version = host.snap!.version;
    const roomId = host.roomId;
    all.forEach((p) => p.close());
    await stopWrangler();
    await expect(fetch(`${BASE}/api/health`)).rejects.toThrow(); // runtime is really down
    await startWrangler(false);
    console.log('started', Date.now()); // same persisted Durable Object storage
    for (const p of all) {
      p.snap = null;
      await p.open(roomId);
    }
    expect(host.snap!.version).toBe(version);
    expect(host.snap!.deadline).not.toBeNull();
    const h = await host.emit<any[]>('chat:history', { roomId });
    expect(h.data!.map((m) => m.text)).toContain('до рестарта');
    await playToEnd(all);
    all.forEach((p) => p.close());
  });
});
