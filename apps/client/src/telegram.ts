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
  const setH = () => {
    const h = tg?.viewportHeight || window.visualViewport?.height || window.innerHeight;
    root.style.setProperty('--app-height', `${Math.round(h)}px`);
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
