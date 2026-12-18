// Bewegungs-QA über sechs Viewports: Scroll-Fortschritt (Anfang/Mitte/Ende), Header (Hochscrollen/Runterscrollen,
// Menü, Fokus), Scrollspy, Reveal (inkl. Sicherheitsnetz, ohne JS, Reduced Motion), Parallax (nichts abgeschnitten),
// Spotlight (nur Maus), Nach-oben, dynamische Inhalte, CLS/Frame-Zeiten, Konsole, Overflow.
// Screenshots und Messwerte: artifacts/qa/telvo/motion/
import { createRequire } from 'node:module'; import { spawn } from 'node:child_process'; import { mkdir, writeFile } from 'node:fs/promises';
const { chromium } = createRequire(import.meta.url)(process.env.PLAYWRIGHT_PATH || 'playwright');
const out = 'artifacts/qa/telvo/motion'; await mkdir(out, { recursive: true });
const PORT = 4195; const URL0 = `http://localhost:${PORT}/`;
const srv = spawn('node', ['scripts/serve.mjs'], { env: { ...process.env, PORT }, stdio: 'ignore' }); await new Promise((r) => setTimeout(r, 700));
process.on('exit', () => srv.kill());
const b = await chromium.launch(); const problems = []; const metrics = [];
const VIEWPORTS = ([[320, 640], [360, 800], [390, 844], [412, 915], [768, 1024], [1440, 900]]).filter(([w]) => !process.env.ONLY || process.env.ONLY.split(',').includes(String(w)));
const wait = (ms) => new Promise((r) => setTimeout(r, ms));

