/* Thin wrapper over Telegram WebApp. Works as a no-op outside Telegram (local dev). */
type TgWebApp = {
  initData: string;
  initDataUnsafe: { start_param?: string; user?: { id: number } };
  platform: string;
  version: string;
  ready(): void;
  expand(): void;
  close(): void;
  isVersionAtLeast(v: string): boolean;
  setHeaderColor?(c: string): void;
  setBackgroundColor?(c: string): void;
  disableVerticalSwipes?(): void;
  enableClosingConfirmation?(): void;
  disableClosingConfirmation?(): void;
  openTelegramLink(url: string): void;
  onEvent(ev: string, cb: () => void): void;
  offEvent(ev: string, cb: () => void): void;
  viewportHeight: number;
  viewportStableHeight: number;
  BackButton: { show(): void; hide(): void; onClick(cb: () => void): void; offClick(cb: () => void): void };
  HapticFeedback?: { impactOccurred(s: string): void; notificationOccurred(s: string): void; selectionChanged(): void };
};

declare global {
  interface Window {
    Telegram?: { WebApp?: TgWebApp };
  }
}

export const tg: TgWebApp | null = (() => {
  const w = window.Telegram?.WebApp;
  return w && w.initData ? w : null;
})();

export const inTelegram = !!tg;

export function initTelegram() {
  const root = document.documentElement;
  // Use the SMALLEST reported height: on some Android builds Telegram's viewportHeight is larger than the
  // area really visible above the navigation bar, which pushed the action bar and chat input off-screen.
  const setH = () => {
    const cands = [window.innerHeight, window.visualViewport?.height, tg?.viewportHeight, document.documentElement.clientHeight].filter(
      (x): x is number => typeof x === 'number' && x > 200,
    );
    const h = cands.length ? Math.min(...cands) : window.innerHeight;
    root.style.setProperty('--app-height', `${Math.floor(h)}px`);
  };
  setH();
  window.visualViewport?.addEventListener('resize', setH);
  window.addEventListener('resize', setH);
  if (!tg) return;
  tg.ready();
  tg.expand();
  try {
    tg.setHeaderColor?.('#151632');
    tg.setBackgroundColor?.('#151632');
    if (tg.isVersionAtLeast('7.7')) tg.disableVerticalSwipes?.();
  } catch {
    /* older clients */
  }
  tg.onEvent('viewportChanged', setH);
  tg.onEvent('safeAreaChanged', setH);
  tg.onEvent('contentSafeAreaChanged', setH);
  setTimeout(setH, 300);
  setTimeout(setH, 1000);
  document.body.classList.add('in-telegram');
}

export function startParam(): string | null {
  const fromTg = tg?.initDataUnsafe?.start_param;
  if (fromTg) return fromTg;
  const q = new URLSearchParams(location.search);
  return q.get('startapp') || q.get('join');
}

let backHandler: (() => void) | null = null;
export function setBackButton(cb: (() => void) | null) {
  if (!tg) return;
  if (backHandler) tg.BackButton.offClick(backHandler);
  backHandler = cb;
  if (cb) {
    tg.BackButton.onClick(cb);
    tg.BackButton.show();
  } else tg.BackButton.hide();
}

export function setClosingConfirmation(on: boolean) {
  if (!tg) return;
  try {
    if (on) tg.enableClosingConfirmation?.();
    else tg.disableClosingConfirmation?.();
  } catch {
    /* ignore */
  }
}

export const haptic = {
  tap() {
    tg?.HapticFeedback?.impactOccurred('light');
  },
  success() {
    tg?.HapticFeedback?.notificationOccurred('success');
  },
  error() {
    tg?.HapticFeedback?.notificationOccurred('error');
  },
};

export function shareLink(url: string, text: string): boolean {
  if (!tg) return false;
  tg.openTelegramLink(`https://t.me/share/url?url=${encodeURIComponent(url)}&text=${encodeURIComponent(text)}`);
  return true;
}

/** Screen metrics for remote debugging (tap the header title 5 times). */
export function viewportReport(): string {
  const cs = getComputedStyle(document.documentElement);
  const v = (n: string) => cs.getPropertyValue(n).trim() || '0';
  const w = window.Telegram?.WebApp as (TgWebApp & { isExpanded?: boolean }) | undefined;
  return [
    `platform=${w?.platform ?? 'web'} v${w?.version ?? '-'} expanded=${w?.isExpanded ?? '-'}`,
    `inner=${window.innerWidth}x${window.innerHeight} vv=${Math.round(window.visualViewport?.height ?? 0)} tgVH=${Math.round(w?.viewportHeight ?? 0)} stable=${Math.round(w?.viewportStableHeight ?? 0)}`,
    `app=${v('--app-height')} dpr=${window.devicePixelRatio} font=${cs.fontSize}`,
    `tgSafe b=${v('--tg-safe-area-inset-bottom')} t=${v('--tg-safe-area-inset-top')} content b=${v('--tg-content-safe-area-inset-bottom')} t=${v('--tg-content-safe-area-inset-top')}`,
  ].join(' | ');
}
