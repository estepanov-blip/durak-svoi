import { useMemo, useRef, useState, useLayoutEffect } from 'react';
import { GameView, MemberView, RoomSnapshot, SUIT_SYMBOL, sortHand } from '@durak/shared';
import { cmd, toast, useStore } from '../net';
import { haptic } from '../telegram';
import { Avatar, BACK, Card, Header, Icon, ReactionBubble, TimerRing, modesLabel, seatPos, useCountdown } from '../components/ui';
import { ChatButton, ReactionPicker } from './Chat';

function roleOf(g: GameView, id: string): { cls: string; text: string } | null {
  const s = g.seats.find((x) => x.id === id);
  if (s?.out) return { cls: 'out', text: s.place === 1 ? 'вышел 1-м' : 'вышел' };
  if (g.phase === 'game_end') return g.loser === id ? { cls: 'loser', text: 'дурак' } : null;
  if (id === g.defender) return { cls: 'def', text: g.phase === 'take_pending' ? 'берёт' : 'отбивается' };
  if (id === g.attacker) return { cls: 'att', text: 'атакует' };
  return null;
}

function Opponent({ m, g, deadline, total, compact }: { m: MemberView; g: GameView; deadline: number | null; total: number; compact: boolean }) {
  const remaining = useCountdown(deadline);
  const seat = g.seats.find((s) => s.id === m.id)!;
  const awaited = g.awaited.includes(m.id);
  const role = roleOf(g, m.id);
  const n = seat.cards;
  return (
    <div className={`seat${compact ? ' compact' : ''}${awaited ? ' awaited' : ''}`} data-testid={`seat-${m.name}`}>
      <div style={{ position: 'relative' }}>
        <Avatar m={m} off={!m.connected || m.left || seat.out} />
        {awaited && remaining !== null && <TimerRing remaining={remaining} total={total} />}
      </div>
      <span className="name">
        {m.name}
        {m.isBot ? ' 🤖' : ''}
      </span>
      {!m.connected && !m.isBot && !m.left && <span className="role off">нет связи</span>}
      {m.left && <span className="role off">покинул</span>}
      {role && m.connected && !m.left && <span className={`role ${role.cls}`}>{role.text}</span>}
      {n > 0 && (
        <div className="mini-fan" aria-label={`${n} карт`}>
          {Array.from({ length: Math.min(3, n) }, (_, i) => (
            <img key={i} src={BACK} alt="" style={{ left: 6 + i * 9, transform: `rotate(${(i - 1) * 10}deg)` }} />
          ))}
          <span className="cnt">{n}</span>
        </div>
      )}
    </div>
  );
}

