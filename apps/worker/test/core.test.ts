import { describe, expect, it } from 'vitest';
import { FakeRoom, aid, friends, playToEnd, rules, user } from './harness.js';

describe('practice', () => {
  it('human + 5 bots finish; rematch restarts immediately', () => {
    const room = new FakeRoom();
    const a = room.core.create({ roomId: 'p'.repeat(32), actionId: aid(), user: user('me'), mode: 'practice', rules: rules({ deckSize: 52 }), bots: ['masha', 'meglin', 'matthew', 'masha', 'meglin'] });
    expect(a.ok).toBe(true);
    const me = room.connect('me').c;
    expect(me.snap.status).toBe('playing');
    expect(me.snap.members.filter((m) => m.isBot).map((m) => m.name)).toEqual(['Маша', 'Меглин', 'Мэттью', 'Маша 2', 'Меглин 2']);
    playToEnd(room, [me]);
    expect(me.snap.results).not.toBeNull();
    expect(me.cmd('room:rematch').ok).toBe(true);
    expect(me.snap.status).toBe('playing');
  });

  it('create is idempotent per actionId; 24 cards × 5 rejected; chat disabled', () => {
    const room = new FakeRoom();
    const id = aid();
    const p = { roomId: 'q'.repeat(32), actionId: id, user: user('me'), mode: 'practice' as const, rules: rules(), bots: ['masha' as const] };
    expect(room.core.create(p).ok).toBe(true);
    expect(room.core.create(p).duplicate).toBe(true);
    const r2 = new FakeRoom();
    expect(r2.core.create({ ...p, rules: rules({ deckSize: 24, maxPlayers: 4 }), bots: ['masha', 'masha', 'masha', 'masha'] }).error).toBe('RULES_DECK_PLAYERS');
    const me = room.connect('me').c;
    expect(me.cmd('chat:send', { text: 'hi' }).error).toBe('CHAT_DISABLED');
  });

  for (const mode of [
    { podkidnoy: true, perevodnoy: true },
    { podkidnoy: true, perevodnoy: false },
    { podkidnoy: false, perevodnoy: true },
    { podkidnoy: false, perevodnoy: false },
  ])
    it(`mode ${JSON.stringify(mode)} with 2 and 4 players`, () => {
      for (const bots of [['meglin'], ['masha', 'meglin', 'matthew']] as const) {
        const room = new FakeRoom();
        room.core.create({ roomId: 'm'.repeat(32), actionId: aid(), user: user('me'), mode: 'practice', rules: rules(mode), bots: [...bots] });
        playToEnd(room, [room.connect('me').c]);
      }
    });

  it('bots act after 400–1000 ms; leaving closes the room and cancels timers', () => {
    const room = new FakeRoom();
    room.core.create({ roomId: 'b'.repeat(32), actionId: aid(), user: user('me'), mode: 'practice', rules: rules(), bots: ['masha'] });
    const me = room.connect('me').c;
    if (room.core.d!.game!.attacker === 'me') me.cmd('game:attack', { card: room.core.d!.game!.hands.me[0] });
    const v = room.core.d!.version;
    room.advance(399);
    expect(room.core.d!.version).toBe(v);
    room.advance(700);
    expect(room.core.d!.version).toBeGreaterThan(v);
    expect(me.cmd('room:leave').ok).toBe(true);
    expect(room.core.d!.status).toBe('closed');
    expect(room.core.d!.job!.kind).toBe('purge');
  });
});

