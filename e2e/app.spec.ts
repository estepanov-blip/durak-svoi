import { Browser, Page, expect, test } from '@playwright/test';

async function login(page: Page, name: string, url = '/') {
  await page.goto(url);
  await page.getByTestId('dev-name').fill(name);
  await page.getByTestId('dev-login').click();
}

async function newPlayer(browser: Browser, name: string, url = '/', width = 390, height = 844) {
  const ctx = await browser.newContext({ viewport: { width, height }, deviceScaleFactor: 2, isMobile: true, hasTouch: true });
  const page = await ctx.newPage();
  page.on('pageerror', (e) => console.log(`[${name}] pageerror`, e.message));
  await login(page, name, url);
  return page;
}

/** One UI step using only what a player sees: highlighted cards, targets, enabled buttons. */
async function uiStep(page: Page): Promise<boolean> {
  return page.evaluate(() => {
    const q = (s: string) => document.querySelector<HTMLButtonElement>(s);
    const target = q('.pair.target');
    if (target) return target.click(), true;
    const legal = q('.hand .hc.legal');
    const pass = q('[data-testid="act-pass"]:not([aria-disabled="true"])');
    const take = q('[data-testid="act-take"]:not([aria-disabled="true"])');
    // throwers: pass half the time to keep games short
    if (pass && legal && Math.random() < 0.5) return pass.click(), true;
    if (legal) return legal.click(), true;
    if (pass) return pass.click(), true;
    if (take) return take.click(), true;
    return false;
  });
}

async function playUntilResults(pages: Page[], maxMs = 150_000) {
  const end = Date.now() + maxMs;
  while (Date.now() < end) {
    let done = true;
    for (const p of pages) if (!(await p.getByTestId('results').isVisible())) done = false;
    if (done) return;
    for (const p of pages) await uiStep(p).catch(() => false);
    await pages[0].waitForTimeout(120);
  }
  throw new Error('game did not reach results via UI');
}

test('all 52 cards and the back render', async ({ page }) => {
  await page.goto('/?gallery');
  const imgs = page.locator('[data-testid="gallery"] img.card');
  await expect(imgs).toHaveCount(53);
  await page.waitForFunction(() => [...document.querySelectorAll<HTMLImageElement>('img.card')].every((i) => i.complete && i.naturalWidth > 0));
  await page.screenshot({ path: 'test-results/shots/gallery.png', fullPage: true });
});

test('practice: full game through the UI, replay and exit to menu', async ({ browser }) => {
  const page = await newPlayer(browser, 'Соло');
  await page.getByTestId('menu-practice').click();
  await page.getByTestId('practice-start').click();
  await expect(page.getByTestId('status')).toBeVisible();
  await page.screenshot({ path: 'test-results/shots/practice-table.png' });
  await playUntilResults([page]);
  await page.screenshot({ path: 'test-results/shots/practice-results.png' });
  await page.getByTestId('rematch').click();
  await expect(page.getByTestId('status')).toBeVisible();
  await page.getByRole('button', { name: 'Назад' }).click();
  await page.getByTestId('confirm-leave').click();
  await expect(page.getByTestId('menu-practice')).toBeVisible();
});

