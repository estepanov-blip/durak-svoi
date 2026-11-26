import { useState } from 'react';
import { AvatarChoice, CHARACTERS } from '@durak/shared';
import { joinRoom, toast, useStore } from '../net';
import { A, Avatar, Icon, Sheet } from '../components/ui';

export function getAvatarChoice(hasPhoto: boolean): AvatarChoice {
  const v = localStorage.getItem('durak.avatar') as AvatarChoice | null;
  if (v && (v === 'tg' || CHARACTERS.some((c) => c.id === v))) return v === 'tg' && !hasPhoto ? 'masha' : v;
  return hasPhoto ? 'tg' : 'masha';
}

export function Menu({ onPractice, onFriends }: { onPractice: () => void; onFriends: () => void }) {
  const me = useStore((s) => s.me)!;
  const [avatar, setAvatar] = useState<AvatarChoice>(getAvatarChoice(!!me.photo));
  const [joinOpen, setJoinOpen] = useState(false);
  const [link, setLink] = useState('');
  const pick = (a: AvatarChoice) => {
    setAvatar(a);
    localStorage.setItem('durak.avatar', a);
  };
  const doJoin = async () => {
    const m = link.trim().match(/(?:startapp=|join=)([A-Za-z0-9_-]+)/) ?? link.trim().match(/^([A-Za-z0-9_-]{16,64})$/);
    if (!m) return toast('Не похоже на ссылку-приглашение', 'error');
    const a = await joinRoom(m[1], avatar);
    if (a.ok) setJoinOpen(false);
  };
  return (
    <div className="menu">
      <img className="logo" src={A('ui/logo_reference.png')} alt="Дурак — Свои" />
      <div className="menu-hello">
        Привет, <b style={{ color: 'var(--text)' }}>{me.name}</b>! Твой аватар:
      </div>
      <div className="menu-chars" role="radiogroup" aria-label="Аватар">
        {me.photo && (
          <button className="menu-char" aria-pressed={avatar === 'tg'} onClick={() => pick('tg')}>
            <Avatar m={{ avatar: 'tg', photoUrl: me.photo, name: me.name }} size={56} />
            Telegram
          </button>
        )}
        {CHARACTERS.map((c) => (
          <button key={c.id} className="menu-char" aria-pressed={avatar === c.id} onClick={() => pick(c.id)}>
            <Avatar m={{ avatar: c.id, photoUrl: null, name: c.name }} size={56} />
            {c.name}
          </button>
        ))}
      </div>
      <button className="btn btn-accent" onClick={onPractice} data-testid="menu-practice">
        <span aria-hidden>▶</span> Практика
      </button>
      <button className="btn btn-primary" onClick={onFriends} data-testid="menu-friends">
        <Icon name="invite" /> Играть с друзьями
      </button>
      <button className="btn btn-ghost btn-sm" onClick={() => setJoinOpen(true)}>
        <Icon name="invite" /> Присоединиться по ссылке
      </button>
      <p className="muted" style={{ textAlign: 'center', fontSize: 12, margin: '6px 0 0' }}>
        Без ставок. Только игра со своими.
      </p>
      {joinOpen && (
        <Sheet title="Присоединиться" onClose={() => setJoinOpen(false)}>
          <div className="stack" style={{ padding: 16 }}>
            <input className="field" placeholder="Вставьте ссылку-приглашение" value={link} onChange={(e) => setLink(e.target.value)} autoFocus />
            <button className="btn btn-primary" onClick={doJoin} disabled={!link.trim()}>
              Войти за стол
            </button>
          </div>
        </Sheet>
      )}
    </div>
  );
}
