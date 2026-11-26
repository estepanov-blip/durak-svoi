/** Starts a real `wrangler dev` (workerd + Durable Objects + SQLite) for live tests. */
import { spawn, execSync, ChildProcess } from 'node:child_process';
import fs from 'node:fs';

export const LIVE_PORT = 8788;
export const PERSIST = '.wrangler/live-test-state';
let proc: ChildProcess | null = null;

async function alive() {
  try {
    return (await fetch(`http://127.0.0.1:${LIVE_PORT}/api/health`)).ok;
  } catch {
    return false;
  }
}

/** Make sure nothing (e.g. an orphaned workerd) still listens on the test port. */
async function freePort() {
  for (let i = 0; i < 20 && (await alive()); i++) {
    if (i === 4) {
      try {
        execSync(`fuser -k -n tcp ${LIVE_PORT}`, { stdio: 'ignore' });
      } catch {
        /* fuser missing or nothing to kill */
      }
    }
    await new Promise((r) => setTimeout(r, 500));
  }
  if (await alive()) throw new Error(`port ${LIVE_PORT} is still busy`);
}

export async function startWrangler(fresh: boolean) {
  await freePort();
  if (fresh) fs.rmSync(PERSIST, { recursive: true, force: true });
  proc = spawn(
    'npx',
    [
      'wrangler', 'dev', '--port', String(LIVE_PORT), '--persist-to', PERSIST,
      '--var', 'ENVIRONMENT:development', '--var', 'DEV_AUTH:1',
      '--var', 'SESSION_SECRET:live-test-secret-0123456789abcdef01234567',
      '--var', 'TELEGRAM_BOT_TOKEN:123456:LIVE_TEST',
      '--var', 'BOT_DELAY_MIN_MS:5', '--var', 'BOT_DELAY_MAX_MS:15',
    ],
    { stdio: ['ignore', 'pipe', 'pipe'], detached: true, env: { ...process.env, CI: '1' } },
  );
  let out = '';
  proc.stdout!.on('data', (d) => (out += d));
  proc.stderr!.on('data', (d) => (out += d));
  for (let i = 0; i < 120; i++) {
    try {
      const r = await fetch(`http://127.0.0.1:${LIVE_PORT}/api/health`);
      if (r.ok) return;
    } catch {
      /* not yet */
    }
    await new Promise((r) => setTimeout(r, 500));
  }
  throw new Error(`wrangler dev did not start:\n${out.slice(-2000)}`);
}

export async function stopWrangler() {
  if (!proc) return;
  const p = proc;
  proc = null;
  try {
    process.kill(-p.pid!, 'SIGTERM');
  } catch {
    /* gone */
  }
  await new Promise((r) => setTimeout(r, 500));
  try {
    execSync(`fuser -k -n tcp ${LIVE_PORT}`, { stdio: 'ignore' });
  } catch {
    /* nothing left */
  }
  await freePort();
}