for (const width of [320, 390, 430]) {
  test(`layout ${width}px with 6 players, no horizontal overflow`, async ({ browser }) => {
    const page = await newPlayer(browser, 'Широта', '/', width, width === 320 ? 640 : 860);
    await page.screenshot({ path: `test-results/shots/menu-${width}.png` });
    await page.getByTestId('menu-practice').click();
    // fill all five bot slots
    for (let i = 3; i < 5; i++) await page.getByRole('button', { name: 'Добавить бота' }).first().click();
    await page.getByRole('button', { name: '52 карты' }).click(); // keep a deck so the trump card is on the table
    await page.getByTestId('practice-start').click();
    await expect(page.getByTestId('status')).toBeVisible();
    await expect(page.locator('.seat')).toHaveCount(5);
    const overflow = await page.evaluate(() => document.documentElement.scrollWidth - window.innerWidth);
    expect(overflow).toBeLessThanOrEqual(0);
    const vh = await page.evaluate(() => window.innerHeight);
    for (const id of ['act-pass', 'act-take']) {
      const b = await page.getByTestId(id).boundingBox();
      expect(b!.x).toBeGreaterThanOrEqual(0);
      expect(b!.x + b!.width).toBeLessThanOrEqual(width);
      expect(b!.y + b!.height).toBeLessThanOrEqual(vh); // fully on screen (Android bottom cut regression)
      expect(b!.height).toBeGreaterThanOrEqual(44);
    }
    // the trump is readable: deck card ≥ 54 px wide
    const trumpLoc = page.locator('.deck-stack .trump');
    const trump = (await trumpLoc.count()) ? await trumpLoc.boundingBox() : null; // 36 cards × 6 players → deck empty
    if (trump) expect(Math.min(trump.width, trump.height)).toBeGreaterThanOrEqual(54);
    await page.waitForTimeout(800);
    await page.screenshot({ path: `test-results/shots/table-6p-${width}.png` });
  });
}

test('friends: two browsers via invite link, chat during turn, reconnect, game, rematch', async ({ browser }) => {
  const host = await newPlayer(browser, 'Игорь');
  await host.getByTestId('menu-friends').click();
  await host.screenshot({ path: 'test-results/shots/create-table.png', fullPage: true });
  await host.getByTestId('create-table').click();
  const link = await host.getByTestId('invite').getAttribute('data-link');
  expect(link).toContain('?join=');
  const guest = await newPlayer(browser, 'Лена', new URL(link!).pathname + new URL(link!).search);
  await expect(guest.getByTestId('ready')).toBeVisible();
  await guest.getByTestId('ready').click();
  await expect(host.getByTestId('start-game')).toBeEnabled();
  await host.screenshot({ path: 'test-results/shots/lobby.png' });
  await host.getByTestId('start-game').click();
  await expect(guest.getByTestId('status')).toBeVisible();
  await expect(host.getByTestId('status')).toBeVisible();

  // chat during the game; the turn timer keeps running
  const timerBefore = await host.locator('[data-testid="status"] .t').textContent();
  await guest.getByTestId('chat-open').click();
  await guest.getByTestId('chat-input').fill('<b>Держите ответ</b> 😎');
  await guest.getByTestId('chat-input').press('Enter');
  await expect(guest.locator('.msg.mine .tx')).toHaveText('<b>Держите ответ</b> 😎'); // escaped, shown as text
  await expect(host.locator('[data-testid="chat-open"] .badge')).toHaveText('1');
  await guest.screenshot({ path: 'test-results/shots/chat.png' });
  // keyboard: shrink viewport, input and turn indicator stay visible
  await guest.setViewportSize({ width: 390, height: 420 });
  await guest.getByTestId('chat-input').focus();
  const ib = await guest.getByTestId('chat-input').boundingBox();
  expect(ib!.y + ib!.height).toBeLessThanOrEqual(420);
  await expect(guest.locator('.chat-turn')).toBeVisible();
  await guest.setViewportSize({ width: 390, height: 844 });
  await guest.getByRole('button', { name: 'Закрыть чат' }).click();
  await host.waitForTimeout(1200);
  const timerAfter = await host.locator('[data-testid="status"] .t').textContent().catch(() => null);
  if (timerBefore && timerAfter) expect(Number(timerAfter)).toBeLessThanOrEqual(Number(timerBefore));

  // reconnect: reload keeps seat and hand size
  const before = await guest.locator('.hand .hc').count();
  await guest.reload();
  await expect(guest.getByTestId('status')).toBeVisible();
  expect(await guest.locator('.hand .hc').count()).toBe(before);

  await playUntilResults([host, guest]);
  await host.screenshot({ path: 'test-results/shots/friends-results.png' });
  await guest.getByTestId('rematch').click();
  await expect(host.getByTestId('start-game')).toBeVisible();
  await expect(guest.getByTestId('ready')).toHaveText('Готов');
});

