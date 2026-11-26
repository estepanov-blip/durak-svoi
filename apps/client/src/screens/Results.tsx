import { RoomSnapshot } from '@durak/shared';
import { cmd, useStore } from '../net';
import { Avatar, Header } from '../components/ui';
import { ChatButton } from './Chat';

export function Results({ snap, onMenu }: { snap: RoomSnapshot; onMenu: () => void }) {
  const me = useStore((s) => s.me)!;
  const r = snap.results!;
  const byId = Object.fromEntries(snap.members.map((m) => [m.id, m]));
  const loser = r.loser ? byId[r.loser] : null;
  const rows = Object.entries(r.places)
    .filter(([id]) => byId[id])
    .sort((a, b) => a[1] - b[1]);
  const iLost = r.loser === me.id;
  return (
    <>
      <Header title="Итоги партии" sub={snap.mode === 'practice' ? 'Практика' : `Стол #${snap.code} · партия ${r.gamesPlayed}`} onBack={onMenu} right={<ChatButton />} />
      <div className="results" data-testid="results">
        <div className="res-hero">
          {loser ? (
            <>
              <Avatar m={loser} />
              <h2>{iLost ? 'Вы — дурак!' : `Дурак — ${loser.name}`}</h2>
              <p>{iLost ? 'Ничего, реванш всё исправит 😉' : 'Остальные вышли раньше'}</p>
            </>
          ) : (
            <>
              <div style={{ fontSize: 64 }}>🤝</div>
              <h2>Ничья</h2>
              <p>Последние игроки вышли одновременно</p>
            </>
          )}
        </div>
        <div className="panel">
          <h3>Места</h3>
          {rows.map(([id, place]) => {
            const m = byId[id];
            const isLoser = id === r.loser;
            return (
              <div className="res-row" key={id}>
                <span className="pl">{isLoser ? '🃏' : place}</span>
                <Avatar m={m} />
                <div>
                  <b>{id === me.id ? `${m.name} (вы)` : m.name}</b>
                  <div className="muted" style={{ fontSize: 12 }}>
                    {isLoser ? 'остался с картами' : place === 1 ? 'вышел первым' : 'вышел'}
                    {m.left ? ' · покинул стол' : ''}
                  </div>
                </div>
                <span className="muted" title="Сколько раз был дураком за этим столом">
                  🃏×{r.durakCount[id] ?? 0}
                </span>
              </div>
            );
          })}
        </div>
      </div>
      <div className="lobby-bottom">
        <button className="btn btn-accent" onClick={() => cmd('room:rematch')} data-testid="rematch">
          {snap.mode === 'practice' ? 'Ещё партию' : 'Реванш'}
        </button>
        <button className="btn btn-ghost btn-sm" onClick={onMenu} data-testid="to-menu">
          В меню
        </button>
      </div>
    </>
  );
}
