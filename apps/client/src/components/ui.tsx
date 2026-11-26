import { ReactNode, useEffect, useState } from 'react';
import { CHARACTERS, MemberView, Reaction, Rules, SUIT_SYMBOL, Suit } from '@durak/shared';
import { toast, useStore } from '../net';
import { viewportReport } from '../telegram';

let titleTaps: number[] = [];
function diagTap() {
  const t = Date.now();
  titleTaps = [...titleTaps.filter((x) => t - x < 3000), t];
  if (titleTaps.length >= 5) {
    titleTaps = [];
    toast(viewportReport(), 'info', 15000);
  }
}

export const A = (p: string) => `/assets/${p}`;
export const cardSrc = (c: string) => A(`cards/${c}.svg`);
export const BACK = A('cards/back.svg');
export const charImg = (id: string, emo = 0) => A(`characters/${id}_${emo}.png`);
export const CHAR_NAME: Record<string, string> = Object.fromEntries(CHARACTERS.map((c) => [c.id, c.name]));

export function Icon({ name, alt = '' }: { name: string; alt?: string }) {
  return <img src={A(`ui/${name}.svg`)} alt={alt} draggable={false} />;
}

export function Header({ title, sub, onBack, right }: { title: ReactNode; sub?: ReactNode; onBack?: () => void; right?: ReactNode }) {
  return (
    <header className="hdr">
      <div>
        {onBack && (
          <button className="icon-btn" onClick={onBack} aria-label="Назад">
            <Icon name="back" />
          </button>
        )}
      </div>
      <div className="hdr-title" onClick={diagTap}>
        <b>{title}</b>
        {sub && <small>{sub}</small>}
      </div>
      <div className="hdr-actions">{right}</div>
    </header>
  );
}

export function Avatar({ m, size, emotion = 0, off }: { m: Pick<MemberView, 'avatar' | 'photoUrl' | 'name'>; size?: number; emotion?: number; off?: boolean }) {
  const style = size ? ({ ['--s' as string]: `${size}px` } as React.CSSProperties) : undefined;
  const [broken, setBroken] = useState(false);
  let inner: ReactNode;
  if (m.avatar !== 'tg') inner = <img src={charImg(m.avatar, emotion)} alt="" draggable={false} />;
  else if (m.photoUrl && !broken) inner = <img src={m.photoUrl} alt="" onError={() => setBroken(true)} draggable={false} referrerPolicy="no-referrer" />;
  else inner = <span aria-hidden>{(m.name || '?').trim().charAt(0).toUpperCase()}</span>;
  return (
    <div className={`ava${off ? ' off' : ''}`} style={style}>
      {inner}
    </div>
  );
}

export function Card({ id, className = '', alt }: { id: string; className?: string; alt?: string }) {
  return <img className={`card ${className}`} src={id === 'back' ? BACK : cardSrc(id)} alt={alt ?? cardLabel(id)} draggable={false} />;
}

export function cardLabel(c: string) {
  if (c === 'back') return 'рубашка';
  const r = c.slice(0, -1);
  const s = c.slice(-1) as Suit;
  return `${r}${SUIT_SYMBOL[s]}`;
}

export function Seg<T extends string | number>({ value, options, onChange, disabled }: { value: T; options: { v: T; label: string }[]; onChange: (v: T) => void; disabled?: (v: T) => boolean }) {
  return (
    <div className="seg" role="group">
      {options.map((o) => (
        <button key={String(o.v)} aria-pressed={value === o.v} disabled={disabled?.(o.v)} onClick={() => onChange(o.v)}>
          {o.label}
        </button>
      ))}
    </div>
  );
}

export function Toggle({ icon, title, sub, value, onChange, disabled }: { icon: string; title: string; sub: string; value: boolean; onChange: (v: boolean) => void; disabled?: boolean }) {
  return (
    <div className="toggle-row">
      {/^[a-z]+$/.test(icon) ? <Icon name={icon} /> : <span style={{ fontSize: 22, textAlign: 'center', opacity: 0.85 }}>{icon}</span>}
      <div>
        <b>{title}</b>
        <small>{sub}</small>
      </div>
      <div>
        <button className="switch" role="switch" aria-checked={value} aria-label={title} disabled={disabled} onClick={() => onChange(!value)} />
        <div className="switch-label">{value ? 'вкл' : 'выкл'}</div>
      </div>
    </div>
  );
}

