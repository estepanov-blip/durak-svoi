import { useState } from 'react';
import { BotProfile, CHARACTERS, DEFAULT_RULES, Rules, maxPlayersForDeck } from '@durak/shared';
import { createRoom, useStore } from '../net';
import { RulesForm } from '../components/RulesForm';
import { Avatar, Header } from '../components/ui';
import { getAvatarChoice } from './Menu';

const ORDER: BotProfile[] = ['masha', 'meglin', 'matthew'];

function loadRules(key: string, fallback: Rules): Rules {
  try {
    const r = JSON.parse(localStorage.getItem(key) ?? 'null');
    if (r && typeof r.deckSize === 'number') return { ...fallback, ...r };
  } catch {
    /* ignore */
  }
  return fallback;
}

export function PracticeSetup({ onBack }: { onBack: () => void }) {
  const me = useStore((s) => s.me)!;
  const [rules, setRules] = useState<Rules>(() => loadRules('durak.practiceRules', { ...DEFAULT_RULES, turnSeconds: 0 }));
  const [bots, setBots] = useState<BotProfile[]>(() => {
    try {
      const b = JSON.parse(localStorage.getItem('durak.practiceBots') ?? 'null');
      if (Array.isArray(b) && b.length) return b;
    } catch {
      /* ignore */
    }
    return ['masha', 'meglin', 'matthew'];
  });
  const [busy, setBusy] = useState(false);
  const cap = maxPlayersForDeck(rules.deckSize) - 1;
  const slots = 5;
  const cycle = (i: number) => {
    const b = [...bots];
    if (i >= b.length) b.push(ORDER[i % 3]);
    else {
      const next = ORDER.indexOf(b[i]) + 1;
      if (next >= ORDER.length) b.splice(i, 1);
      else b[i] = ORDER[next];
    }
    setBots(b.length ? b.slice(0, cap) : ['masha']);
  };
  const effective = bots.slice(0, cap);
  const start = async () => {
    setBusy(true);
    localStorage.setItem('durak.practiceRules', JSON.stringify(rules));
    localStorage.setItem('durak.practiceBots', JSON.stringify(effective));
    await createRoom({ mode: 'practice', rules: { ...rules, maxPlayers: 1 + effective.length }, bots: effective, avatar: getAvatarChoice(!!me.photo) });
    setBusy(false);
  };
  return (
    <>
      <Header title="Практика" sub="Вы против ботов" onBack={onBack} />
      <div className="scroll">
        <div className="panel">
          <h3>Соперники · {effective.length}</h3>
          <div className="bot-slots">
            {Array.from({ length: slots }, (_, i) => {
              const b = effective[i];
              const locked = i >= cap;
              const c = CHARACTERS.find((x) => x.id === b);
              return (
                <button key={i} className={`bot-slot${b ? ' on' : ''}`} onClick={() => cycle(Math.min(i, effective.length))} disabled={locked || (!b && i > effective.length)} aria-label={b ? `Бот ${c!.name}, сменить` : 'Добавить бота'}>
                  {b ? (
                    <>
                      <Avatar m={{ avatar: b, photoUrl: null, name: c!.name }} />
                      {c!.name}
                    </>
                  ) : (
                    <span className="plus">{locked ? '—' : '+'}</span>
                  )}
                </button>
              );
            })}
          </div>
          <p className="muted" style={{ fontSize: 12, margin: '10px 0 0' }}>
            Нажмите на место, чтобы сменить персонажа или убрать бота. Маша — сбалансированная, Меглин — бережёт козыри, Мэттью — любит подкидывать.
          </p>
        </div>
        <RulesForm rules={rules} onChange={setRules} showPlayers={false} />
      </div>
      <div className="lobby-bottom">
        <button className="btn btn-accent" onClick={start} disabled={busy || !effective.length} data-testid="practice-start">
          ▶ Начать игру
        </button>
      </div>
    </>
  );
}

export function CreateTable({ onBack }: { onBack: () => void }) {
  const me = useStore((s) => s.me)!;
  const [rules, setRules] = useState<Rules>(() => loadRules('durak.friendsRules', DEFAULT_RULES));
  const [busy, setBusy] = useState(false);
  const create = async () => {
    setBusy(true);
    localStorage.setItem('durak.friendsRules', JSON.stringify(rules));
    await createRoom({ mode: 'friends', rules, avatar: getAvatarChoice(!!me.photo) });
    setBusy(false);
  };
  return (
    <>
      <Header title="Создать стол" onBack={onBack} />
      <div className="scroll">
        <RulesForm rules={rules} onChange={setRules} />
      </div>
      <div className="lobby-bottom">
        <button className="btn btn-primary" onClick={create} disabled={busy} data-testid="create-table">
          Создать стол
        </button>
      </div>
    </>
  );
}
