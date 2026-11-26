import { describe, expect, it } from 'vitest';
import { signInitDataForTest, signSession, verifySession, verifyTelegramInitData } from '../src/auth.js';
import { devAuthEnabled, sessionSecret } from '../src/env.js';

const token = '123456:ABC';
const now = 1_800_000_000;
const good = () => signInitDataForTest({ auth_date: String(now - 10), query_id: 'q', user: JSON.stringify({ id: 42, first_name: 'Иван' }), start_param: 'tok' }, token);

describe('telegram initData (WebCrypto)', () => {
  it('accepts valid', async () => {
    const r = await verifyTelegramInitData(await good(), token, 3600, now);
    expect(r.user.id).toBe(42);
    expect(r.startParam).toBe('tok');
  });
  it('rejects tampered / wrong bot / expired', async () => {
    const g = await good();
    await expect(verifyTelegramInitData(g.replace('42', '43'), token, 3600, now)).rejects.toThrow();
    await expect(verifyTelegramInitData(g, '999:other', 3600, now)).rejects.toThrow('INITDATA_BAD_HASH');
    await expect(verifyTelegramInitData(g, token, 5, now)).rejects.toThrow('INITDATA_EXPIRED');
    await expect(verifyTelegramInitData('', token, 5, now)).rejects.toThrow('INITDATA_INVALID');
  });
  it('sessions are signed and expire', async () => {
    const s = 's'.repeat(32);
    const t = await signSession({ uid: 'u', name: 'Имя', photo: null }, s, 60, 1000);
    expect((await verifySession(t, s, 1010)).name).toBe('Имя');
    await expect(verifySession(t, s, 2000)).rejects.toThrow('SESSION_EXPIRED');
    await expect(verifySession(t, 'x'.repeat(32), 1010)).rejects.toThrow('UNAUTHORIZED');
    await expect(verifySession('garbage', s, 1010)).rejects.toThrow('UNAUTHORIZED');
  });
});

describe('env guards', () => {
  it('dev auth only in development', () => {
    expect(devAuthEnabled({ ENVIRONMENT: 'production', DEV_AUTH: '1' } as any)).toBe(false);
    expect(devAuthEnabled({ DEV_AUTH: '1' } as any)).toBe(false); // missing ENVIRONMENT = production
    expect(devAuthEnabled({ ENVIRONMENT: 'development', DEV_AUTH: '1' } as any)).toBe(true);
  });
  it('production requires a real SESSION_SECRET', () => {
    expect(sessionSecret({ ENVIRONMENT: 'production' } as any)).toBeNull();
    expect(sessionSecret({ ENVIRONMENT: 'production', SESSION_SECRET: 'short' } as any)).toBeNull();
    expect(sessionSecret({ ENVIRONMENT: 'production', SESSION_SECRET: 'x'.repeat(32) } as any)).toBe('x'.repeat(32));
  });
});
