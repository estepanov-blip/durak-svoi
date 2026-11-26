import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import pg from 'pg';
import type { App } from '../src/app.js';
import { Player, TEST_DB, aid, playToEnd, resetDb, rules, startServer } from './helpers.js';

let app: App;
let url: string;

beforeAll(async () => {
  await resetDb();
  ({ app, url } = await startServer());
});
afterAll(async () => {
  await app?.close();
});

async function friendsRoom(n: number, r = rules()) {
  const host = await Player.create(url, 'Хост');
  await host.createRoom('friends', r);
  const guests: Player[] = [];
  for (let i = 1; i < n; i++) {
    const g = await Player.create(url, `Гость${i}`);
    const a = await g.join(host.snap!.inviteToken!);
    expect(a.ok).toBe(true);
    guests.push(g);
  }
  for (const g of guests) {
    await g.waitFor(() => !!g.snap);
    let a = await g.cmd('room:ready', { ready: true });
    while (!a.ok && a.error === 'VERSION_MISMATCH') a = await g.cmd('room:ready', { ready: true });
    expect(a.ok).toBe(true);
  }
  await host.waitFor(() => host.snap!.members.filter((m) => m.ready).length === n, 5000, 'all ready');
  return { host, guests, all: [host, ...guests] };
}

describe('health & auth', () => {
  it('health endpoint reports db', async () => {
    const r = await fetch(`${url}/api/health`);
    expect(r.status).toBe(200);
    expect((await r.json()).db).toBe(true);
  });
  it('socket without token is rejected', async () => {
    const p = new Player(url, 'garbage', 'x');
    await expect(p.connect()).rejects.toThrow(/UNAUTHORIZED/);
  });
  it('dev auth is not registered in production config', async () => {
    const { loadConfig } = await import('../src/config.js');
    const c = loadConfig({ NODE_ENV: 'production', DEV_AUTH: '1', SESSION_SECRET: 'x'.repeat(40), TELEGRAM_BOT_TOKEN: '1:a' });
    expect(c.devAuth).toBe(false);
  });
});

describe('practice', () => {
  it('human + 5 bots: game finishes, bots never break rules, rematch restarts', async () => {
    const p = await Player.create(url, 'Соло');
    await p.createRoom('practice', rules({ deckSize: 52, turnSeconds: 0 }), ['masha', 'meglin', 'matthew', 'masha', 'meglin']);
    expect(p.snap!.status).toBe('playing');
    expect(p.snap!.members).toHaveLength(6);
    expect(p.snap!.members.filter((m) => m.isBot).map((m) => m.name)).toEqual(['Маша', 'Меглин', 'Мэттью', 'Маша 2', 'Меглин 2']);
    await playToEnd([p]);
    expect(p.snap!.results).not.toBeNull();
    const a = await p.cmd('room:rematch');
    expect(a.ok).toBe(true);
    await p.waitFor(() => p.snap!.status === 'playing');
    expect(p.snap!.results).toBeNull();
    p.close();
  });

  it('practice rejects chat and 24-card with 5 players', async () => {
    const p = await Player.create(url, 'Соло2');
    const bad = await p.emit('room:create', { actionId: aid(), mode: 'practice', rules: rules({ deckSize: 24, maxPlayers: 4 }), bots: ['masha', 'masha', 'masha', 'masha'] });
    expect(bad.ok).toBe(false);
    expect(bad.error).toBe('RULES_DECK_PLAYERS');
    await p.createRoom('practice', rules({ deckSize: 24, maxPlayers: 4 }), ['masha']);
    const c = await p.emit('chat:send', { roomId: p.snap!.roomId, actionId: aid(), text: 'hi' });
    expect(c.error).toBe('CHAT_DISABLED');
    p.close();
  });

  for (const mode of [
    { podkidnoy: true, perevodnoy: true },
    { podkidnoy: true, perevodnoy: false },
    { podkidnoy: false, perevodnoy: true },
    { podkidnoy: false, perevodnoy: false },
  ])
    it(`all bots modes ${JSON.stringify(mode)} with 2 and 4 players`, async () => {
      for (const bots of [['meglin'], ['masha', 'meglin', 'matthew']] as const) {
        const p = await Player.create(url, 'M');
        await p.createRoom('practice', rules({ ...mode, deckSize: 36 }), [...bots]);
        await playToEnd([p]);
        p.close();
      }
    });
});

