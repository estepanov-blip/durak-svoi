import dotenv from 'dotenv';
dotenv.config({ path: ['.env', '../../.env'] });
import { createApp } from './app.js';
import { loadConfig } from './config.js';
import { log } from './log.js';
import { MemoryStore, PgStore, Store } from './store.js';

const cfg = loadConfig();
let store: Store;
if (cfg.databaseUrl) store = new PgStore(cfg.databaseUrl);
else {
  if (cfg.isProd) throw new Error('DATABASE_URL is required in production');
  log('warn', 'DATABASE_URL not set — using in-memory store (dev only, no persistence)');
  store = new MemoryStore();
}

const app = await createApp(cfg, store);
app.server.listen(cfg.port, () => log('info', 'server listening', { port: cfg.port, env: cfg.env, devAuth: cfg.devAuth }));

const stop = async (sig: string) => {
  log('info', 'shutting down', { sig });
  await app.close().catch(() => {});
  process.exit(0);
};
process.on('SIGINT', () => void stop('SIGINT'));
process.on('SIGTERM', () => void stop('SIGTERM'));
