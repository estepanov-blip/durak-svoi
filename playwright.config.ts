import { defineConfig, devices } from '@playwright/test';
import fs from 'node:fs';

const PORT = Number(process.env.E2E_PORT ?? 8090);
const chrome = ['/usr/bin/google-chrome', '/opt/pw-browsers/chromium-1243/chrome-linux64/chrome'].find((p) => fs.existsSync(p));

export default defineConfig({
  testDir: './e2e',
  timeout: 180_000,
  expect: { timeout: 10_000 },
  fullyParallel: false,
  workers: 1,
  reporter: [['list'], ['json', { outputFile: 'test-results/e2e.json' }]],
  use: {
    baseURL: `http://localhost:${PORT}`,
    ...devices['Pixel 7'],
    launchOptions: chrome ? { executablePath: chrome, args: ['--no-sandbox'] } : {},
    screenshot: 'only-on-failure',
    trace: 'retain-on-failure',
  },
  outputDir: 'test-results/artifacts',
  webServer: {
    // real Cloudflare runtime locally: workerd + Durable Objects + SQLite + static assets
    command:
      `rm -rf .wrangler/e2e-state && npx wrangler dev --port ${PORT} --persist-to .wrangler/e2e-state ` +
      `--var ENVIRONMENT:development --var DEV_AUTH:1 --var SESSION_SECRET:e2e-secret-0123456789abcdef0123456789 ` +
      `--var BOT_DELAY_MIN_MS:60 --var BOT_DELAY_MAX_MS:120`,
    url: `http://localhost:${PORT}/api/health`,
    reuseExistingServer: false,
    timeout: 120_000,
    env: { CI: '1' },
  },
});
