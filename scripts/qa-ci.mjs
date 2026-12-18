// CI-/Responsive-QA: Screenshots (Hero + ganze Seite), horizontaler Überlauf, Konsolenfehler, Schriftladung, Hero-Layout.
// Aufruf: node scripts/qa-ci.mjs <vorher|nachher>   → artifacts/qa/telvo/ci/<tag>-<viewport>-{hero,voll}.jpg
import { createRequire } from 'node:module'; import { spawn } from 'node:child_process'; import { mkdir } from 'node:fs/promises';
const { chromium } = createRequire(import.meta.url)(process.env.PLAYWRIGHT_PATH || 'playwright');
const tag = process.argv[2] || 'nachher'; const out = 'artifacts/qa/telvo/ci'; await mkdir(out, { recursive: true });
const PORT = 4197; const srv = spawn('node', ['scripts/serve.mjs'], { env: { ...process.env, PORT }, stdio: 'ignore' }); process.on('exit', () => srv.kill());
await new Promise((r) => setTimeout(r, 800));
const VP = [[320, 640], [360, 800], [390, 844], [412, 915], [768, 1024], [1024, 768], [1280, 800], [1440, 900], [1920, 1080]];
const FULL = new Set([390, 768, 1440]); const PAGES = [['/', 'start'], ['/einrichtung.html', 'wizard']];
const b = await chromium.launch(); const problems = []; const rows = [];
for (const [w, h] of VP) {
  const touch = w < 768; const P = (m) => problems.push(`[${w}x${h}] ${m}`);
  const ctx = await b.newContext({ viewport: { width: w, height: h }, isMobile: touch, hasTouch: touch, deviceScaleFactor: 1 }); const p = await ctx.newPage();
  p.on('console', (m) => ['error', 'warning'].includes(m.type()) && P(`console: ${m.text()}`)); p.on('pageerror', (e) => P(`pageerror: ${e.message}`));
  for (const [path, name] of PAGES) {
    await p.goto(`http://localhost:${PORT}${path}`, { waitUntil: 'networkidle' });
    const ov = await p.evaluate(() => document.documentElement.scrollWidth - innerWidth); if (ov > 0) P(`${name}: horizontaler Überlauf ${ov}px`);
    const clipped = await p.evaluate(() => [...document.querySelectorAll('.chatcard, .phone__screen, .plan, .card, .integ__board, .dialog')].filter((e) => e.scrollWidth > e.clientWidth + 1 && getComputedStyle(e).overflowX !== 'auto').map((e) => e.className)); if (clipped.length) P(`${name}: Inhalt in Container abgeschnitten: ${clipped.join(', ')}`);
    if (name === 'start') {
      const m = await p.evaluate(() => { const r = (s) => document.querySelector(s)?.getBoundingClientRect(); const ph = r('[data-phone]'), cta = [...document.querySelectorAll('.hero__cta .btn')].map((e) => e.getBoundingClientRect()), h1 = getComputedStyle(document.querySelector('h1')).fontFamily;
        return { phone: ph && [Math.round(ph.left), Math.round(ph.right), Math.round(ph.height)], cta: cta.map((c) => [Math.round(c.left), Math.round(c.right), Math.round(c.top), Math.round(c.bottom)]), h1, hero: Math.round(r('.hero').height), font: document.fonts.check('800 20px Manrope') }; });
      if (!m.font) P('Manrope nicht geladen'); if (/serif/i.test(m.h1) && !/sans/i.test(m.h1) && !/Manrope/.test(m.h1)) P(`H1 noch Serif: ${m.h1}`);
      if (m.phone && (m.phone[0] < 0 || m.phone[1] > w)) P('Smartphone abgeschnitten');
      for (const c of m.cta) if (c[0] < 0 || c[1] > w) P('CTA ragt heraus');
      rows.push(`${w}x${h}: Hero ${m.hero}px, Phone ${m.phone}, CTAs ${JSON.stringify(m.cta)}`);
      await p.evaluate(() => scrollTo(0, 0)); await p.waitForTimeout(300); await p.screenshot({ path: `${out}/${tag}-${w}x${h}-hero.jpg`, type: 'jpeg', quality: 78 });
    }
    if (FULL.has(w)) {
      await p.evaluate(async () => { for (let y = 0; y < document.body.scrollHeight; y += 350) { scrollTo(0, y); await new Promise((r) => setTimeout(r, 220)); } scrollTo(0, 0); });
      await p.waitForTimeout(900); await p.screenshot({ path: `${out}/${tag}-${w}x${h}-${name}-voll.jpg`, type: 'jpeg', quality: 60, fullPage: true });
    }
  }
  await ctx.close();
}
await b.close(); console.log(rows.join('\n')); console.log(problems.length ? 'PROBLEME:\n' + problems.join('\n') : 'CI-QA: keine Probleme'); process.exit(problems.length ? 1 : 0);
