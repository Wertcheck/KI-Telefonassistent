// Visual-QA der Styleguide-Seite (nur Vorschau-Build, dist/styleguide.html) ohne Playwright (Chrome per DevTools-Protokoll, wie die übrigen qa-cdp-Skripte).
// Je Viewport (390/768/1280): Screenshot je Abschnitt, Konsolenfehler, horizontaler Überlauf, Touch-Ziele < 44 px, Kontrast (qa-contrast-fn).
// Aufruf: TELVO_PREVIEW=1 node scripts/build.mjs && node scripts/serve.mjs &   dann   node scripts/qa-styleguide.mjs   (Ausgabe: artifacts/qa/telvo/redesign/designsystem/)
import { writeFileSync, mkdirSync } from 'node:fs';
import { start, sleep } from './qa-cdp-lib.mjs';
import { contrastFn } from './qa-contrast-fn.mjs';
const URL_ = process.env.SG_URL || 'http://localhost:4173/styleguide.html', out = 'artifacts/qa/telvo/redesign/designsystem/'; mkdirSync(out, { recursive: true });
const b = await start(); const problems = [];
for (const [w, h] of [[390, 844], [768, 1024], [1280, 900]]) {
  await b.vp(w, h); await b.send('Page.navigate', { url: URL_ }); await sleep(1500);
  const a = await b.ev(`(() => { const r = { over: document.documentElement.scrollWidth - innerWidth };
    r.small = [...document.querySelectorAll('.tv-btn,.tv-iconbtn,.tv-tab,.tv-segmented__btn,.tv-check,.tv-radio,.tv-switch,.tv-nav__link,.tv-sidenav__item,.tv-tabbar__item,a.tv-row')].filter((e) => e.checkVisibility() && e.getBoundingClientRect().height < 43.5).map((e) => e.className + ' ' + Math.round(e.getBoundingClientRect().height));
    r.contrast = (${contrastFn})(); r.secs = [...document.querySelectorAll('section.sg-sec')].map((s) => { const q = s.getBoundingClientRect(); return { id: s.id, x: 0, y: q.top + scrollY, w: innerWidth, h: q.height }; }); return r; })()`);
  if (a.over > 0) problems.push(`[${w}] horizontaler Überlauf ${a.over}px`);
  a.small.forEach((s) => problems.push(`[${w}] Touch-Ziel < 44 px: ${s}`)); a.contrast.filter((s) => !/ (Speichern|Lädt)$/.test(s)).forEach((s) => problems.push(`[${w}] Kontrast: ${s}`));
  for (const s of a.secs) { const r = await b.send('Page.captureScreenshot', { format: 'png', captureBeyondViewport: true, clip: { x: 0, y: s.y, width: s.w, height: Math.min(s.h, 6000), scale: 1 } }); writeFileSync(`${out}sg-${w}-${s.id}.png`, Buffer.from(r.result.data, 'base64')); }
}
b.errors.forEach((e) => problems.push('Konsole: ' + e)); b.close();
console.log(problems.length ? problems.join('\n') : 'Styleguide-QA: keine Probleme'); process.exit(problems.length ? 1 : 0);
