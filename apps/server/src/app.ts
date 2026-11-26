import crypto from 'node:crypto';
import fs from 'node:fs';
import http from 'node:http';
import path from 'node:path';
import express from 'express';
import { Server } from 'socket.io';
import { AuthError, cleanName, displayNameFromTelegram, signSession, verifyTelegramInitData } from './auth.js';
import type { Config } from './config.js';
import { log } from './log.js';
import { RoomService } from './rooms.js';
import { attachSocketHandlers } from './socket.js';
import type { Store } from './store.js';

export interface App {
  server: http.Server;
  io: Server;
  svc: RoomService;
  close(): Promise<void>;
}

export async function createApp(cfg: Config, store: Store): Promise<App> {
  await store.init();
  const svc = new RoomService(store, { botDelayMs: cfg.botDelayMs, absentAutoMs: cfg.absentAutoMs, roomCloseMs: cfg.roomCloseMs });
  await svc.restore();
  svc.startSweeper();

  const app = express();
  app.disable('x-powered-by');
  app.use(express.json({ limit: '16kb' }));
  app.use((_req, res, next) => {
    res.setHeader('X-Content-Type-Options', 'nosniff');
    res.setHeader('Referrer-Policy', 'no-referrer');
    next();
  });
  if (cfg.corsOrigin)
    app.use((req, res, next) => {
      res.setHeader('Access-Control-Allow-Origin', cfg.corsOrigin!);
      res.setHeader('Access-Control-Allow-Headers', 'Content-Type');
      if (req.method === 'OPTIONS') return res.sendStatus(204);
      next();
    });

  const started = Date.now();
  app.get('/api/health', async (_req, res) => {
    const db = await store.ping();
    res.status(db ? 200 : 503).json({ ok: db, db, rooms: svc.rooms.size, uptimeSec: Math.round((Date.now() - started) / 1000) });
  });

  app.get('/api/config', (_req, res) => {
    res.json({ devAuth: cfg.devAuth, botUsername: cfg.botUsername, miniAppShortName: cfg.miniAppShortName });
  });

  app.post('/api/auth/telegram', async (req, res) => {
    if (!cfg.telegramBotToken) return res.status(503).json({ ok: false, error: 'TELEGRAM_NOT_CONFIGURED' });
    try {
      const { user, startParam } = verifyTelegramInitData(String(req.body?.initData ?? ''), cfg.telegramBotToken, cfg.initDataMaxAgeSec);
      const uid = `tg:${user.id}`;
      const name = displayNameFromTelegram(user);
      const photo = typeof user.photo_url === 'string' && user.photo_url.startsWith('https://') ? user.photo_url : null;
      await store.upsertUser({ id: uid, tgId: user.id, name, photoUrl: photo });
      const token = signSession({ uid, name, photo }, cfg.sessionSecret, cfg.sessionTtlSec);
      res.json({ ok: true, token, user: { id: uid, name, photo }, startParam });
    } catch (e) {
      const code = e instanceof AuthError ? e.code : 'INTERNAL';
      log('warn', 'telegram auth rejected', { code });
      res.status(401).json({ ok: false, error: code });
    }
  });

  if (cfg.devAuth) {
    app.post('/api/auth/dev', async (req, res) => {
      const name = cleanName(req.body?.name);
      // stable per-browser id may be supplied; otherwise random
      const raw = String(req.body?.deviceId ?? '');
      const uid = `dev:${/^[a-zA-Z0-9_-]{8,64}$/.test(raw) ? raw : crypto.randomUUID()}`;
      await store.upsertUser({ id: uid, tgId: null, name, photoUrl: null });
      const token = signSession({ uid, name, photo: null }, cfg.sessionSecret, cfg.sessionTtlSec);
      res.json({ ok: true, token, user: { id: uid, name, photo: null } });
    });
  }

  app.use('/api', (_req, res) => res.status(404).json({ ok: false, error: 'NOT_FOUND' }));

  if (fs.existsSync(path.join(cfg.clientDist, 'index.html'))) {
    app.use(express.static(cfg.clientDist, { index: false, maxAge: '1h' }));
    app.get('*', (_req, res) => res.sendFile(path.join(cfg.clientDist, 'index.html')));
  }

  const server = http.createServer(app);
  const io = new Server(server, {
    path: '/socket.io',
    cors: cfg.corsOrigin ? { origin: cfg.corsOrigin } : undefined,
    maxHttpBufferSize: 32 * 1024,
    pingInterval: 10_000,
    pingTimeout: 15_000,
  });
  attachSocketHandlers(io, svc, cfg);

  return {
    server,
    io,
    svc,
    async close() {
      await svc.shutdown();
      io.close();
      await new Promise<void>((r) => server.close(() => r()));
      await store.close();
    },
  };
}
