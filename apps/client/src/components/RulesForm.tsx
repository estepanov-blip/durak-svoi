import { DeckSize, Rules, TurnSeconds, maxPlayersForDeck } from '@durak/shared';
import { Seg, Toggle } from './ui';

export function RulesForm({ rules, onChange, showPlayers = true, minPlayers = 2 }: { rules: Rules; onChange: (r: Rules) => void; showPlayers?: boolean; minPlayers?: number }) {
  const set = (p: Partial<Rules>) => {
    const r = { ...rules, ...p };
    const cap = maxPlayersForDeck(r.deckSize);
    if (r.maxPlayers > cap) r.maxPlayers = cap;
    onChange(r);
  };
  const cap = maxPlayersForDeck(rules.deckSize);
  return (
    <>
      {showPlayers && (
        <div className="panel">
          <h3>Игроки</h3>
          <Seg
            value={rules.maxPlayers}
            options={[2, 3, 4, 5, 6].map((n) => ({ v: n, label: String(n) }))}
            onChange={(v) => set({ maxPlayers: v })}
            disabled={(v) => v > cap || v < minPlayers}
          />
          {rules.deckSize === 24 && <p className="muted" style={{ fontSize: 12, margin: '8px 0 0' }}>Колода 24 карты — максимум 4 игрока</p>}
        </div>
      )}
      <div className="panel">
        <h3>Колода</h3>
        <Seg<DeckSize>
          value={rules.deckSize}
          options={[
            { v: 24, label: '24 карты' },
            { v: 36, label: '36 карт' },
            { v: 52, label: '52 карты' },
          ]}
          onChange={(v) => set({ deckSize: v })}
          disabled={(v) => maxPlayersForDeck(v) < minPlayers}
        />
      </div>
      <div className="panel">
        <h3>Правила</h3>
        <Toggle icon="♤" title="Подкидной" sub="Можно подкидывать карты" value={rules.podkidnoy} onChange={(v) => set({ podkidnoy: v })} />
        <Toggle icon="transfer" title="Переводной" sub="Можно переводить ход" value={rules.perevodnoy} onChange={(v) => set({ perevodnoy: v })} />
        <Toggle
          icon="invite"
          title="Подкидывают все"
          sub={rules.podkidnoy ? 'Не только атакующий игрок' : 'Доступно при подкидном'}
          value={rules.throwInAll}
          disabled={!rules.podkidnoy}
          onChange={(v) => set({ throwInAll: v })}
        />
      </div>
      <div className="panel">
        <h3>Время на ход</h3>
        <Seg<TurnSeconds>
          value={rules.turnSeconds}
          options={[
            { v: 15, label: '15 сек' },
            { v: 30, label: '30 сек' },
            { v: 60, label: '60 сек' },
            { v: 0, label: 'Без лимита' },
          ]}
          onChange={(v) => set({ turnSeconds: v })}
        />
      </div>
    </>
  );
}
