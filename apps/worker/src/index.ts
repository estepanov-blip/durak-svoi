/** Worker entry: REST auth/rooms + WebSocket routing to the room Durable Object. Static client via Workers Assets. */
import { AvatarChoice, BotProfile, RoomMode, Rules } from '@durak/shared';
import { AuthError, cleanName, displayNameFromTelegram, sha256Hex, signSession, verifySession, verifyTelegramInitData } from './auth.js';
import { Env, devAuthEnabled, sessionSecret } from './env.js';
import type { SessionUser } from './types.js';

export { Room } from './room.js';

const json = (b: unknown, status = 200) =>
  new Response(JSON.stringify(b), { status, headers: { 'content-type': 'application/json; charset=utf-8', 'x-content-type-options': 'nosniff', 'cache-control': 'no-store' } });

const ROOM_ID = /^[0-9a-f]{32}$/;
const log = (level: string, msg: string, f: Record<string, unknown> = {}) => console.log(JSON.stringify({ level, msg, ...f }));

async function readJson(req: Request): Promise<any> {
  const len = Number(req.headers.get('content-length') ?? 0);
  if (len > 16 * 1024) throw new AuthError('TOO_LARGE');
  try {
    return await req.json();
  } catch {
    return {};
  }
}

async function auth(req: Request, env: Env, token?: string | null): Promise<SessionUser> {
  const secret = sessionSecret(env);
  if (!secret) throw new AuthError('SERVER_MISCONFIGURED');
  const t = token ?? req.headers.get('authorization')?.replace(/^Bearer\s+/i, '');
  return verifySession(t, secret);
}

function stub(env: Env, roomId: string) {
  return env.ROOMS.get(env.ROOMS.idFromName(roomId));
}

export default {
  async fetch(req: Request, env: Env): Promise<Response> {
    const url = new URL(req.url);
    const path = url.pathname;
    if (!path.startsWith('/api/') && path !== '/ws') return env.ASSETS.fetch(req);

    try {
      if (path === '/api/health') {
        // presence flags only — never values
        const checks = {
          TELEGRAM_BOT_TOKEN: !!env.TELEGRAM_BOT_TOKEN && /^\d+:[\w-]{20,}$/.test(env.TELEGRAM_BOT_TOKEN.trim()),
          SESSION_SECRET: !!sessionSecret(env),
          BOT_USERNAME: !!env.BOT_USERNAME,
          MINIAPP_SHORT_NAME: !!env.MINIAPP_SHORT_NAME,
        };
        return json({ ok: true, storage: 'durable-objects', configured: checks.TELEGRAM_BOT_TOKEN && checks.SESSION_SECRET, checks });
      }

      if (path === '/api/config')
        return json({ devAuth: devAuthEnabled(env), botUsername: env.BOT_USERNAME || null, miniAppShortName: env.MINIAPP_SHORT_NAME || null });

      if (path === '/api/auth/telegram' && req.method === 'POST') {
        const secret = sessionSecret(env);
        if (!env.TELEGRAM_BOT_TOKEN) return json({ ok: false, error: 'TELEGRAM_NOT_CONFIGURED' }, 503);
        if (!secret) return json({ ok: false, error: 'SESSION_SECRET_NOT_CONFIGURED' }, 503);
        const body = await readJson(req);
        try {
          const { user, startParam } = await verifyTelegramInitData(body.initData, env.TELEGRAM_BOT_TOKEN.trim(), Number(env.INITDATA_MAX_AGE_SEC ?? 86400));
          const u: SessionUser = {
            uid: `tg:${user.id}`,
            name: displayNameFromTelegram(user),
            photo: typeof user.photo_url === 'string' && user.photo_url.startsWith('https://') ? user.photo_url : null,
          };
          const token = await signSession(u, secret, Number(env.SESSION_TTL_SEC ?? 43200));
          return json({ ok: true, token, user: { id: u.uid, name: u.name, photo: u.photo }, startParam });
        } catch (e) {
          const code = e instanceof AuthError ? e.code : 'INTERNAL';
          log('warn', 'telegram auth rejected', { code });
          return json({ ok: false, error: code }, 401);
        }
      }

      if (path === '/api/auth/dev' && req.method === 'POST') {
        if (!devAuthEnabled(env)) return json({ ok: false, error: 'NOT_FOUND' }, 404);
        const body = await readJson(req);
        const raw = String(body.deviceId ?? '');
        const u: SessionUser = { uid: `dev:${/^[a-zA-Z0-9_-]{8,64}$/.test(raw) ? raw : crypto.randomUUID()}`, name: cleanName(body.name), photo: null };
        const token = await signSession(u, sessionSecret(env)!, Number(env.SESSION_TTL_SEC ?? 43200));
        return json({ ok: true, token, user: { id: u.uid, name: u.name, photo: null } });
      }

      if (path === '/api/rooms' && req.method === 'POST') {
        const user = await auth(req, env);
        const body = (await readJson(req)) as { actionId?: string; mode: RoomMode; rules: Rules; bots?: BotProfile[]; avatar?: AvatarChoice };
        if (typeof body.actionId !== 'string' || !body.actionId || body.actionId.length > 80) return json({ ok: false, error: 'BAD_REQUEST' }, 400);
        // deterministic id → retried create with the same actionId lands in the same room
        const roomId = (await sha256Hex(`${user.uid}|${body.actionId}`)).slice(0, 32);
        const r = await stub(env, roomId).fetch('https://room/create', {
          method: 'POST',
          body: JSON.stringify({ roomId, actionId: body.actionId, user, mode: body.mode, rules: body.rules, bots: body.bots, avatar: body.avatar }),
        });
        return json(await r.json());
      }

      if (path === '/api/join' && req.method === 'POST') {
        const user = await auth(req, env);
        const body = await readJson(req);
        const token = String(body.inviteToken ?? '');
        const m = token.match(/^([0-9a-f]{32})-([0-9a-f]{24})$/);
        if (!m) return json({ ok: false, error: 'INVITE_INVALID' });
        const r = await stub(env, m[1]).fetch('https://room/join', { method: 'POST', body: JSON.stringify({ user, secret: m[2], avatar: body.avatar }) });
        return json(await r.json());
      }

      if (path === '/ws') {
        if (req.headers.get('Upgrade') !== 'websocket') return json({ ok: false, error: 'EXPECTED_WEBSOCKET' }, 426);
        const roomId = url.searchParams.get('room') ?? '';
        if (!ROOM_ID.test(roomId)) return json({ ok: false, error: 'ROOM_NOT_FOUND' }, 404);
        let user: SessionUser;
        try {
          user = await auth(req, env, url.searchParams.get('token'));
        } catch (e) {
          // accept-and-close so the browser can read the reason
          const pair = new WebSocketPair();
          pair[1].accept();
          pair[1].close(4401, e instanceof AuthError ? e.code : 'UNAUTHORIZED');
          return new Response(null, { status: 101, webSocket: pair[0] });
        }
        const headers = new Headers(req.headers);
        headers.set('x-user', JSON.stringify(user));
        return stub(env, roomId).fetch(new Request('https://room/ws', { headers }));
      }

      return json({ ok: false, error: 'NOT_FOUND' }, 404);
    } catch (e) {
      if (e instanceof AuthError) return json({ ok: false, error: e.code }, e.code === 'SERVER_MISCONFIGURED' ? 500 : 401);
      log('error', 'request failed', { path, err: String(e) });
      return json({ ok: false, error: 'INTERNAL' }, 500);
    }
  },
} satisfies ExportedHandler<Env>;