describe('friends', () => {
  it('two players: hidden cards, settings locked, chat keeps version & deadline, rematch', () => {
    const { room, ps } = friends(2, rules({ turnSeconds: 60 }));
    const [h, g] = ps;
    expect(g.cmd('room:start').error).toBe('NOT_HOST');
    expect(h.cmd('room:start').ok).toBe(true);
    expect(JSON.stringify(g.snap)).not.toContain('"deck"');
    for (const c of h.snap.game!.hand) expect(g.snap.game!.hand).not.toContain(c);
    expect(h.cmd('room:settings', { rules: rules() }).error).toBe('GAME_IN_PROGRESS');
    const v = room.core.d!.version;
    const dl = room.core.d!.deadline;
    expect(g.cmd('chat:send', { text: '<img src=x onerror=alert(1)>' }).ok).toBe(true);
    expect(h.of('chat:message')[0].text).toBe('<img src=x onerror=alert(1)>');
    expect(room.core.d!.version).toBe(v);
    expect(room.core.d!.deadline).toBe(dl);
    playToEnd(room, ps);
    expect(h.cmd('chat:send', { text: 'gg' }).ok).toBe(true);
    expect(g.cmd('room:rematch').ok).toBe(true);
    expect(h.snap.status).toBe('lobby');
    expect(h.snap.members.find((m) => !m.isHost)!.ready).toBe(false);
  });

  it('six players finish', () => {
    const { room, ps } = friends(6, rules({ deckSize: 52 }));
    expect(ps[0].cmd('room:start').ok).toBe(true);
    playToEnd(room, ps);
  });

  it('bots only by host, ROOM_FULL, removeBot', () => {
    const { room, ps } = friends(2, rules({ maxPlayers: 3 }));
    expect(ps[1].cmd('room:addBot', { profile: 'matthew' }).error).toBe('NOT_HOST');
    expect(ps[0].cmd('room:addBot', { profile: 'matthew' }).ok).toBe(true);
    expect(ps[0].cmd('room:addBot', { profile: 'masha' }).error).toBe('ROOM_FULL');
    expect(room.core.join(user('late'), { secret: room.core.d!.inviteSecret }).error).toBe('ROOM_FULL');
    const bot = room.core.d!.members.find((m) => m.isBot)!.id;
    expect(ps[0].cmd('room:removeBot', { botId: bot }).ok).toBe(true);
    expect(room.core.join(user('late'), { secret: room.core.d!.inviteSecret }).ok).toBe(true);
  });

  it('start needs 2 humans and readiness; 24 cards × 5 rejected', () => {
    const room = new FakeRoom();
    room.core.create({ roomId: 's'.repeat(32), actionId: aid(), user: user('h'), mode: 'friends', rules: rules({ maxPlayers: 5 }) });
    const h = room.connect('h').c;
    h.cmd('room:addBot', { profile: 'masha' });
    expect(h.cmd('room:start').error).toBe('NOT_ENOUGH_PLAYERS');
    room.core.join(user('g'), { secret: room.core.d!.inviteSecret });
    room.connect('g');
    expect(h.cmd('room:start').error).toBe('NOT_ALL_READY');
    expect(h.cmd('room:settings', { rules: rules({ deckSize: 24, maxPlayers: 5 }) }).error).toBe('RULES_DECK_PLAYERS');
  });

  it('security: version, idempotency, illegal card, outsiders, bad invite', () => {
    const { room, ps } = friends(2);
    ps[0].cmd('room:start');
    const g = room.core.d!.game!;
    const att = ps.find((p) => p.user.uid === g.attacker)!;
    const oth = ps.find((p) => p !== att)!;
    const card = g.hands[att.user.uid][0];
    expect(room.core.handle(att.user, 'game:attack', { actionId: aid(), expectedVersion: room.core.d!.version - 1, card }).error).toBe('VERSION_MISMATCH');
    expect(att.cmd('game:attack', { card: g.hands[oth.user.uid][0] }).ok).toBe(false);
    expect(oth.cmd('game:attack', { card: g.hands[oth.user.uid][0] }).error).toBe('NOT_YOUR_TURN');
    const id = aid();
    const v = room.core.d!.version;
    expect(room.core.handle(att.user, 'game:attack', { actionId: id, expectedVersion: v, card }).ok).toBe(true);
    expect(room.core.handle(att.user, 'game:attack', { actionId: id, expectedVersion: v, card }).duplicate).toBe(true);
    expect(room.core.d!.game!.table).toHaveLength(1);
    const spy = user('spy');
    expect(room.connect('spy').err).toBe('NOT_MEMBER');
    expect(room.core.isActiveMember('spy')).toBe(false);
    expect(room.core.join(spy, { secret: 'x'.repeat(24) }).error).toBe('INVITE_INVALID');
    expect(room.core.join(spy, { secret: room.core.d!.inviteSecret }).error).toBe('GAME_IN_PROGRESS');
    expect(room.events.length).toBe(room.core.d!.version); // one stored event per version
  });

  it('chat limits and reactions', () => {
    const { room, ps } = friends(2);
    const g = ps[1];
    expect(g.cmd('chat:send', { text: '  ' }).error).toBe('CHAT_EMPTY');
    expect(g.cmd('chat:send', { text: 'я'.repeat(501) }).error).toBe('CHAT_TOO_LONG');
    expect(g.cmd('chat:send', { text: 'я'.repeat(500) }).ok).toBe(true);
    const same = aid();
    expect(room.core.handle(g.user, 'chat:send', { actionId: same, text: 'd' }).ok).toBe(true);
    expect(room.core.handle(g.user, 'chat:send', { actionId: same, text: 'd' }).duplicate).toBe(true);
    for (let i = 0; i < 3; i++) expect(g.cmd('chat:send', { text: `m${i}` }).ok).toBe(true);
    expect(g.cmd('chat:send', { text: 'spam' }).error).toBe('RATE_LIMIT');
    expect(ps[0].cmd('chat:history').data).toHaveLength(5);
    expect(ps[0].cmd('chat:react', { kind: 'emoji', value: '😂' }).ok).toBe(true);
    expect(ps[0].cmd('chat:react', { kind: 'emoji', value: '<b>' }).ok).toBe(false);
    expect(g.of('room:reaction')[0].isBot).toBe(false);
  });

  it('reconnect keeps seat and hand; host leaves → next connected becomes host', () => {
    const { room, ps } = friends(3);
    ps[0].cmd('room:start');
    const hand = [...ps[1].snap.game!.hand];
    ps[1].disconnect();
    expect(ps[0].snap.members.find((m) => m.id === 'h1')!.connected).toBe(false);
    expect(ps[0].snap.members.find((m) => m.id === 'h1')!.isBot).toBe(false);
    const back = room.connect('h1').c;
    expect(back.snap.game!.hand.sort()).toEqual(hand.sort());
    expect(ps[0].cmd('room:leave').ok).toBe(true);
    expect(room.core.d!.hostId).toBe('h1');
    playToEnd(room, [back, ps[2]]);
  });
});

