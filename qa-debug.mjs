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
  console.log('url1', page.url());
  await page.screenshot({ path: '/tmp/claude-0/dit-backup-wt/qa-caps/debug1.png', fullPage: true });
  await browser.close();
}
run();
