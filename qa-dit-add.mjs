import { chromium } from 'playwright';
const BASE = 'http://localhost:3914';
const EMAIL = 'qa.foto-dit3@mailinator.com';
const PASSWORD = 'CinepackQA-2026!tester';

async function run() {
  const browser = await chromium.launch({ headless: true });
  const page = await (await browser.newContext({ viewport: { width: 1440, height: 900 } })).newPage();
  await page.goto(`${BASE}/login`, { waitUntil: 'networkidle' });
  await page.locator('input[type="email"]').fill(EMAIL);
  await page.locator('input[type="password"]').fill(PASSWORD);
  await page.locator('button[type="submit"]').click();
  await page.waitForTimeout(2500);
  const modoOscuro = page.locator('text=MODO OSCURO').first();
  if (await modoOscuro.count() > 0) { await modoOscuro.click({ timeout: 5000 }).catch(() => {}); await page.waitForTimeout(500); }
  if (page.url().includes('/proyectos') && !page.url().includes('/hoy')) {
    const heading = page.locator('h3').first();
    await heading.waitFor({ state: 'visible', timeout: 15000 }).catch(() => {});
    const card = page.locator('a, [role="button"], div[class*="card"]').filter({ has: heading }).first();
    await card.click({ force: true }).catch(() => {});
    await page.waitForLoadState('networkidle').catch(() => {});
  }
  await page.waitForTimeout(2500);
  await page.locator('text=EXCLUSIVAS').first().click();
  await page.waitForTimeout(1200);
  await page.locator('text=Backup y verificación de material').first().click();
  await page.waitForTimeout(3000);

  await page.locator('text=+ AGREGAR FILA').first().click();
  await page.waitForTimeout(1500);
  await page.screenshot({ path: '/tmp/claude-0/dit-backup-wt/qa-caps/after-add-row.png', fullPage: true });

  // fill soporte cell
  const soporteCell = page.locator('input, [contenteditable="true"]').first();
  await soporteCell.click();
  await soporteCell.fill('Tarjeta CFexpress A003').catch(async () => {
    await page.keyboard.type('Tarjeta CFexpress A003');
  });
  await page.keyboard.press('Tab');
  await page.waitForTimeout(1500);
  await page.screenshot({ path: '/tmp/claude-0/dit-backup-wt/qa-caps/after-fill.png', fullPage: true });

  await page.reload({ waitUntil: 'networkidle' });
  await page.waitForTimeout(2500);
  await page.locator('text=EXCLUSIVAS').first().click();
  await page.waitForTimeout(1000);
  await page.locator('text=Backup y verificación de material').first().click();
  await page.waitForTimeout(3000);
  const bodyText = await page.evaluate(() => document.body.innerText);
  console.log(JSON.stringify({ persisted: bodyText.includes('Tarjeta CFexpress A003'), snippet: bodyText.slice(0,400) }, null, 2));
  await browser.close();
}
run();
