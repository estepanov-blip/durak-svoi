import { useState } from 'react';
import { AvatarChoice, CHARACTERS, MemberView, RoomSnapshot, Rules } from '@durak/shared';
import { cmd, inviteLink, toast, useStore } from '../net';
import { shareLink } from '../telegram';
import { RulesForm } from '../components/RulesForm';
import { Avatar, Header, Icon, RuleChips, Sheet, modesLabel, seatPos } from '../components/ui';
import { ChatButton } from './Chat';

export function SeatAvatar({ m, compact, children }: { m: MemberView; compact?: boolean; children?: React.ReactNode }) {
  return (
    <div className={`seat${compact ? ' compact' : ''}`}>
      <div style={{ position: 'relative' }}>
        {m.isHost && <span className="host-crown" aria-label="хост">👑</span>}
        <Avatar m={m} off={!m.connected || m.left} />
        {m.ready && (
          <span className="ready-dot" aria-label="готов">
            <img src="/assets/ui/check.svg" alt="" />
          </span>
        )}
      </div>
      <span className="name">{m.name}</span>
      {children}
    </div>
  );
}

export function Lobby({ snap, onLeave }: { snap: RoomSnapshot; onLeave: () => void }) {
  const me = useStore((s) => s.me)!;
  const [settings, setSettings] = useState(false);
  const [botPick, setBotPick] = useState(false);
  const [draft, setDraft] = useState<Rules>(snap.rules);
  const isHost = snap.hostId === me.id;
  const mine = snap.members.find((m) => m.id === me.id)!;
  const others = (() => {
    const i = snap.members.findIndex((m) => m.id === me.id);
    return [...snap.members.slice(i + 1), ...snap.members.slice(0, i)];
  })();
  const empty = Math.max(0, snap.rules.maxPlayers - snap.members.length);
  const total = others.length + empty;
  const readyCount = snap.members.filter((m) => m.ready).length;
  const humans = snap.members.filter((m) => !m.isBot).length;
  const link = snap.inviteToken ? inviteLink(snap.inviteToken) : '';

  const invite = async () => {
    if (shareLink(link, 'Садись за мой стол в «Дурак — Свои» 🃏')) return;
    try {
      await navigator.clipboard.writeText(link);
      toast('Ссылка скопирована');
    } catch {
      prompt('Скопируйте ссылку', link);
    }
  };
  const copy = async () => {
    try {
      await navigator.clipboard.writeText(link);
      toast('Ссылка скопирована');
    } catch {
      prompt('Скопируйте ссылку', link);
    }
  };
  const canStart = humans >= 2 && snap.members.every((m) => m.ready || m.isHost);

  return (
    <>
      <Header
        title={`Стол #${snap.code}`}
        sub={modesLabel(snap.rules)}
        onBack={onLeave}
        right={
          <>
            <button className="icon-btn" onClick={copy} aria-label="Скопировать ссылку">
              <Icon name="invite" />
            </button>
            <ChatButton />
            {isHost && (
              <button
                className="icon-btn"
                aria-label="Настройки стола"
                onClick={() => {
                  setDraft(snap.rules);
                  setSettings(true);
                }}
              >
                <Icon name="settings" />
              </button>
            )}
          </>
        }
      />
      <div className="table-wrap">
        <div className="felt" />
        <div className="lobby-center">
          <b>
            {readyCount} / {snap.members.length}
          </b>
          <small>Готовы</small>
        </div>
        {others.map((m, k) => {
          const p = seatPos(k, total);
          return (
            <div key={m.id} style={{ position: 'absolute', left: `${p.x}%`, top: `${p.y}%` }}>
              <SeatAvatar m={m} compact={total >= 4}>
                {isHost && m.isBot && (
                  <button className="role off" onClick={() => cmd('room:removeBot', { botId: m.id })} aria-label={`Убрать ${m.name}`}>
                    убрать
                  </button>
                )}
              </SeatAvatar>
            </div>
          );
        })}
        {Array.from({ length: empty }, (_, j) => {
          const p = seatPos(others.length + j, total);
          return (
            <div key={`e${j}`} style={{ position: 'absolute', left: `${p.x}%`, top: `${p.y}%` }}>
              <button className={`seat empty-seat${total >= 4 ? ' compact' : ''}`} onClick={isHost ? () => setBotPick(true) : invite} aria-label="Свободное место">
                <div className="ava">+</div>
                <span className="name muted">{isHost ? 'Пригласить/бот' : 'Свободно'}</span>
              </button>
            </div>
          );
        })}
        <div style={{ position: 'absolute', left: '50%', top: '86%' }}>
          <SeatAvatar m={{ ...mine, name: 'Вы' }} />
        </div>
      </div>
      <div className="lobby-bottom">
        <RuleChips rules={snap.rules} />
        <div className="row" style={{ justifyContent: 'center', gap: 6 }}>
          {(['tg', ...CHARACTERS.map((c) => c.id)] as AvatarChoice[])
            .filter((a) => a !== 'tg' || me.photo)
            .map((a) => (
              <button
                key={a}
                className="role off"
                style={{ background: mine.avatar === a ? 'var(--primary)' : undefined, minHeight: 28, padding: '2px 10px' }}
                onClick={() => {
                  localStorage.setItem('durak.avatar', a);
                  cmd('room:avatar', { avatar: a });
                }}
              >
                {a === 'tg' ? 'Фото TG' : CHARACTERS.find((c) => c.id === a)!.name}
              </button>
            ))}
        </div>
        {isHost ? (
          <button className="btn btn-primary" disabled={!canStart} onClick={() => cmd('room:start')} data-testid="start-game">
            {humans < 2 ? 'Ждём друзей…' : canStart ? 'Начать игру' : 'Ждём готовности…'}
          </button>
        ) : (
          <button className={`btn ${mine.ready ? 'btn-ghost' : 'btn-primary'}`} onClick={() => cmd('room:ready', { ready: !mine.ready })} data-testid="ready">
            {mine.ready ? 'Не готов' : 'Готов'}
          </button>
        )}
        <button className="btn btn-ghost btn-sm" onClick={invite} data-testid="invite" data-link={link}>
          <Icon name="invite" /> Пригласить по ссылке
        </button>
      </div>

      {settings && (
        <Sheet title="Настройки стола" onClose={() => setSettings(false)}>
          <div className="scroll">
            <RulesForm rules={draft} onChange={setDraft} minPlayers={snap.members.length} />
            <button
              className="btn btn-primary"
              onClick={async () => {
                const a = await cmd('room:settings', { rules: draft });
                if (a.ok) {
                  setSettings(false);
                  toast('Правила обновлены — готовность сброшена');
                }
              }}
            >
              Сохранить
            </button>
          </div>
        </Sheet>
      )}
      {botPick && (
        <Sheet title="Свободное место" onClose={() => setBotPick(false)}>
          <div style={{ padding: 16 }} className="stack">
            <button className="btn btn-primary btn-sm" onClick={() => (setBotPick(false), invite())}>
              <Icon name="invite" /> Пригласить друга
            </button>
            <div className="muted" style={{ fontSize: 13, textAlign: 'center' }}>
              или посадить бота
            </div>
            <div className="char-cards">
              {CHARACTERS.map((c) => (
                <button
                  key={c.id}
                  className="char-card"
                  onClick={async () => {
                    const a = await cmd('room:addBot', { profile: c.id });
                    if (a.ok) setBotPick(false);
                  }}
                >
                  <img src={`/assets/characters/${c.id}_0.png`} alt="" />
                  <b>{c.name}</b>
                  <small>{c.tagline}</small>
                </button>
              ))}
            </div>
          </div>
        </Sheet>
      )}
    </>
  );
}
