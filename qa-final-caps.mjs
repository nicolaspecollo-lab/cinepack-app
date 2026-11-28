import { chromium } from 'playwright';
const BASE = 'http://localhost:3914';
const EMAIL = 'qa.foto-dit3@mailinator.com';
const PASSWORD = 'CinepackQA-2026!tester';
async function run() {
  const browser = await chromium.launch({ headless: true });
  for (const width of [390, 820, 1440]) {
    const page = await (await browser.newContext({ viewport: { width, height: 900 } })).newPage();
    await page.goto(`${BASE}/login`, { waitUntil: 'networkidle' });
    await page.locator('input[type="email"]').fill(EMAIL);
    await page.locator('input[type="password"]').fill(PASSWORD);
    await page.locator('button[type="submit"]').click();
    await page.waitForTimeout(3000);
    const modoOscuro = page.locator('text=MODO OSCURO').first();
    if (await modoOscuro.count() > 0) { await modoOscuro.click({ timeout: 5000 }); await page.waitForTimeout(1000); }
    await page.waitForTimeout(1500);
    if (page.url().includes('/proyectos')) {
      const heading = page.locator('h3').first();
      await heading.waitFor({ state: 'visible', timeout: 15000 }).catch(() => {});
      await heading.click({ force: true, timeout: 15000 }).catch(() => {});
      await page.waitForLoadState('networkidle').catch(() => {});
    }
    await page.waitForTimeout(2500);
    await page.locator('text=EXCLUSIVAS').first().click({ timeout: 15000 });
    await page.waitForTimeout(1200);
    await page.locator('text=Backup y verificación de material').first().click();
    await page.waitForTimeout(3000);
    await page.screenshot({ path: `/tmp/claude-0/dit-backup-wt/qa-caps/final-${width}.png`, fullPage: true });
  }
  await browser.close();
}
run();
