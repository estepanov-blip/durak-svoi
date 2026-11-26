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
    command: `node apps/server/dist/migrate.js && node apps/server/dist/index.js`,
    url: `http://localhost:${PORT}/api/health`,
    reuseExistingServer: false,
    timeout: 30_000,
    env: {
      NODE_ENV: 'test',
      PORT: String(PORT),
      DEV_AUTH: '1',
      DATABASE_URL: process.env.E2E_DATABASE_URL ?? 'postgres://durak:durak@localhost:5432/durak_e2e',
      BOT_DELAY_MIN_MS: '60',
      BOT_DELAY_MAX_MS: '120',
      LOG_SILENT: '1',
    },
  },
});
