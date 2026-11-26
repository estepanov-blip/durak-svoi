export interface Env {
  ROOMS: DurableObjectNamespace;
  ASSETS: Fetcher;
  /** "production" | "development" */
  ENVIRONMENT?: string;
  SESSION_SECRET?: string;
  TELEGRAM_BOT_TOKEN?: string;
  BOT_USERNAME?: string;
  MINIAPP_SHORT_NAME?: string;
  DEV_AUTH?: string;
  SESSION_TTL_SEC?: string;
  INITDATA_MAX_AGE_SEC?: string;
  BOT_DELAY_MIN_MS?: string;
  BOT_DELAY_MAX_MS?: string;
  ABSENT_AUTO_MS?: string;
  ROOM_CLOSE_MS?: string;
}

export function isProd(env: Env) {
  return env.ENVIRONMENT !== 'development';
}
/** Dev login is available only when explicitly enabled AND the environment is development. */
export function devAuthEnabled(env: Env) {
  return !isProd(env) && (env.DEV_AUTH === '1' || env.DEV_AUTH === 'true');
}
export function sessionSecret(env: Env): string | null {
  if (env.SESSION_SECRET && env.SESSION_SECRET.length >= 32) return env.SESSION_SECRET;
  return isProd(env) ? null : 'dev-only-insecure-secret-change-me-please-0000';
}