export function Game({ snap, onLeave }: { snap: RoomSnapshot; onLeave: () => void }) {
  const me = useStore((s) => s.me)!;
  const reactions = useStore((s) => s.reactions);
  const g = snap.game!;
  const [selected, setSelected] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const [picker, setPicker] = useState(false);
  const remaining = useCountdown(snap.deadline);
  const handRef = useRef<HTMLDivElement>(null);
  const [handW, setHandW] = useState(360);
  useLayoutEffect(() => {
    const el = handRef.current;
    if (!el) return;
    const ro = new ResizeObserver(() => setHandW(el.clientWidth));
    ro.observe(el);
    setHandW(el.clientWidth);
    return () => ro.disconnect();
  }, []);

  const memberById = useMemo(() => Object.fromEntries(snap.members.map((m) => [m.id, m])), [snap.members]);
  const myIdx = g.seats.findIndex((s) => s.id === me.id);
  const opponents = myIdx >= 0 ? [...g.seats.slice(myIdx + 1), ...g.seats.slice(0, myIdx)] : g.seats;
  const L = g.legal;
  const hand = useMemo(() => sortHand(g.hand, g.trumpSuit), [g.hand, g.trumpSuit]);
  const isDefender = g.defender === me.id && g.phase === 'defend';
  const legalSet = useMemo(() => {
    const s = new Set<string>();
    if (!L) return s;
    L.attack.forEach((c) => s.add(c));
    Object.values(L.defend).forEach((cs) => cs.forEach((c) => s.add(c)));
    L.transfer.forEach((c) => s.add(c));
    return s;
  }, [L]);
  const sel = selected && hand.includes(selected) && legalSet.has(selected) ? selected : null;
  const targets = sel && L ? Object.entries(L.defend).filter(([, cs]) => cs.includes(sel)).map(([i]) => Number(i)) : [];

  const run = async (ev: string, extra: object = {}) => {
    if (busy) return;
    setBusy(true);
    haptic.tap();
    const a = await cmd(ev, extra);
    if (!a.ok) haptic.error();
    setSelected(null);
    setBusy(false);
  };

  const onCard = (c: string) => {
    if (!L || busy) return;
    if (!legalSet.has(c)) {
      haptic.error();
      toast(isDefender ? 'Эта карта не бьёт' : 'Сейчас эту карту не сыграть', 'error', 1500);
      return;
    }
    if (!isDefender && L.attack.includes(c)) return run('game:attack', { card: c });
    if (isDefender) {
      const ts = Object.entries(L.defend)
        .filter(([, cs]) => cs.includes(c))
        .map(([i]) => Number(i));
      const canTransfer = L.transfer.includes(c);
      if (ts.length === 1 && !canTransfer) return run('game:defend', { card: c, target: ts[0] });
      if (ts.length === 0 && canTransfer) return run('game:transfer', { card: c });
      setSelected(sel === c ? null : c);
      return;
    }
    if (L.attack.includes(c)) return run('game:attack', { card: c });
  };

  const onPair = (i: number) => {
    if (sel && targets.includes(i)) run('game:defend', { card: sel, target: i });
  };

  const transfer = () => {
    if (!L?.transfer.length) return;
    const c = sel && L.transfer.includes(sel) ? sel : L.transfer[0];
    run('game:transfer', { card: c });
  };

  /** Tapping an unavailable action explains the rule instead of silently doing nothing. */
  const explain = (what: 'pass' | 'take' | 'transfer') => {
    haptic.error();
    if (busy) return toast('Ход отправляется…', 'info', 1200);
    const amDef = g.defender === me.id;
    let t = '';
    if (what === 'pass') {
      if (g.phase === 'attack') t = g.attacker === me.id ? 'Сначала сходите картой' : 'Сейчас ходит другой игрок';
      else if (amDef) t = '«Бито» объявляет атакующий, когда все ваши карты побиты';
      else if (g.unbeaten > 0) t = 'Ждём, пока защитник отобьётся или возьмёт';
      else t = 'Вам нечего подкинуть — ждём остальных';
    } else if (what === 'take') {
      if (!amDef) t = 'Брать карты может только тот, кто отбивается';
      else if (g.phase === 'take_pending') t = 'Вы уже берёте — ждём, пока подкинут';
      else if (g.unbeaten === 0) t = 'Все карты побиты — брать нечего';
      else t = 'Сейчас взять нельзя';
    } else {
      if (!amDef || g.phase !== 'defend') t = 'Переводить может только отбивающийся';
      else if (g.table.some((p) => p.d)) t = 'Перевод возможен только до первой побитой карты';
      else t = 'Нужна карта того же достоинства, и у следующего игрока должно хватать карт';
    }
    toast(t, 'info', 2200);
  };

  // status line
  const name = (id: string) => (id === me.id ? 'Вы' : memberById[id]?.name ?? '?');
  let status = '';
  const myTurn = g.awaited.includes(me.id);
  if (g.phase === 'attack') status = g.attacker === me.id ? 'Ваш ход' : `Ход: ${name(g.attacker)}`;
  else if (g.phase === 'defend') {
    if (g.unbeaten > 0) status = g.defender === me.id ? 'Отбивайтесь' : `Отбивается: ${name(g.defender)}`;
    else status = myTurn ? 'Подкиньте или «Бито»' : `Ждём: ${g.awaited.map(name).join(', ') || '…'}`;
  } else if (g.phase === 'take_pending') status = myTurn ? 'Подкиньте или «Пас»' : `${name(g.defender)} берёт`;
  const iAmActive = myTurn || (g.defender === me.id && g.unbeaten > 0);

  // hand layout
  const hw = Math.min(84, Math.max(56, handW * 0.19));
  const twoRows = hand.length > 14;
  const rows = twoRows ? [hand.slice(0, Math.ceil(hand.length / 2)), hand.slice(Math.ceil(hand.length / 2))] : [hand];
  const trumpRed = g.trumpSuit === 'H' || g.trumpSuit === 'D';
  const isPractice = snap.mode === 'practice';
  const total = snap.rules.turnSeconds || 1;
  const compact = opponents.length >= 4;

  const posOf = (id: string) => {
    if (id === me.id) return { x: 50, y: 74 };
    const k = opponents.findIndex((s) => s.id === id);
    return k >= 0 ? seatPos(k, opponents.length) : null;
  };

  return (
    <>
      <Header
        title={isPractice ? 'Практика' : `Стол #${snap.code}`}
        sub={modesLabel(snap.rules)}
        onBack={onLeave}
        right={<ChatButton />}
      />
      <div className="game">
        <div className="board">
          <div className="felt" />
          {opponents.map((s, k) => {
            const p = seatPos(k, opponents.length);
            const m = memberById[s.id];
            return (
              <div key={s.id} style={{ position: 'absolute', left: `${p.x}%`, top: `${p.y}%` }}>
                {m && <Opponent m={m} g={g} deadline={snap.deadline} total={total} compact={compact} />}
              </div>
            );
          })}
          <div className={`tablecards n${Math.min(3, Math.max(1, g.table.length))}`} aria-label="Стол">
            {g.table.map((p, i) => (
              <button
                key={p.a}
                className={`pair${targets.includes(i) ? ' target' : ''}`}
                onClick={() => onPair(i)}
                aria-label={`Атака ${p.a}${p.d ? `, побита ${p.d}` : ''}`}
                data-testid={`pair-${i}`}
              >
                <Card id={p.a} className="a enter" />
                {p.d && <Card key={p.d} id={p.d} className="d enter" />}
              </button>
            ))}
          </div>
          <div className="deck" aria-label={`Колода: ${g.deckCount}, козырь ${g.trumpCard}`}>
            <div className="deck-stack">
              {g.deckCount > 0 && <Card id={g.trumpCard} className="trump" />}
              {g.deckCount > 1 && <img className="card back" src={BACK} alt="" />}
              {g.deckCount > 6 && <img className="card back" src={BACK} alt="" />}
              {g.deckCount > 0 && <span className="deck-cnt">{g.deckCount}</span>}
            </div>
            <div className="trump-label">
              <b className={trumpRed ? 'red' : ''}>{SUIT_SYMBOL[g.trumpSuit]}</b>
              Козырь
            </div>
          </div>
          {g.discardCount > 0 && (
            <div className="discard" aria-label={`Бито: ${g.discardCount}`}>
              <div className="pile">
                <img className="card" src={BACK} alt="" style={{ transform: 'rotate(-12deg)' }} />
                <img className="card" src={BACK} alt="" style={{ transform: 'rotate(8deg)' }} />
              </div>
              Бито {g.discardCount}
            </div>
          )}
          {status && (
            <div className={`status-pill${iAmActive ? ' mine' : ''}`} role="status" data-testid="status">
              <span style={{ overflow: 'hidden', textOverflow: 'ellipsis' }}>{status}</span>
              {remaining !== null && <span className="t">{Math.ceil(remaining)}</span>}
            </div>
          )}
          {reactions.map((r) => {
            const p = posOf(r.from);
            return p ? <ReactionBubble key={r.ts + r.from} r={r} member={memberById[r.from]} x={p.x} y={p.y} /> : null;
          })}
        </div>
        <div ref={handRef} className={`hand${twoRows ? ' two-rows' : ''}`} style={{ ['--hw' as string]: `${hw}px` }} aria-label="Ваши карты">
          {rows.map((row, ri) => {
            const avail = handW - 16 - hw;
            const step = row.length > 1 ? Math.min(hw * 0.64, avail / (row.length - 1)) : 0;
            const width = hw + step * (row.length - 1);
            const left0 = (handW - width) / 2;
            return row.map((c, i) => {
              const legal = legalSet.has(c);
              const cls = `hc${legal ? ' legal' : L && (L.attack.length || Object.keys(L.defend).length) ? ' dim' : ''}${sel === c ? ' sel' : ''}`;
              return (
                <button
                  key={c}
                  className={cls}
                  style={{ left: left0 + i * step, zIndex: i + 1 + ri * 40, transform: twoRows && ri === 0 ? `translateY(-${Math.round(hw * 0.75)}px)` : undefined }}
                  onClick={() => onCard(c)}
                  aria-label={`Карта ${c}${legal ? ', можно сыграть' : ''}`}
                  data-testid={`hand-${c}`}
                >
                  <Card id={c} />
                </button>
              );
            });
          })}
        </div>
        <div className={`actions${snap.rules.perevodnoy ? '' : ' no-transfer'}`}>
          <button className="round-btn" onClick={() => setPicker(true)} aria-label="Реакция">
            🙂
          </button>
          <button
            className="act"
            aria-disabled={!L?.pass || busy}
            onClick={() => (L?.pass && !busy ? run('game:pass') : explain('pass'))}
            data-testid="act-pass"
          >
            {g.phase === 'take_pending' ? 'Пас' : 'Бито'}
          </button>
          {snap.rules.perevodnoy && (
            <button
              className="act transfer"
              aria-disabled={!L?.transfer.length || busy}
              onClick={() => (L?.transfer.length && !busy ? transfer() : explain('transfer'))}
              data-testid="act-transfer"
            >
              <Icon name="transfer" /> Перевести
            </button>
          )}
          <button
            className="act"
            aria-disabled={!L?.take || busy}
            onClick={() => (L?.take && !busy ? run('game:take') : explain('take'))}
            data-testid="act-take"
          >
            + Взять
          </button>
        </div>
      </div>
      {picker && <ReactionPicker snap={snap} onClose={() => setPicker(false)} />}
    </>
  );
}
