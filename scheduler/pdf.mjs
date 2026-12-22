// Render the app's own white-label report to PDF with headless Chromium (Playwright is optional).
import { fileURLToPath, pathToFileURL } from 'node:url';
import path from 'node:path';

export const APP_HTML = path.join(path.dirname(fileURLToPath(import.meta.url)), '..', 'index.html');

export async function makePdf(state, bizId, { brand, chromePath, appHtml = APP_HTML } = {}) {
  let chromium;
  try { ({ chromium } = await import('playwright')); } catch { throw new Error('PDF reports need Playwright (npm i playwright) — not installed'); }
  const browser = await chromium.launch({ args: ['--no-sandbox'], ...(chromePath ? { executablePath: chromePath } : {}) });
  try {
    const page = await (await browser.newContext({ viewport: { width: 1100, height: 1400 } })).newPage();
    await page.route(/^https?:/, (r) => r.abort()); // report must not call out
    await page.goto(pathToFileURL(appHtml).href);
    const doc = { ...state, active: bizId, tab: 'Report' };
    await page.evaluate(([d, br]) => { localStorage.setItem('gs', JSON.stringify(d)); if (br) localStorage.setItem('gs_brand', br); }, [doc, brand || '']);
    await page.reload();
    await page.waitForFunction(() => document.querySelector('#rpt') && document.querySelector('#rpt').innerText.length > 80, null, { timeout: 15000 });
    return await page.pdf({ format: 'A4', printBackground: true, margin: { top: '12mm', bottom: '12mm', left: '10mm', right: '10mm' } });
  } finally { await browser.close(); }
}
