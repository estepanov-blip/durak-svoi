import path from 'node:path';
import { fileURLToPath } from 'node:url';

export interface Config {
  env: string;
  isProd: boolean;
  port: number;
  databaseUrl: string | null;
  sessionSecret: string;
  sessionTtlSec: number;
  telegramBotToken: string | null;
  botUsername: string | null;
  miniAppShortName: string | null;
  initDataMaxAgeSec: number;
  devAuth: boolean;
  clientDist: string;
  corsOrigin: string | null;
  botDelayMs: [number, number];
  absentAutoMs: number;
  roomCloseMs: number;
}

const here = path.dirname(fileURLToPath(import.meta.url));

export function loadConfig(env: NodeJS.ProcessEnv = process.env): Config {
  const nodeEnv = env.NODE_ENV ?? 'development';
  const isProd = nodeEnv === 'production';
  const devAuthRequested = env.DEV_AUTH === '1' || env.DEV_AUTH === 'true';
  if (isProd && devAuthRequested) {
    // Hard rule: dev auth is never available in production.
    console.warn(JSON.stringify({ level: 'warn', msg: 'DEV_AUTH ignored in production' }));
  }
  const sessionSecret = env.SESSION_SECRET ?? '';
  if (isProd && sessionSecret.length < 32) throw new Error('SESSION_SECRET (>=32 chars) is required in production');
  if (isProd && !env.TELEGRAM_BOT_TOKEN) throw new Error('TELEGRAM_BOT_TOKEN is required in production');
  return {
    env: nodeEnv,
    isProd,
    port: Number(env.PORT ?? 8080),
    databaseUrl: env.DATABASE_URL || null,
    sessionSecret: sessionSecret || 'dev-only-insecure-secret-change-me-please-0000',
    sessionTtlSec: Number(env.SESSION_TTL_SEC ?? 12 * 3600),
    telegramBotToken: env.TELEGRAM_BOT_TOKEN || null,
    botUsername: env.BOT_USERNAME || null,
    miniAppShortName: env.MINIAPP_SHORT_NAME || null,
    initDataMaxAgeSec: Number(env.INITDATA_MAX_AGE_SEC ?? 24 * 3600),
    devAuth: !isProd && devAuthRequested,
    clientDist: env.CLIENT_DIST ?? path.resolve(here, '../../client/dist'),
    corsOrigin: env.CORS_ORIGIN || null,
    botDelayMs: [Number(env.BOT_DELAY_MIN_MS ?? 400), Number(env.BOT_DELAY_MAX_MS ?? 1000)],
    absentAutoMs: Number(env.ABSENT_AUTO_MS ?? 120_000),
    roomCloseMs: Number(env.ROOM_CLOSE_MS ?? 600_000),
  };
}