test('friends: six clients at 320px', async ({ browser }) => {
  const host = await newPlayer(browser, 'Хост', '/', 320, 640);
  await host.getByTestId('menu-friends').click();
  await host.getByRole('button', { name: '6', exact: true }).click();
  await host.getByTestId('create-table').click();
  const link = await host.getByTestId('invite').getAttribute('data-link');
  const u = new URL(link!);
  const guests: Page[] = [];
  for (const n of ['Лена', 'Макс', 'Оля', 'Петя', 'Даша']) {
    const g = await newPlayer(browser, n, u.pathname + u.search, 320, 640);
    await g.getByTestId('ready').click();
    guests.push(g);
  }
  await expect(host.getByTestId('start-game')).toBeEnabled();
  await host.screenshot({ path: 'test-results/shots/lobby-6p-320.png' });
  await host.getByTestId('start-game').click();
  for (const g of guests) await expect(g.getByTestId('status')).toBeVisible();
  await expect(host.locator('.seat')).toHaveCount(5);
  await host.screenshot({ path: 'test-results/shots/friends-6p-320.png' });
  // late joiner is rejected
  const late = await newPlayer(browser, 'Поздний', u.pathname + u.search, 320, 640);
  await expect(late.locator('.toast.error')).toBeVisible();
});

test('unavailable action explains why on tap', async ({ browser }) => {
  const page = await newPlayer(browser, 'Подсказка');
  await page.getByTestId('menu-practice').click();
  await page.getByTestId('practice-start').click();
  await expect(page.getByTestId('status')).toBeVisible();
  // wait until it's not our defence, then tap «Взять»
  for (let i = 0; i < 40; i++) {
    if ((await page.getByTestId('act-take').getAttribute('aria-disabled')) === 'true') break;
    await page.waitForTimeout(150);
  }
  if ((await page.getByTestId('act-take').getAttribute('aria-disabled')) === 'true') {
    await page.getByTestId('act-take').tap({ force: true }); // aria-disabled on purpose: the tap must explain the rule
    await expect(page.locator('.toast').last()).toBeVisible();
  }
});

test('short Android-like viewport keeps action bar and chat input on screen', async ({ browser }) => {
  const host = await newPlayer(browser, 'Андроид', '/', 412, 640);
  await host.getByTestId('menu-friends').click();
  await host.getByTestId('create-table').click();
  const link = await host.getByTestId('invite').getAttribute('data-link');
  const u = new URL(link!);
  const g = await newPlayer(browser, 'Гость', u.pathname + u.search, 412, 640);
  await g.getByTestId('ready').click();
  await host.getByTestId('start-game').click();
  await expect(host.getByTestId('status')).toBeVisible();
  const take = (await host.getByTestId('act-take').boundingBox())!;
  expect(take.y + take.height).toBeLessThanOrEqual(640);
  await host.getByTestId('chat-open').click();
  await host.waitForTimeout(500); // let the slide-up animation finish
  const inp = (await host.getByTestId('chat-input').boundingBox())!;
  expect(inp.y + inp.height).toBeLessThanOrEqual(640);
  await host.screenshot({ path: 'test-results/shots/android-640-chat.png' });
});

test('reduced motion disables animations', async ({ browser }) => {
  const ctx = await browser.newContext({ reducedMotion: 'reduce', viewport: { width: 390, height: 844 } });
  const page = await ctx.newPage();
  await login(page, 'Тихий');
  await page.getByTestId('menu-practice').click();
  await page.getByTestId('practice-start').click();
  await expect(page.getByTestId('status')).toBeVisible();
  const d = await page.evaluate(() => getComputedStyle(document.querySelector('.hand .hc')!).transitionDuration);
  expect(parseFloat(d)).toBeLessThan(0.01);
});