describe('timers & persistence', () => {
  it('turn timer auto-plays; chat does not pause it', () => {
    const { room, ps } = friends(2, rules({ turnSeconds: 15 }));
    ps[0].cmd('room:start');
    const dl = room.core.d!.deadline!;
    expect(dl).toBe(room.now + 15000);
    ps[1].cmd('chat:send', { text: 'жду' });
    expect(room.core.d!.deadline).toBe(dl);
    room.advance(15001);
    expect(room.core.d!.game!.table).toHaveLength(1);
    room.advance(15001);
    if (room.core.d!.game!.phase === 'take_pending') room.advance(15001);
    expect(room.core.d!.game!.round).toBe(2);
  });

  it('no-limit: absent awaited player auto-acts after 120 s', () => {
    const { room, ps } = friends(2, rules({ turnSeconds: 0 }));
    ps[0].cmd('room:start');
    const att = room.core.d!.game!.attacker;
    ps.find((p) => p.user.uid === att)!.disconnect();
    room.advance(119_000);
    expect(room.core.d!.game!.table).toHaveLength(0);
    room.advance(2_000);
    expect(room.core.d!.game!.table).toHaveLength(1);
  });

  it('room closes after 10 min without humans, purged after 7 days', () => {
    const { room, ps } = friends(2);
    ps.forEach((p) => p.disconnect());
    room.advance(599_000);
    expect(room.core.d!.status).toBe('lobby');
    room.advance(2_000);
    expect(room.core.d!.status).toBe('closed');
    room.advance(7 * 24 * 3600_000 + 1000);
    expect(room.purged).toBe(true);
  });

  it('storage failure rolls back', () => {
    const { room, ps } = friends(2);
    ps[0].cmd('room:start');
    const v = room.core.d!.version;
    const g = room.core.d!.game!;
    room.failNext = true;
    const att = ps.find((p) => p.user.uid === g.attacker)!;
    expect(att.cmd('game:attack', { card: g.hands[g.attacker][0] }).error).toBe('STORAGE_ERROR');
    expect(room.core.d!.version).toBe(v);
    expect(room.core.d!.game!.table).toHaveLength(0);
  });

  it('restart (DO eviction) restores state and pending timers; game continues', () => {
    const { room, ps } = friends(2, rules({ turnSeconds: 30 }));
    ps[0].cmd('room:start');
    ps.forEach((p) => p.step());
    const v = room.core.d!.version;
    const hand = [...room.core.d!.game!.hands.h0].sort();
    room.conns = [];
    room.restart();
    expect(room.core.d!.version).toBe(v);
    expect(room.core.d!.deadline).not.toBeNull();
    const h0 = room.connect('h0').c;
    const h1 = room.connect('h1').c;
    expect([...h0.snap.game!.hand].sort()).toEqual(hand);
    playToEnd(room, [h0, h1]);
  });
});
