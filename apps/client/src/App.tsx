import { useEffect, useState } from 'react';
import { authenticate, consumeStartParam, joinRoom, leaveRoom, loadConfig, useStore } from './net';
import { inTelegram, setBackButton, setClosingConfirmation } from './telegram';
import { makeDeck } from '@durak/shared';
import { A, Card, NetBanner, Sheet, Toasts } from './components/ui';
import { Menu, getAvatarChoice } from './screens/Menu';
import { CreateTable, PracticeSetup } from './screens/Setup';
import { Lobby } from './screens/Lobby';
import { Game } from './screens/Game';
import { Results } from './screens/Results';
import { ChatDrawer } from './screens/Chat';

type Screen = 'menu' | 'practice' | 'create';

/** QA page: every card face + back (open /?gallery). */
function CardGallery() {
  const cards = makeDeck(52);
  return (
    <div className="scroll" data-testid="gallery">
      <h3>52 карты + рубашка</h3>
      <div style={{ display: 'grid', gridTemplateColumns: 'repeat(auto-fill, minmax(52px, 1fr))', gap: 6 }}>
        {[...cards, 'back'].map((c) => (
          <Card key={c} id={c} />
        ))}
      </div>
    </div>
  );
}

function DevLogin() {
  const [name, setName] = useState(() => localStorage.getItem('durak.devName') ?? '');
  const go = async () => {
    localStorage.setItem('durak.devName', name.trim());
    await authenticate(name.trim() || 'Игрок');
  };
  return (
    <div className="center-msg">
      <img className="logo" src={A('ui/logo_reference.png')} alt="Дурак — Свои" />
      <p className="muted" style={{ margin: 0 }}>
        Локальный режим разработки (без Telegram).
        <br />
        Каждая вкладка — отдельный игрок.
      </p>
      <form
        className="stack"
        onSubmit={(e) => {
          e.preventDefault();
          go();
        }}
      >
        <input className="field" placeholder="Ваше имя" value={name} onChange={(e) => setName(e.target.value)} maxLength={24} autoFocus data-testid="dev-name" />
        <button className="btn btn-primary" type="submit" data-testid="dev-login">
          Войти
        </button>
      </form>
    </div>
  );
}

export function App() {
  const me = useStore((s) => s.me);
  const config = useStore((s) => s.config);
  const connected = useStore((s) => s.connected);
  const snap = useStore((s) => s.snap);
  const authError = useStore((s) => s.authError);
  const roomPending = useStore((s) => s.roomPending);
  const [screen, setScreen] = useState<Screen>('menu');
  const [booting, setBooting] = useState(true);
  const [confirmLeave, setConfirmLeave] = useState(false);

  useEffect(() => {
    (async () => {
      try {
        await loadConfig();
        if (inTelegram || sessionStorage.getItem('durak.session')) await authenticate();
      } catch {
        /* shown via authError */
      }
      setBooting(false);
    })();
  }, []);

  // deep link: join the invited room once connected
  useEffect(() => {
    if (!me || !connected) return;
    const token = consumeStartParam();
    if (token) joinRoom(token, getAvatarChoice(!!me.photo));
  }, [me, connected]);

  useEffect(() => {
    if (snap) setScreen('menu');
  }, [snap?.roomId]);

  const leave = async () => {
    setConfirmLeave(false);
    await leaveRoom();
    setScreen('menu');
  };
  const onBack = (() => {
    if (snap) {
      if (snap.status === 'playing') return () => setConfirmLeave(true);
      return leave;
    }
    if (screen !== 'menu') return () => setScreen('menu');
    return null;
  })();

  useEffect(() => {
    setBackButton(onBack);
    return () => setBackButton(null);
  }, [onBack]);
  useEffect(() => {
    setClosingConfirmation(snap?.status === 'playing');
  }, [snap?.status]);

  let body: React.ReactNode;
  if (new URLSearchParams(location.search).has('gallery')) body = <CardGallery />;
  else if (booting) body = <div className="center-msg"><div className="spinner" /></div>;
  else if (!me) {
    if (config?.devAuth && !inTelegram) body = <DevLogin />;
    else
      body = (
        <div className="center-msg">
          <img className="logo" src={A('ui/logo_reference.png')} alt="" />
          <p>{authError ?? 'Откройте приложение через Telegram-бота.'}</p>
        </div>
      );
  } else if ((!connected || roomPending) && !snap) body = <div className="center-msg"><div className="spinner" /><p className="muted">Подключаемся…</p></div>;
  else if (snap?.status === 'lobby') body = <Lobby snap={snap} onLeave={leave} />;
  else if (snap?.status === 'playing' && snap.game) body = <Game snap={snap} onLeave={() => setConfirmLeave(true)} />;
  else if (snap?.status === 'results') body = <Results snap={snap} onMenu={leave} />;
  else if (screen === 'practice') body = <PracticeSetup onBack={() => setScreen('menu')} />;
  else if (screen === 'create') body = <CreateTable onBack={() => setScreen('menu')} />;
  else body = <Menu onPractice={() => setScreen('practice')} onFriends={() => setScreen('create')} />;

  return (
    <div className="app">
      <NetBanner />
      {body}
      {snap && snap.mode === 'friends' && <ChatDrawer snap={snap} />}
      {confirmLeave && (
        <Sheet title="Покинуть партию?" onClose={() => setConfirmLeave(false)}>
          <div className="stack" style={{ padding: 16 }}>
            <p className="muted" style={{ margin: 0, textAlign: 'center' }}>
              {snap?.mode === 'practice'
                ? 'Партия с ботами будет завершена.'
                : 'Ваше место останется за столом, но ходы будут делаться автоматически. Вернуться можно по ссылке-приглашению.'}
            </p>
            <button className="btn btn-danger" onClick={leave} data-testid="confirm-leave">
              Покинуть стол
            </button>
            <button className="btn btn-ghost btn-sm" onClick={() => setConfirmLeave(false)}>
              Остаться
            </button>
          </div>
        </Sheet>
      )}
      <Toasts />
    </div>
  );
}