/** Uses the server clock offset to show remaining seconds. */
export function useCountdown(deadline: number | null): number | null {
  const offset = useStore((s) => s.clockOffset);
  const [, setTick] = useState(0);
  useEffect(() => {
    if (!deadline) return;
    const t = setInterval(() => setTick((x) => x + 1), 250);
    return () => clearInterval(t);
  }, [deadline]);
  if (!deadline) return null;
  return Math.max(0, (deadline - (Date.now() + offset)) / 1000);
}

export function TimerRing({ remaining, total }: { remaining: number; total: number }) {
  const r = 30;
  const c = 2 * Math.PI * r;
  const frac = Math.max(0, Math.min(1, remaining / total));
  return (
    <svg className="timer-ring" viewBox="0 0 64 64" aria-hidden>
      <circle className="bgc" cx="32" cy="32" r={r} />
      <circle
        className={`fg${remaining < 5 ? ' low' : ''}`}
        cx="32"
        cy="32"
        r={r}
        strokeDasharray={c}
        strokeDashoffset={c * (1 - frac)}
        transform="rotate(-90 32 32)"
      />
    </svg>
  );
}

export function RuleChips({ rules }: { rules: Rules }) {
  return (
    <div className="chips" aria-label="Правила стола">
      <span className="chip">
        🂠 {rules.deckSize} карт
      </span>
      <span className={`chip${rules.podkidnoy ? '' : ' off'}`}>♤ Подкидной</span>
      <span className={`chip${rules.perevodnoy ? '' : ' off'}`}>
        <Icon name="transfer" /> Переводной
      </span>
      {rules.podkidnoy && <span className={`chip${rules.throwInAll ? '' : ' off'}`}>Подкидывают все</span>}
      <span className="chip">
        <Icon name="clock" /> {rules.turnSeconds ? `${rules.turnSeconds} сек` : 'без лимита'}
      </span>
    </div>
  );
}

export function modesLabel(r: Rules) {
  const parts = [];
  if (r.podkidnoy) parts.push('Подкидной');
  if (r.perevodnoy) parts.push('Переводной');
  if (!parts.length) parts.push('Классика');
  return parts.join(' · ');
}

/** Seat position for opponent k of m (me at the bottom), clockwise from my left. */
export function seatPos(k: number, m: number): { x: number; y: number } {
  // wider arc for crowded tables so neighbours do not overlap
  const spread = m >= 4 ? 0.18 : 0;
  const phi = Math.PI - spread + ((k + 1) * (Math.PI + 2 * spread)) / (m + 1);
  return { x: 50 + (m >= 4 ? 42 : 40) * Math.cos(phi), y: 47 + 34 * Math.sin(phi) };
}

export function Toasts() {
  const toasts = useStore((s) => s.toasts);
  return (
    <div className="toasts" role="status" aria-live="polite">
      {toasts.map((t) => (
        <div key={t.id} className={`toast ${t.kind}`}>
          {t.text}
        </div>
      ))}
    </div>
  );
}

export function NetBanner() {
  const connected = useStore((s) => s.connected);
  const ever = useStore((s) => s.everConnected);
  if (connected || !ever) return null;
  return <div className="net-banner">Нет соединения — переподключаемся…</div>;
}

export function Sheet({ title, onClose, children }: { title: string; onClose: () => void; children: ReactNode }) {
  return (
    <>
      <div className="backdrop" onClick={onClose} />
      <div className="sheet" role="dialog" aria-label={title}>
        <div className="sheet-grab" />
        <div className="sheet-h">
          <span />
          <b>{title}</b>
          <button className="icon-btn" onClick={onClose} aria-label="Закрыть">
            <Icon name="close" />
          </button>
        </div>
        {children}
      </div>
    </>
  );
}

/** Reaction bubble — visually distinct from game actions (labelled «реакция»). */
export function ReactionBubble({ r, member, x, y }: { r: Reaction; member?: MemberView; x: number; y: number }) {
  const isFace = r.kind === 'emotion' && member && member.avatar !== 'tg';
  return (
    <div className="bubble" style={{ left: `${x}%`, top: `${y}%` }} aria-live="polite">
      {isFace ? (
        <div className="face">
          <img src={charImg(member!.avatar, Number(r.value))} alt={`реакция ${member!.name}`} />
        </div>
      ) : (
        <div className="emo">{r.value}</div>
      )}
      {r.text && <div className="txt">{r.text}</div>}
      <div className="tag">реакция</div>
    </div>
  );
}