describe('friends', () => {
  it('two browsers via invite: play, chat during turn, rematch', async () => {
    const { host, guests, all } = await friendsRoom(2, rules({ turnSeconds: 60 }));
    const g = guests[0];
    // non-host cannot start, host can
    expect((await g.cmd('room:start')).error).toBe('NOT_HOST');
    const st = await host.cmd('room:start');
    expect(st.ok).toBe(true);
    await g.waitFor(() => g.snap!.status === 'playing');
    // opponent cards are hidden
    const view = g.snap!.game!;
    expect(view.hand).toHaveLength(6);
    expect(JSON.stringify(g.snap)).not.toContain('"deck"');
    for (const c of host.snap!.game!.hand) expect(view.hand).not.toContain(c);
    // settings during game rejected
    expect((await host.cmd('room:settings', { rules: rules() })).error).toBe('GAME_IN_PROGRESS');
    // chat during the turn does not change version / deadline
    const before = { v: host.snap!.version, d: host.snap!.deadline };
    const m = await g.emit('chat:send', { roomId: g.snap!.roomId, actionId: aid(), text: '<img src=x onerror=alert(1)> привет' });
    expect(m.ok).toBe(true);
    await host.waitFor(() => host.chat.length === 1);
    expect(host.chat[0].text).toBe('<img src=x onerror=alert(1)> привет'); // stored raw, rendered as text by client
    expect(host.snap!.version).toBe(before.v);
    expect(host.snap!.deadline).toBe(before.d);
    await playToEnd(all);
    expect(host.snap!.results).not.toBeNull();
    // chat available on results screen
    expect((await host.emit('chat:send', { roomId: host.snap!.roomId, actionId: aid(), text: 'gg' })).ok).toBe(true);
    const rm = await g.cmd('room:rematch');
    expect(rm.ok).toBe(true);
    await host.waitFor(() => host.snap!.status === 'lobby');
    expect(host.snap!.members.find((x) => !x.isHost)!.ready).toBe(false);
    // second game after rematch
    await g.cmd('room:ready', { ready: true });
    await host.waitFor(() => host.snap!.members.every((x) => x.ready));
    expect((await host.cmd('room:start')).ok).toBe(true);
    await playToEnd(all);
    expect(host.snap!.results!.gamesPlayed).toBe(2);
    all.forEach((p) => p.close());
  });

  it('six clients complete a game', async () => {
    const { host, all } = await friendsRoom(6, rules({ deckSize: 52 }));
    expect((await host.cmd('room:start')).ok).toBe(true);
    await Promise.all(all.map((p) => p.waitFor(() => p.snap!.status === 'playing')));
    expect(host.snap!.game!.seats).toHaveLength(6);
    await playToEnd(all, 90000);
    all.forEach((p) => p.close());
  });

  it('host fills free seats with bots; bots do not take invited seats automatically', async () => {
    const { host, guests, all } = await friendsRoom(2, rules({ maxPlayers: 4 }));
    expect(host.snap!.members).toHaveLength(2);
    expect((await guests[0].cmd('room:addBot', { profile: 'matthew' })).error).toBe('NOT_HOST');
    expect((await host.cmd('room:addBot', { profile: 'matthew' })).ok).toBe(true);
    await host.waitFor(() => host.snap!.members.length === 3);
    expect((await host.cmd('room:addBot', { profile: 'meglin' })).ok).toBe(true);
    await host.waitFor(() => host.snap!.members.length === 4);
    expect((await host.cmd('room:addBot', { profile: 'masha' })).error).toBe('ROOM_FULL');
    const late = await Player.create(url, 'Опоздал');
    expect((await late.join(host.snap!.inviteToken!)).error).toBe('ROOM_FULL');
    const botId = host.snap!.members.find((m) => m.isBot)!.id;
    expect((await host.cmd('room:removeBot', { botId })).ok).toBe(true);
    await host.waitFor(() => host.snap!.members.length === 3);
    expect((await late.join(host.snap!.inviteToken!)).ok).toBe(true);
    await late.cmd('room:ready', { ready: true });
    await host.waitFor(() => host.snap!.members.every((m) => m.ready));
    expect((await host.cmd('room:start')).ok).toBe(true);
    await playToEnd([...all, late]);
    [...all, late].forEach((p) => p.close());
  });

  it('start requires 2 humans and all ready', async () => {
    const host = await Player.create(url, 'H');
    await host.createRoom('friends', rules());
    await host.cmd('room:addBot', { profile: 'masha' });
    await host.waitFor(() => host.snap!.members.length === 2);
    expect((await host.cmd('room:start')).error).toBe('NOT_ENOUGH_PLAYERS');
    const g = await Player.create(url, 'G');
    await g.join(host.snap!.inviteToken!);
    await host.waitFor(() => host.snap!.members.length === 3);
    expect((await host.cmd('room:start')).error).toBe('NOT_ALL_READY');
    host.close();
    g.close();
  });

  it('settings: 24 cards with 5 players rejected; change resets ready', async () => {
    const { host, guests } = await friendsRoom(2, rules({ maxPlayers: 5 }));
    expect((await host.cmd('room:settings', { rules: rules({ deckSize: 24, maxPlayers: 5 }) })).error).toBe('RULES_DECK_PLAYERS');
    expect((await guests[0].cmd('room:settings', { rules: rules() })).error).toBe('NOT_HOST');
    expect((await host.cmd('room:settings', { rules: rules({ deckSize: 24, maxPlayers: 4, perevodnoy: false }) })).ok).toBe(true);
    await guests[0].waitFor(() => guests[0].snap!.rules.deckSize === 24);
    expect(guests[0].snap!.members.find((m) => m.id === guests[0].uid)!.ready).toBe(false);
    host.close();
    guests[0].close();
  });

  it('idempotent actionId, wrong version, illegal card, foreign room access', async () => {
    const { host, guests, all } = await friendsRoom(2);
    await host.cmd('room:start');
    await Promise.all(all.map((p) => p.waitFor(() => p.snap!.status === 'playing')));
    const attacker = all.find((p) => p.snap!.game!.attacker === p.uid)!;
    const other = all.find((p) => p !== attacker)!;
    await other.waitFor(() => other.snap!.status === 'playing');
    // wrong version
    const card = attacker.snap!.game!.hand[0];
    const wrong = await attacker.emit('game:attack', { roomId: attacker.snap!.roomId, actionId: aid(), expectedVersion: attacker.snap!.version - 1, card });
    expect(wrong.error).toBe('VERSION_MISMATCH');
    // card not in hand
    const notMine = other.snap!.game!.hand[0];
    const ill = await attacker.cmd('game:attack', { card: notMine });
    expect(ill.ok).toBe(false);
    // not your turn
    expect((await other.cmd('game:attack', { card: other.snap!.game!.hand[0] })).error).toBe('NOT_YOUR_TURN');
    // duplicate actionId applies once
    const id = aid();
    const v = attacker.snap!.version;
    const p1 = await attacker.emit('game:attack', { roomId: attacker.snap!.roomId, actionId: id, expectedVersion: v, card });
    const p2 = await attacker.emit('game:attack', { roomId: attacker.snap!.roomId, actionId: id, expectedVersion: v, card });
    expect(p1.ok).toBe(true);
    expect(p2.ok && p2.duplicate).toBe(true);
    await attacker.waitFor(() => attacker.snap!.version === v + 1);
    expect(attacker.snap!.game!.table).toHaveLength(1);
    // outsider cannot read room / chat / act
    const spy = await Player.create(url, 'Шпион');
    expect((await spy.emit('room:resume', { roomId: host.snap!.roomId })).error).toBe('NOT_MEMBER');
    expect((await spy.emit('state:sync', { roomId: host.snap!.roomId })).error).toBe('NOT_MEMBER');
    expect((await spy.emit('chat:history', { roomId: host.snap!.roomId })).error).toBe('NOT_MEMBER');
    expect((await spy.emit('chat:send', { roomId: host.snap!.roomId, actionId: aid(), text: 'x' })).error).toBe('NOT_MEMBER');
    expect(
      (await spy.emit('game:take', { roomId: host.snap!.roomId, actionId: aid(), expectedVersion: host.snap!.version })).error,
    ).toBe('NOT_MEMBER');
    expect((await spy.join('bogus-token')).error).toBe('INVITE_INVALID');
    expect((await spy.join(host.snap!.inviteToken!)).error).toBe('GAME_IN_PROGRESS');
    // the outsider received nothing from the room
    await new Promise((r) => setTimeout(r, 100));
    expect(spy.snap).toBeNull();
    expect(spy.chat).toHaveLength(0);
    [...all, spy].forEach((p) => p.close());
    void guests;
  });

  it('chat limits: length, empty, rate limit, history, reactions', async () => {
    const { host, guests } = await friendsRoom(2);
    const g = guests[0];
    const room = g.snap!.roomId;
    expect((await g.emit('chat:send', { roomId: room, actionId: aid(), text: '   ' })).error).toBe('CHAT_EMPTY');
    expect((await g.emit('chat:send', { roomId: room, actionId: aid(), text: 'я'.repeat(501) })).error).toBe('CHAT_TOO_LONG');
    expect((await g.emit('chat:send', { roomId: room, actionId: aid(), text: 'я'.repeat(500) })).ok).toBe(true);
    const sameId = aid();
    expect((await g.emit('chat:send', { roomId: room, actionId: sameId, text: 'dup' })).ok).toBe(true);
    expect((await g.emit('chat:send', { roomId: room, actionId: sameId, text: 'dup' })).duplicate).toBe(true);
    for (let i = 0; i < 3; i++) expect((await g.emit('chat:send', { roomId: room, actionId: aid(), text: `m${i}` })).ok).toBe(true);
    expect((await g.emit('chat:send', { roomId: room, actionId: aid(), text: 'spam' })).error).toBe('RATE_LIMIT');
    const h = await host.emit<any[]>('chat:history', { roomId: room });
    expect(h.data!.length).toBe(5);
    expect((await host.emit('chat:react', { roomId: room, kind: 'emoji', value: '😂' })).ok).toBe(true);
    expect((await host.emit('chat:react', { roomId: room, kind: 'emoji', value: '<b>' })).ok).toBe(false);
    await g.waitFor(() => g.reactions.length === 1);
    expect(g.reactions[0].isBot).toBe(false);
    host.close();
    g.close();
  });

  it('reconnect keeps seat and hand; host leaves → host transferred', async () => {
    const { host, guests, all } = await friendsRoom(3);
    await host.cmd('room:start');
    const g = guests[0];
    await g.waitFor(() => g.snap!.status === 'playing');
    const hand = [...g.snap!.game!.hand].sort();
    const roomId = g.snap!.roomId;
    g.close();
    await host.waitFor(() => host.snap!.members.find((m) => m.id === g.uid)!.connected === false);
    // seat kept, not replaced by a bot
    expect(host.snap!.members.find((m) => m.id === g.uid)!.isBot).toBe(false);
    await g.connect();
    const r = await g.emit<any>('room:resume', { roomId });
    expect(r.ok).toBe(true);
    await g.waitFor(() => !!g.snap && g.snap.game !== null);
    if (g.snap!.game!.table.length === 0 && g.snap!.game!.hand.length === 6) expect([...g.snap!.game!.hand].sort()).toEqual(hand);
    await host.waitFor(() => host.snap!.members.find((m) => m.id === g.uid)!.connected === true);
    // host leaves mid-game → role passes to next connected
    expect((await host.cmd('room:leave')).ok).toBe(true);
    await g.waitFor(() => g.snap!.hostId !== host.uid);
    expect(g.snap!.hostId).toBe(g.uid);
    await playToEnd([g, guests[1]]);
    all.forEach((p) => p.close());
  });
});

