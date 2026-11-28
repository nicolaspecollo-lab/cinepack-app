import { chromium } from 'playwright';

const BASE = 'http://localhost:3914';
const EMAIL = 'qa.foto-dit3@mailinator.com';
const PASSWORD = 'CinepackQA-2026!tester';

async function run() {
  const browser = await chromium.launch({ headless: true });
  const out = {};
  for (const width of [390, 820, 1440]) {
    const context = await browser.newContext({ viewport: { width, height: 900 } });
    const page = await context.newPage();
    const consoleErrors = [];
    page.on('pageerror', (e) => consoleErrors.push(e.message));
    page.on('console', (m) => { if (m.type() === 'error') consoleErrors.push(m.text()); });

    await page.goto(`${BASE}/login`, { waitUntil: 'networkidle' });
    await page.locator('input[type="email"]').click();
    await page.locator('input[type="email"]').fill(EMAIL);
    await page.locator('input[type="password"]').click();
    await page.locator('input[type="password"]').fill(PASSWORD);
    await page.locator('button[type="submit"]').click();
    await page.waitForTimeout(2500);

    const modoOscuro = page.locator('text=MODO OSCURO').first();
    if (await modoOscuro.count() > 0) { await modoOscuro.click({ timeout: 5000 }).catch(() => {}); await page.waitForTimeout(500); }

    if (page.url().includes('/proyectos') && !page.url().includes('/hoy')) {
      const heading = page.locator('h3').first();
      await heading.waitFor({ state: 'visible', timeout: 15000 }).catch(() => {});
      const card = page.locator('a, [role="button"], div[class*="card"]').filter({ has: heading }).first();
      const target = (await card.count()) > 0 ? card : heading;
      await target.click({ force: true }).catch(() => {});
      await page.waitForLoadState('networkidle').catch(() => {});
    }
    await page.waitForTimeout(2500);

    await page.locator('text=EXCLUSIVAS').first().click().catch(() => {});
    await page.waitForTimeout(1200);

    const toolLink = page.locator('text=Backup y verificación de material').first();
    const found = await toolLink.count();
    let afterOpen = '';
    let scrollInfo = {};
    if (found > 0) {
      await toolLink.click();
      await page.waitForTimeout(1500);
      afterOpen = (await page.evaluate(() => document.body.innerText)).slice(0, 500);
      scrollInfo = await page.evaluate(() => ({ sw: document.documentElement.scrollWidth, cw: document.documentElement.clientWidth }));
      await page.screenshot({ path: `/tmp/claude-0/dit-backup-wt/qa-caps/${width}.png`, fullPage: true });
    }
    out[width] = { found: found > 0, afterOpen, scrollInfo, consoleErrors };
    await context.close();
  }
  await browser.close();
  console.log(JSON.stringify(out, null, 2));
}
run();
