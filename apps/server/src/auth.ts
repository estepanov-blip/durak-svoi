import crypto from 'node:crypto';

export interface SessionUser {
  uid: string;
  name: string;
  photo: string | null;
}

export class AuthError extends Error {
  constructor(public code: string) {
    super(code);
  }
}

/**
 * Validates Telegram Mini App initData per
 * https://core.telegram.org/bots/webapps#validating-data-received-via-the-mini-app
 * secret_key = HMAC_SHA256(key="WebAppData", msg=bot_token); hash = hex(HMAC_SHA256(key=secret_key, msg=data_check_string))
 */
export function verifyTelegramInitData(
  initData: string,
  botToken: string,
  maxAgeSec: number,
  nowSec = Math.floor(Date.now() / 1000),
): { user: { id: number; first_name?: string; last_name?: string; username?: string; photo_url?: string }; startParam: string | null; authDate: number } {
  if (typeof initData !== 'string' || initData.length === 0 || initData.length > 4096) throw new AuthError('INITDATA_INVALID');
  const params = new URLSearchParams(initData);
  const hash = params.get('hash');
  if (!hash || !/^[0-9a-f]{64}$/.test(hash)) throw new AuthError('INITDATA_INVALID');
  params.delete('hash');
  const dataCheckString = [...params.entries()]
    .sort(([a], [b]) => (a < b ? -1 : a > b ? 1 : 0))
    .map(([k, v]) => `${k}=${v}`)
    .join('\n');
  const secret = crypto.createHmac('sha256', 'WebAppData').update(botToken).digest();
  const expected = crypto.createHmac('sha256', secret).update(dataCheckString).digest();
  const given = Buffer.from(hash, 'hex');
  if (given.length !== expected.length || !crypto.timingSafeEqual(given, expected)) throw new AuthError('INITDATA_BAD_HASH');
  const authDate = Number(params.get('auth_date'));
  if (!Number.isFinite(authDate) || authDate <= 0) throw new AuthError('INITDATA_INVALID');
  if (nowSec - authDate > maxAgeSec) throw new AuthError('INITDATA_EXPIRED');
  if (authDate - nowSec > 300) throw new AuthError('INITDATA_INVALID');
  const userRaw = params.get('user');
  if (!userRaw) throw new AuthError('INITDATA_NO_USER');
  let user;
  try {
    user = JSON.parse(userRaw);
  } catch {
    throw new AuthError('INITDATA_INVALID');
  }
  if (!user || typeof user.id !== 'number') throw new AuthError('INITDATA_NO_USER');
  return { user, startParam: params.get('start_param'), authDate };
}

/** Test helper: builds signed initData. */
export function signInitDataForTest(fields: Record<string, string>, botToken: string): string {
  const params = new URLSearchParams(fields);
  const dcs = [...params.entries()]
    .sort(([a], [b]) => (a < b ? -1 : 1))
    .map(([k, v]) => `${k}=${v}`)
    .join('\n');
  const secret = crypto.createHmac('sha256', 'WebAppData').update(botToken).digest();
  params.set('hash', crypto.createHmac('sha256', secret).update(dcs).digest('hex'));
  return params.toString();
}

const b64 = (b: Buffer | string) => Buffer.from(b).toString('base64url');

export function signSession(u: SessionUser, secret: string, ttlSec: number, nowSec = Math.floor(Date.now() / 1000)): string {
  const payload = b64(JSON.stringify({ ...u, exp: nowSec + ttlSec }));
  const sig = b64(crypto.createHmac('sha256', secret).update(payload).digest());
  return `${payload}.${sig}`;
}

export function verifySession(token: unknown, secret: string, nowSec = Math.floor(Date.now() / 1000)): SessionUser {
  if (typeof token !== 'string' || token.length > 2048) throw new AuthError('UNAUTHORIZED');
  const [payload, sig] = token.split('.');
  if (!payload || !sig) throw new AuthError('UNAUTHORIZED');
  const expected = crypto.createHmac('sha256', secret).update(payload).digest();
  const given = Buffer.from(sig, 'base64url');
  if (given.length !== expected.length || !crypto.timingSafeEqual(given, expected)) throw new AuthError('UNAUTHORIZED');
  let data;
  try {
    data = JSON.parse(Buffer.from(payload, 'base64url').toString('utf8'));
  } catch {
    throw new AuthError('UNAUTHORIZED');
  }
  if (typeof data.exp !== 'number' || data.exp < nowSec) throw new AuthError('SESSION_EXPIRED');
  return { uid: String(data.uid), name: String(data.name), photo: data.photo ?? null };
}

export function displayNameFromTelegram(u: { first_name?: string; last_name?: string; username?: string; id: number }): string {
  const n = [u.first_name, u.last_name].filter(Boolean).join(' ').trim() || u.username || `Игрок ${u.id}`;
  return n.slice(0, 32);
}

export function cleanName(raw: unknown): string {
  const s = String(raw ?? '')
    .replace(/[\u0000-\u001f\u007f<>]/g, '')
    .trim()
    .slice(0, 24);
  return s || 'Игрок';
}