describe('server restart', () => {
  it('rooms, hands and chat survive restart; game continues', async () => {
    const { host, guests, all } = await friendsRoom(2, rules({ turnSeconds: 60 }));
    await host.cmd('room:start');
    await guests[0].waitFor(() => guests[0].snap!.status === 'playing');
    await guests[0].emit('chat:send', { roomId: host.snap!.roomId, actionId: aid(), text: 'до рестарта' });
    // make a couple of moves
    for (let i = 0; i < 3; i++) for (const p of all) await p.step();
    await new Promise((r) => setTimeout(r, 100));
    const roomId = host.snap!.roomId;
    const handH = [...host.snap!.game!.hand].sort();
    const version = host.snap!.version;
    all.forEach((p) => p.close());
    await app.close();

    ({ app, url } = await startServer());
    for (const p of all) {
      p.url = url;
      p.snap = null;
      await p.connect();
      const r = await p.emit<any>('room:resume', { roomId });
      expect(r.ok).toBe(true);
    }
    await host.waitFor(() => !!host.snap);
    expect(host.snap!.version).toBe(version);
    expect([...host.snap!.game!.hand].sort()).toEqual(handH);
    expect(host.snap!.deadline).not.toBeNull();
    const hist = await host.emit<any[]>('chat:history', { roomId });
    expect(hist.data!.map((m) => m.text)).toContain('до рестарта');
    await playToEnd(all);
    all.forEach((p) => p.close());
  });
});

describe('persistence', () => {
  it('events and snapshots are stored transactionally', async () => {
    const pool = new pg.Pool({ connectionString: TEST_DB });
    const { rows } = await pool.query(`SELECT r.id, r.version, count(e.*)::int AS events FROM rooms r JOIN room_events e ON e.room_id=r.id GROUP BY r.id, r.version`);
    expect(rows.length).toBeGreaterThan(0);
    for (const r of rows) expect(r.events).toBe(r.version); // one event per version bump
    await pool.end();
  });
});