for (const [w, h] of VIEWPORTS) {
  const tag = `${w}x${h}`; const touchDev = w < 768; const narrow = w <= 900; const P = (m) => problems.push(`[${tag}] ${m}`);
  const met = { viewport: tag };
  const ctx = await b.newContext({ viewport: { width: w, height: h }, isMobile: touchDev, hasTouch: touchDev, deviceScaleFactor: 1 });
  const p = await ctx.newPage();
  p.on('console', (m) => ['error', 'warning'].includes(m.type()) && P(`console ${m.type()}: ${m.text()}`)); p.on('pageerror', (e) => P(`pageerror: ${e.message}`));
  await p.addInitScript(() => {
    window.__cls = 0; window.__long = 0;
    new PerformanceObserver((l) => { for (const e of l.getEntries()) if (!e.hadRecentInput) window.__cls += e.value; }).observe({ type: 'layout-shift', buffered: true });
    try { new PerformanceObserver((l) => { for (const e of l.getEntries()) window.__long = Math.max(window.__long, e.duration); }).observe({ type: 'longtask', buffered: true }); } catch (_) { /* nicht überall verfügbar */ }
  });
  await p.goto(URL0, { waitUntil: 'networkidle' });
  const go = async (y) => { await p.evaluate((y) => window.scrollTo({ top: y, behavior: 'instant' }), y); await p.waitForTimeout(160); };
  const prog = () => p.evaluate(() => { const m = /scaleX\(([\d.]+)\)/.exec(document.querySelector('[data-scrollbar]').style.transform || ''); return m ? +m[1] : 0; });
  const maxY = () => p.evaluate(() => document.documentElement.scrollHeight - innerHeight);
  const shot = async (n) => { await p.waitForTimeout(450); await p.screenshot({ path: `${out}/${tag}-${n}.jpg`, type: 'jpeg', quality: 72 }); };

  // --- Scroll-Fortschritt: Anfang, Mitte, Ende ---
  if ((await prog()) !== 0) P('Fortschritt am Anfang ≠ 0');
  const my = await maxY(); await go(Math.round(my / 2)); const mid = await prog(); met.progMid = mid; if (Math.abs(mid - 0.5) > 0.02) P(`Fortschritt Mitte ${mid}`);
  await go(my); const end = await prog(); met.progEnd = end; if (end < 0.999) P(`Fortschritt am Ende ${end}`);
  const barBox = await p.evaluate(() => { const r = document.querySelector('.scrollbar').getBoundingClientRect(); return { top: r.top, h: r.height }; }); if (barBox.top !== 0 || barBox.h > 4) P('Fortschrittsbalken nicht am oberen Rand/dünn');
  // dynamische Inhalte: Seite wächst, Balken muss ohne Resize-Ereignis neu skalieren
  met.clsLoad = +(await p.evaluate(() => window.__cls)).toFixed(4); if (met.clsLoad > 0.05) P(`CLS beim Laden/Scrollen ${met.clsLoad}`);
  await p.evaluate(() => { const d = document.createElement('div'); d.id = 'qa-extra'; d.style.cssText = 'height:1500px'; document.querySelector('main').append(d); });
  await p.waitForTimeout(250); await go(0); const my2 = await maxY(); if (my2 <= my) P('Test-Inhalt nicht gewachsen'); await go(my2); if ((await prog()) < 0.999) P('Fortschritt nach dynamischem Inhalt nicht 100 %');
  await go(Math.round(my2 / 2)); if (Math.abs((await prog()) - 0.5) > 0.02) P('Fortschritt nach dynamischem Inhalt falsch skaliert');
  await p.evaluate(() => document.getElementById('qa-extra').remove()); await p.waitForTimeout(250);
  await p.evaluate(() => { window.__cls = 0; });

  // --- Header ---
  await go(0); if (await p.evaluate(() => document.querySelector('[data-header]').classList.contains('is-scrolled'))) P('Header oben bereits is-scrolled');
  await go(600); await shot('header-gescrollt');
  const hs = await p.evaluate(() => document.querySelector('[data-header]').classList.contains('is-scrolled')); if (!hs) P('Header ohne is-scrolled nach Scrollen');
  const tucked = () => p.evaluate(() => document.querySelector('[data-header]').classList.contains('is-tucked'));
  await go(300); await go(700); await go(1100);   // nach unten lesen (in Schritten, damit Richtung erkannt wird)
  const t1 = await tucked(); met.tuckedDown = t1;
  if (narrow && !t1) P('Header blendet beim Runterscrollen nicht aus (≤900 px)'); if (!narrow && t1) P('Header blendet auf Desktop aus');
  if (narrow) { await shot('header-ausgeblendet'); await go(1000); if (await tucked()) P('Header kommt beim Hochscrollen nicht zurück'); }
  if (narrow) { // Menü offen: niemals ausblenden; Tastaturfokus im Header: sichtbar
    await go(1300); await p.click('[data-menu-toggle]'); await go(1500); await go(1800); if (await tucked()) P('Header blendet bei offenem Menü aus');
    await p.click('[data-menu-toggle]'); await go(2200); await go(2600);
    await p.focus('.logo, [data-header] a'); if (await tucked()) P('Header bleibt bei Tastaturfokus ausgeblendet');
    await p.evaluate(() => document.activeElement.blur()); await go(0);
  }

  if (narrow) { // nach Maus-/Touch-Bedienung des Menüs blendet der Header wieder aus (Fokus ≠ Tastaturfokus)
    await go(0); await p.click('[data-menu-toggle]'); await p.click('[data-menu-toggle]'); await go(300); await go(700); await go(1100); if (!(await tucked())) P('Header blendet nach Menü-Bedienung per Maus/Touch nicht mehr aus');
    await go(0);
  }
  if ((await p.evaluate(() => document.querySelectorAll('a[aria-current=page]').length)) !== 0) P('Startseite: Link fälschlich als aktuelle Seite markiert');

  // --- Scrollspy ---
  await go(0); await p.waitForTimeout(150);
  const cur = () => p.evaluate((n) => [...document.querySelectorAll(n ? '.nav a' : '.mobile-nav a')].filter((a) => a.getAttribute('aria-current')).map((a) => a.hash.slice(1) || a.pathname), !narrow);
  if ((await cur()).length) P('Scrollspy aktiv im Hero');
  for (const id of ['produkt', 'branchen', 'so-funktionierts', 'preise', 'faq']) {
    await p.evaluate((id) => { const e = document.getElementById(id); const rc = e.getBoundingClientRect(); window.scrollTo({ top: rc.top + scrollY + Math.min(rc.height / 2, 120) - innerHeight * 0.42, behavior: 'instant' }); }, id); await p.waitForTimeout(260);
    const c = await cur(); if (c.length !== 1 || c[0] !== id) P(`Scrollspy bei #${id}: ${JSON.stringify(c)}`);
  }
  await go(0);
  // Klick auf Navigationslink: Ziel wird aktiv, Header-Höhe wird beim Ziel berücksichtigt
  if (!narrow) {
    await p.click('.nav a[href$="#preise"]'); await p.waitForTimeout(1400);
    const c = await cur(); if (c[0] !== 'preise') P(`Navigation: Klick auf Preise → ${JSON.stringify(c)}`);
    const top = await p.evaluate(() => document.getElementById('preise').getBoundingClientRect().top); const hh = await p.evaluate(() => document.querySelector('[data-header]').offsetHeight);
    if (top < hh - 4 || top > hh + 40) P(`Scroll-to-Section: Abschnitt liegt bei ${Math.round(top)}px, Header ${hh}px`);
  } else {
    await go(0); await p.click('[data-menu-toggle]'); await p.click('.mobile-nav a[href$="#preise"]'); await p.waitForTimeout(1400);
    if (await p.isVisible('[data-mobile-nav]')) P('Mobiles Menü schließt nach Auswahl nicht');
    const c = await cur(); if (c[0] !== 'preise') P(`Navigation mobil: Klick auf Preise → ${JSON.stringify(c)}`);
    const top = await p.evaluate(() => document.getElementById('preise').getBoundingClientRect().top); if (top < 40 || top > 140) P(`Scroll-to-Section mobil: Abschnitt bei ${Math.round(top)}px`);
  }
  await go(0);

  // --- Reveal: unterhalb des ersten Bildschirms versteckt, danach vollständig sichtbar ---
  { // Reveal-Auslösung auf frischer Seite
    const cf = await b.newContext({ viewport: { width: w, height: h }, isMobile: touchDev, hasTouch: touchDev }); const pf = await cf.newPage();
    await pf.goto(URL0, { waitUntil: 'networkidle' });
    const n0 = await pf.evaluate(() => document.querySelectorAll('[data-reveal]').length); met.revealTargets = n0; if (n0 < 12) P(`Nur ${n0} Reveal-Ziele beim Laden markiert`);
    const o0 = await pf.evaluate(() => getComputedStyle(document.querySelector('.plan')).opacity); if (+o0 > 0.05) P(`Preisplan vor dem Scrollen nicht verborgen (opacity ${o0})`);
    await pf.evaluate(() => document.querySelector('.plans').scrollIntoView({ behavior: 'instant', block: 'center' })); await pf.waitForTimeout(1000);
    const o1 = await pf.evaluate(() => [...document.querySelectorAll('.plan')].filter((e) => { const q = e.getBoundingClientRect(); return Math.min(q.bottom, innerHeight) - Math.max(q.top, 0) > q.height * 0.3; }).map((e) => getComputedStyle(e).opacity)); if (o1.some((o) => o !== '1')) P(`Preispläne nach Einblenden nicht sichtbar: ${o1}`);
    await pf.waitForTimeout(1500); if (await pf.evaluate(() => [...document.querySelectorAll('.plan')].some((e) => { const q = e.getBoundingClientRect(); return Math.min(q.bottom, innerHeight) - Math.max(q.top, 0) > q.height * 0.3 && e.hasAttribute('data-reveal'); }))) P('Reveal-Markierung wird nach der Animation nicht entfernt');
    await pf.screenshot({ path: `${out}/${tag}-reveal-preise.jpg`, type: 'jpeg', quality: 72 });
    await cf.close();
  }
  const heroHidden = await p.evaluate(() => [...document.querySelectorAll('.hero h1, .hero .lead, .hero__cta')].some((e) => getComputedStyle(e).opacity !== '1'));
  if (heroHidden) P('Hero-Inhalt (LCP) wird animiert/versteckt');
  const mx = await maxY(); for (let y = 0; y <= mx; y += Math.round(h * 0.6)) { await go(y); await wait(40); }
  await go(mx); await p.waitForTimeout(1500);
  const left = await p.evaluate(() => [...document.querySelectorAll('[data-reveal]')].length); if (left) P(`${left} Reveal-Elemente nach Scrollen noch markiert`);
  const invisible = await p.evaluate(() => [...document.querySelectorAll('.shead, .feature, .card, .steps li, .plan, .route, .integ__item')].filter((e) => getComputedStyle(e).opacity !== '1').length); if (invisible) P(`${invisible} Elemente nach Scrollen nicht sichtbar`);
  // Sicherheitsnetz: Sprung per Anker lässt oberhalb liegende Elemente nicht unsichtbar zurück
  const ctxA = await b.newContext({ viewport: { width: w, height: h }, isMobile: touchDev, hasTouch: touchDev }); const pa = await ctxA.newPage();
  await pa.goto(URL0 + '#faq', { waitUntil: 'networkidle' }); await pa.waitForTimeout(900);
  const aboveHidden = await pa.evaluate(() => [...document.querySelectorAll('[data-reveal]:not(.is-in)')].filter((e) => e.getBoundingClientRect().bottom < 0 || e.getBoundingClientRect().top < innerHeight).length);
  if (aboveHidden) P(`Anker-Sprung: ${aboveHidden} sichtbare/obere Elemente bleiben unsichtbar`);
  await ctxA.close();

  // --- Parallax: reagiert, schneidet nichts ab ---
  await go(0); const py0 = await p.evaluate(() => +getComputedStyle(document.querySelector('.hero')).getPropertyValue('--py') || 0);
  await go(Math.round(h * 0.5)); const py1 = await p.evaluate(() => +getComputedStyle(document.querySelector('.hero')).getPropertyValue('--py') || 0);
  met.heroPy = [py0, py1]; if (!(py1 > py0)) P(`Hero-Parallax reagiert nicht (${py0} → ${py1})`);
  const covers = async (sel, wrap, label) => {
    const r = await p.evaluate(([s, wr]) => [...document.querySelectorAll(s)].map((img) => { const a = img.getBoundingClientRect(), c = img.closest(wr).getBoundingClientRect(); return (a.top - c.top > 0.5 || a.bottom - c.bottom < -0.5 || a.left - c.left > 0.5 || a.right - c.right < -0.5) && a.height > 0 && c.bottom > 0 && c.top < innerHeight; }).some(Boolean), [sel, wrap]);
    if (r) P(`${label}: Bild deckt den Rahmen nicht (abgeschnitten/Lücke)`);
  };
  for (const y of [0, Math.round(h * 0.4), Math.round(h * 0.8)]) { await go(y); await covers('.hero__photo img', '.hero__photo', 'Hero-Foto'); }
  const ind = await p.evaluate(() => document.getElementById('branchen').getBoundingClientRect().top + scrollY);
  for (let k = 0; k < 6; k++) { await go(ind - h * 0.2 + k * h * 0.35); await covers('.card__media img', '.card__media', 'Branchenkarten-Bild'); }
  if (narrow) { const pyc = await p.evaluate(() => { const m = document.querySelectorAll('.card__media'); return [...m].map((x) => getComputedStyle(x).getPropertyValue('--py')).filter(Boolean).length; }); if (!pyc) P('Karten-Parallax (mobil) setzt keine --py'); }
  // Parallax überdeckt keine Inhalte: Hero-Texte bleiben lesbar, Kartenpositionen unverändert (Bounding-Boxen von .hero__copy)
  await go(0); const hb0 = await p.evaluate(() => JSON.stringify(document.querySelector('.hero__copy').getBoundingClientRect().toJSON())); await go(40); await go(0); const hb1 = await p.evaluate(() => JSON.stringify(document.querySelector('.hero__copy').getBoundingClientRect().toJSON())); if (hb0 !== hb1) P('Hero-Text verschiebt sich durch Parallax');

  // --- Spotlight: nur Maus/feine Zeiger ---
  const spots = await p.evaluate(() => document.querySelectorAll('[data-spot]').length); met.spots = spots;
  if (touchDev) { if (spots) P('Spotlight-Attribute auf Touch-Gerät gesetzt'); }
  else {
    await p.evaluate(() => document.querySelector('.routes').scrollIntoView({ behavior: 'instant', block: 'center' })); await p.waitForTimeout(250);
    const box = await p.locator('.route').nth(1).boundingBox(); await p.mouse.move(box.x + 30, box.y + 40); await p.mouse.move(box.x + 60, box.y + 70); await p.waitForTimeout(450);
    const sp = await p.evaluate(() => { const e = document.querySelectorAll('.route')[1]; return { mx: e.style.getPropertyValue('--mx'), op: getComputedStyle(e, '::after').opacity }; });
    if (!sp.mx || +sp.op < 0.9) P(`Spotlight reagiert nicht: ${JSON.stringify(sp)}`); await shot('spotlight');
  }

  // --- Nach oben ---
  await go(0); if (await p.evaluate(() => document.querySelector('[data-totop]').classList.contains('is-on'))) P('Nach-oben-Button oben sichtbar');
  await go(h * 3); await go(h * 2.9); await p.waitForTimeout(350);
  const tOn = await p.evaluate(() => document.querySelector('[data-totop]').classList.contains('is-on')); if (!tOn) P('Nach-oben-Button erscheint nicht beim Hochscrollen');
  await shot('nach-oben');
  await go(h * 3.4); await p.waitForTimeout(300); if (await p.evaluate(() => document.querySelector('[data-totop]').classList.contains('is-on'))) P('Nach-oben-Button bleibt beim Runterscrollen sichtbar');
  await go(h * 3); await go(h * 2.9); await p.waitForTimeout(350); await p.click('[data-totop]'); await p.waitForTimeout(1500);
  if ((await p.evaluate(() => scrollY)) > 2) P('Nach-oben scrollt nicht zum Anfang'); if (!(await p.evaluate(() => document.activeElement && document.activeElement.id === 'main'))) P('Fokus nach „Nach oben“ nicht im Hauptinhalt');

  // --- Tastatur: Tab erreicht Header, Fokus sichtbar ---
  await p.keyboard.press('Tab'); await p.keyboard.press('Tab'); const foc = await p.evaluate(() => { const e = document.activeElement; const r = e.getBoundingClientRect(); return { tag: e.tagName, vis: r.top >= 0 && r.bottom <= innerHeight }; }); if (!foc.vis) P('Fokussiertes Element nach Tab nicht im Sichtfeld');

  // --- Performance beim Scrollen: Frame-Zeiten, CLS, Longtasks ---
  await go(0); await p.waitForTimeout(300);
  const fr = await p.evaluate(async () => {
    const mxY = document.documentElement.scrollHeight - innerHeight; const ts = []; let last = performance.now(); let y = 0;
    await new Promise((res) => { const step = () => { const n = performance.now(); ts.push(n - last); last = n; y += 28; scrollTo({ top: y, behavior: 'instant' }); if (y < mxY) requestAnimationFrame(step); else res(); }; requestAnimationFrame(step); });
    ts.sort((a, b) => a - b); return { n: ts.length, p50: ts[Math.floor(ts.length * 0.5)], p95: ts[Math.floor(ts.length * 0.95)], max: ts[ts.length - 1] };
  });
  met.frame = fr; met.cls = +(await p.evaluate(() => window.__cls)).toFixed(4); met.longtask = Math.round(await p.evaluate(() => window.__long));
  if (met.cls > 0.05) P(`CLS ${met.cls}`);
  const ov = await p.evaluate(() => document.documentElement.scrollWidth - document.documentElement.clientWidth); if (ov > 0) P(`horizontaler Overflow ${ov}px`);
  await go(0); await shot('oben'); await go(Math.round((await maxY()) / 2)); await shot('mitte');
  await ctx.close();

  // --- Reduced Motion: statisch, nichts versteckt, kein Tucking, kein Parallax ---
  const ctxR = await b.newContext({ viewport: { width: w, height: h }, isMobile: touchDev, hasTouch: touchDev, reducedMotion: 'reduce' }); const pr = await ctxR.newPage();
  await pr.goto(URL0, { waitUntil: 'networkidle' });
  const rr = await pr.evaluate(async () => {
    const ev = (y) => { scrollTo({ top: y, behavior: 'instant' }); return new Promise((r) => setTimeout(r, 120)); };
    await ev(900); await ev(1500); await ev(2100);
    return { reveal: document.querySelectorAll('[data-reveal]').length, tucked: document.querySelector('[data-header]').classList.contains('is-tucked'), py: getComputedStyle(document.querySelector('.hero')).getPropertyValue('--py'), imgTransform: getComputedStyle(document.querySelector('.hero__photo img')).transform, bar: document.querySelector('[data-scrollbar]').style.transform, hidden: [...document.querySelectorAll('.shead, .feature, .card')].filter((e) => getComputedStyle(e).opacity !== '1').length };
  });
  if (rr.reveal || rr.hidden) P(`Reduced Motion: ${rr.reveal} Reveal-Marker / ${rr.hidden} unsichtbar`); if (rr.tucked) P('Reduced Motion: Header blendet aus'); if (rr.py && rr.py.trim()) P(`Reduced Motion: Parallax aktiv (--py ${rr.py})`); if (!/scaleX/.test(rr.bar)) P('Reduced Motion: Fortschritt fehlt (Information bleibt erhalten)');
  await ctxR.close();

  // --- Ohne JavaScript: alles sichtbar ---
  const ctxN = await b.newContext({ viewport: { width: w, height: h }, javaScriptEnabled: false }); const pn = await ctxN.newPage(); await pn.goto(URL0);
  const nj = await pn.evaluate(() => [...document.querySelectorAll('.shead, .feature, .card, .steps li, .plan')].filter((e) => getComputedStyle(e).opacity !== '1' || getComputedStyle(e).clipPath !== 'none' && e.matches('[data-reveal]')).length).catch(() => -1);
  if (nj > 0) P(`Ohne JavaScript: ${nj} Elemente unsichtbar`); await ctxN.close();
  metrics.push(met);
}
await b.close(); srv.kill();
await writeFile(`${out}/metrics.json`, JSON.stringify(metrics, null, 1));
console.table(metrics.map((m) => ({ viewport: m.viewport, progMid: m.progMid, progEnd: m.progEnd, reveal: m.revealTargets, spots: m.spots, tucked: m.tuckedDown, fp50: +m.frame.p50.toFixed(1), fp95: +m.frame.p95.toFixed(1), fmax: +m.frame.max.toFixed(1), cls: m.cls, clsLoad: m.clsLoad, longtask: m.longtask })));
if (problems.length) { console.log('PROBLEME:\n' + problems.join('\n')); process.exitCode = 1; } else console.log('Motion-QA: keine Probleme (6 Viewports)');
