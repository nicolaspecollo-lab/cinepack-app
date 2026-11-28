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

  await page.locator('text=+ AGREGAR FILA').first().click();
  await page.waitForTimeout(1500);

  // click the first data row, first cell (Soporte column) - target table tbody first row first td
  const firstDataCell = page.locator('table tbody tr').first().locator('td').nth(1); // nth(0) might be checkbox
  await firstDataCell.click({ timeout: 10000 });
  await page.waitForTimeout(400);
  await page.keyboard.type('Tarjeta CFexpress A003');
  await page.keyboard.press('Tab');
  await page.waitForTimeout(1500);
  await page.screenshot({ path: '/tmp/claude-0/dit-backup-wt/qa-caps/after-fill2.png', fullPage: true });

  await page.reload({ waitUntil: 'networkidle' });
  await page.waitForTimeout(2500);
  await page.locator('text=EXCLUSIVAS').first().click();
  await page.waitForTimeout(1000);
  await page.locator('text=Backup y verificación de material').first().click();
  await page.waitForTimeout(3000);
  const bodyText = await page.evaluate(() => document.body.innerText);
  console.log(JSON.stringify({ persisted: bodyText.includes('Tarjeta CFexpress A003'), snippet: bodyText.slice(0,500) }, null, 2));
  await browser.close();
}
run();
