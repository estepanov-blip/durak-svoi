import { useEffect, useRef, useState } from 'react';
import { CHARACTERS, CHAT_MAX_LEN, QUICK_EMOJI, RoomSnapshot } from '@durak/shared';
import { react, sendChat, setChatOpen, toggleMutePopups, toggleMuteUser, useStore } from '../net';
import { Avatar, Icon, Sheet, charImg, useCountdown } from '../components/ui';

export function ChatButton() {
  const unread = useStore((s) => s.unread);
  const mode = useStore((s) => s.snap?.mode);
  if (mode !== 'friends') return null;
  return (
    <button className="icon-btn" onClick={() => setChatOpen(true)} aria-label={`Чат стола${unread ? `, непрочитано ${unread}` : ''}`} data-testid="chat-open">
      <Icon name="chat" />
      {unread > 0 && <span className="badge">{unread > 99 ? '99+' : unread}</span>}
    </button>
  );
}

const fmt = (ts: number) => new Date(ts).toLocaleTimeString('ru-RU', { hour: '2-digit', minute: '2-digit' });

export function ChatDrawer({ snap }: { snap: RoomSnapshot }) {
  const open = useStore((s) => s.chatOpen);
  const chat = useStore((s) => s.chat);
  const me = useStore((s) => s.me)!;
  const muted = useStore((s) => s.mutedUsers);
  const mutePopups = useStore((s) => s.mutePopups);
  const [text, setText] = useState('');
  const [sending, setSending] = useState(false);
  const listRef = useRef<HTMLDivElement>(null);
  const remaining = useCountdown(snap.deadline);
  useEffect(() => {
    listRef.current?.scrollTo({ top: listRef.current.scrollHeight });
  }, [chat.length, open]);
  if (!open) return null;
  const visible = chat.filter((m) => !muted.includes(m.userId) || m.userId === me.id);
  const memberOf = (id: string) => snap.members.find((m) => m.id === id);
  const g = snap.game;
  const turnName = g && snap.status === 'playing' ? memberOf(g.awaited[0] ?? g.attacker)?.name : null;
  const send = async () => {
    const t = text.trim();
    if (!t || sending) return;
    setSending(true);
    const ok = await sendChat(t);
    setSending(false);
    if (ok) setText('');
  };
  return (
    <>
      <div className="backdrop" onClick={() => setChatOpen(false)} />
      <div className="chat" role="dialog" aria-label="Чат стола" data-testid="chat">
        <div className="sheet-grab" />
        <div className="sheet-h">
          <button className="icon-btn" onClick={toggleMutePopups} aria-label={mutePopups ? 'Включить всплывающие' : 'Выключить всплывающие'} title="Всплывающие сообщения">
            <span style={{ fontSize: 18 }}>{mutePopups ? '🔕' : '🔔'}</span>
          </button>
          <div style={{ textAlign: 'center' }}>
            <b style={{ fontSize: 17 }}>Чат стола</b>
            {turnName && (
              <div className="chat-turn">
                Ход: {turnName}
                {remaining !== null && ` · ${Math.ceil(remaining)} с`}
              </div>
            )}
          </div>
          <button className="icon-btn" onClick={() => setChatOpen(false)} aria-label="Закрыть чат">
            <Icon name="close" />
          </button>
        </div>
        <div className="mute-row" aria-label="Скрыть сообщения игрока">
          {snap.members
            .filter((m) => !m.isBot && m.id !== me.id)
            .map((m) => (
              <button key={m.id} aria-pressed={muted.includes(m.id)} onClick={() => toggleMuteUser(m.id)}>
                {muted.includes(m.id) ? '🔇' : '🔈'} {m.name}
              </button>
            ))}
        </div>
        <div className="chat-list" ref={listRef}>
          {visible.length === 0 && <div className="muted" style={{ textAlign: 'center', marginTop: 20 }}>Сообщений пока нет. Напишите первым!</div>}
          {visible.map((m) => {
            const mem = memberOf(m.userId);
            const mine = m.userId === me.id;
            return (
              <div key={m.id} className={`msg${mine ? ' mine' : ''}`}>
                {!mine && <Avatar m={mem ?? { avatar: 'tg', photoUrl: null, name: m.name }} />}
                <div className="msg-b">
                  {!mine && <div className="n">{m.name}</div>}
                  {/* rendered as text node → HTML is escaped by React */}
                  <div className="tx">{m.text}</div>
                  <div className="tm">{fmt(m.ts)}</div>
                </div>
              </div>
            );
          })}
        </div>
        {text.length > CHAT_MAX_LEN - 100 && (
          <div className="counter">
            {text.length}/{CHAT_MAX_LEN}
          </div>
        )}
        <form
          className="chat-input"
          onSubmit={(e) => {
            e.preventDefault();
            send();
          }}
        >
          <input
            value={text}
            maxLength={CHAT_MAX_LEN}
            onChange={(e) => setText(e.target.value)}
            placeholder="Сообщение…"
            aria-label="Сообщение"
            enterKeyHint="send"
            data-testid="chat-input"
          />
          <button className="send" type="submit" disabled={!text.trim() || sending} aria-label="Отправить">
            <Icon name="invite" />
          </button>
        </form>
      </div>
    </>
  );
}

export function ReactionPicker({ snap, onClose }: { snap: RoomSnapshot; onClose: () => void }) {
  const me = useStore((s) => s.me)!;
  const mine = snap.members.find((m) => m.id === me.id);
  const ch = mine && mine.avatar !== 'tg' ? CHARACTERS.find((c) => c.id === mine.avatar) : null;
  const send = (k: 'emoji' | 'emotion', v: string) => {
    react(k, v);
    onClose();
  };
  return (
    <Sheet title="Реакция" onClose={onClose}>
      {ch && (
        <div className="emo-faces">
          {[1, 2].map((i) => (
            <button key={i} onClick={() => send('emotion', String(i))} aria-label={`${ch.name}: ${ch.emotions[i]}`}>
              <img src={charImg(ch.id, i)} alt="" />
            </button>
          ))}
        </div>
      )}
      <div className="emoji-grid">
        {QUICK_EMOJI.map((e) => (
          <button key={e} onClick={() => send('emoji', e)}>
            {e}
          </button>
        ))}
      </div>
    </Sheet>
  );
}
