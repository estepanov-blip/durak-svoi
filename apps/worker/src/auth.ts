/** Telegram initData validation and session tokens on Web Crypto (works in Workers and Node ≥ 20). */
import type { SessionUser } from './types.js';

export class AuthError extends Error {
  constructor(public code: string) {
    super(code);
  }
}

const enc = new TextEncoder();

async function hmac(key: ArrayBuffer | Uint8Array | string, data: string): Promise<Uint8Array> {
  const raw = typeof key === 'string' ? enc.encode(key) : key;
  const k = await crypto.subtle.importKey('raw', raw, { name: 'HMAC', hash: 'SHA-256' }, false, ['sign']);
  return new Uint8Array(await crypto.subtle.sign('HMAC', k, enc.encode(data)));
}

const toHex = (b: Uint8Array) => [...b].map((x) => x.toString(16).padStart(2, '0')).join('');
function fromHex(h: string): Uint8Array {
  const out = new Uint8Array(h.length / 2);
  for (let i = 0; i < out.length; i++) out[i] = parseInt(h.slice(i * 2, i * 2 + 2), 16);
  return out;
}
function b64url(b: Uint8Array | string): string {
  const bytes = typeof b === 'string' ? enc.encode(b) : b;
  let s = '';
  for (const x of bytes) s += String.fromCharCode(x);
  return btoa(s).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '');
}
function fromB64url(s: string): Uint8Array {
  const pad = s.replace(/-/g, '+').replace(/_/g, '/') + '==='.slice((s.length + 3) % 4);
  const bin = atob(pad);
  const out = new Uint8Array(bin.length);
  for (let i = 0; i < bin.length; i++) out[i] = bin.charCodeAt(i);
  return out;
}
function equalBytes(a: Uint8Array, b: Uint8Array) {
  if (a.length !== b.length) return false;
  let x = 0;
  for (let i = 0; i < a.length; i++) x |= a[i] ^ b[i];
  return x === 0;
}

function dataCheckString(params: URLSearchParams) {
  return [...params.entries()]
    .sort(([a], [b]) => (a < b ? -1 : a > b ? 1 : 0))
    .map(([k, v]) => `${k}=${v}`)
    .join('\n');
}

export interface TgUser {
  id: number;
  first_name?: string;
  last_name?: string;
  username?: string;
  photo_url?: string;
}

/**
 * https://core.telegram.org/bots/webapps#validating-data-received-via-the-mini-app
 * secret_key = HMAC_SHA256(key="WebAppData", msg=bot_token); hash = hex(HMAC_SHA256(secret_key, data_check_string))
 */
export async function verifyTelegramInitData(initData: unknown, botToken: string, maxAgeSec: number, nowSec = Math.floor(Date.now() / 1000)) {
  if (typeof initData !== 'string' || !initData || initData.length > 4096) throw new AuthError('INITDATA_INVALID');
  const params = new URLSearchParams(initData);
  const hash = params.get('hash');
  if (!hash || !/^[0-9a-f]{64}$/.test(hash)) throw new AuthError('INITDATA_INVALID');
  params.delete('hash');
  const secret = await hmac('WebAppData', botToken);
  const expected = await hmac(secret, dataCheckString(params));
  if (!equalBytes(fromHex(hash), expected)) throw new AuthError('INITDATA_BAD_HASH');
  const authDate = Number(params.get('auth_date'));
  if (!Number.isFinite(authDate) || authDate <= 0) throw new AuthError('INITDATA_INVALID');
  if (nowSec - authDate > maxAgeSec) throw new AuthError('INITDATA_EXPIRED');
  if (authDate - nowSec > 300) throw new AuthError('INITDATA_INVALID');
  let user: TgUser;
  try {
    user = JSON.parse(params.get('user') ?? '');
  } catch {
    throw new AuthError('INITDATA_NO_USER');
  }
  if (!user || typeof user.id !== 'number') throw new AuthError('INITDATA_NO_USER');
  return { user, startParam: params.get('start_param'), authDate };
}

/** Test helper: builds signed initData. */
export async function signInitDataForTest(fields: Record<string, string>, botToken: string) {
  const params = new URLSearchParams(fields);
  const secret = await hmac('WebAppData', botToken);
  params.set('hash', toHex(await hmac(secret, dataCheckString(params))));
  return params.toString();
}

export async function signSession(u: SessionUser, secret: string, ttlSec: number, nowSec = Math.floor(Date.now() / 1000)) {
  const payload = b64url(JSON.stringify({ ...u, exp: nowSec + ttlSec }));
  return `${payload}.${b64url(await hmac(secret, payload))}`;
}

export async function verifySession(token: unknown, secret: string, nowSec = Math.floor(Date.now() / 1000)): Promise<SessionUser> {
  if (typeof token !== 'string' || token.length > 2048) throw new AuthError('UNAUTHORIZED');
  const [payload, sig] = token.split('.');
  if (!payload || !sig) throw new AuthError('UNAUTHORIZED');
  let given: Uint8Array;
  try {
    given = fromB64url(sig);
  } catch {
    throw new AuthError('UNAUTHORIZED');
  }
  if (!equalBytes(given, await hmac(secret, payload))) throw new AuthError('UNAUTHORIZED');
  let data: any;
  try {
    data = JSON.parse(new TextDecoder().decode(fromB64url(payload)));
  } catch {
    throw new AuthError('UNAUTHORIZED');
  }
  if (typeof data.exp !== 'number' || data.exp < nowSec) throw new AuthError('SESSION_EXPIRED');
  return { uid: String(data.uid), name: String(data.name), photo: data.photo ?? null };
}

export function displayNameFromTelegram(u: TgUser): string {
  return ([u.first_name, u.last_name].filter(Boolean).join(' ').trim() || u.username || `Игрок ${u.id}`).slice(0, 32);
}

export function cleanName(raw: unknown): string {
  return (
    String(raw ?? '')
      .replace(/[\u0000-\u001f\u007f<>]/g, '')
      .trim()
      .slice(0, 24) || 'Игрок'
  );
}

export async function sha256Hex(s: string) {
  return toHex(new Uint8Array(await crypto.subtle.digest('SHA-256', enc.encode(s))));
}
