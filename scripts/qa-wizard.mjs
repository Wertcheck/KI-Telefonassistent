// Wizard-QA über sechs Viewports: Flow, Suchauswahl, einklappbare Bereiche, Vorschläge, Validierung,
// Entwurf, ZIP, Tastatur, Touch-Ziele, Eingabeschrift, Overflow, Konsole, XSS, Performance, Reduced Motion.
// Schreibt Screenshots und Messwerte nach artifacts/qa/telvo/wizard/.
import { createRequire } from 'node:module'; import { spawn } from 'node:child_process'; import { writeFile, mkdir, readFile } from 'node:fs/promises';
const { chromium } = createRequire(import.meta.url)(process.env.PLAYWRIGHT_PATH || 'playwright');
const out = 'artifacts/qa/telvo/wizard'; await mkdir(out, { recursive: true });
const PORT = 4194; const URL0 = `http://localhost:${PORT}/einrichtung.html`;
const srv = spawn('node', ['scripts/serve.mjs'], { env: { ...process.env, PORT }, stdio: 'ignore' }); await new Promise((r) => setTimeout(r, 700));
const b = await chromium.launch(); const problems = []; const metrics = [];
const VIEWPORTS = [[320, 640], [360, 800], [390, 844], [412, 915], [768, 1024], [1440, 900]];
const SHOT_ALL = new Set(['390x844', '1440x900']);   // alle Schritte; sonst Schritt 1, 4, 6

for (const [w, h] of VIEWPORTS) {
  const tag = `${w}x${h}`; const mobile = w < 768; const P = (m) => problems.push(`[${tag}] ${m}`);
  const ctx = await b.newContext({ viewport: { width: w, height: h }, isMobile: mobile, hasTouch: mobile, deviceScaleFactor: 1, acceptDownloads: true });
  const p = await ctx.newPage(); const met = { viewport: tag };
  p.on('console', (m) => ['error', 'warning'].includes(m.type()) && P(`console ${m.type()}: ${m.text()}`)); p.on('pageerror', (e) => P(`pageerror: ${e.message}`));
  await p.addInitScript(() => { window.__lcp = 0; new PerformanceObserver((l) => { for (const e of l.getEntries()) window.__lcp = e.startTime; }).observe({ type: 'largest-contentful-paint', buffered: true }); });
  await p.goto(URL0, { waitUntil: 'networkidle' });
  const shot = async (n, full = true) => { if (SHOT_ALL.has(tag) || [1, 4, 6].includes(n)) { await p.waitForTimeout(380); await p.addStyleTag({ content: 'header,.wiz__nav{position:static!important}' }).then((t) => t.evaluate((e) => (e.dataset.qa = '1'))); } if (SHOT_ALL.has(tag) || [1, 4, 6].includes(n)) await p.screenshot({ path: `${out}/${tag}-schritt${n}.jpg`, type: 'jpeg', quality: 78, fullPage: full }); await p.evaluate(() => document.querySelectorAll('style[data-qa]').forEach((e) => e.remove())); };
  const overflow = async (label) => { const o = await p.evaluate(() => document.documentElement.scrollWidth - document.documentElement.clientWidth); if (o > 0) P(`horizontaler Overflow ${o}px (${label})`); };
  const scrollH = async (n) => { met[`card_schritt${n}`] = +((await p.evaluate(() => document.querySelector('.wiz__card').getBoundingClientRect().height)) / h).toFixed(2); };
  const touch = async (n) => {
    const bad = await p.evaluate(() => [...document.querySelectorAll('.step:not([hidden]) :is(button,select,summary,a[href],input:not([type=hidden]):not([type=file]):not([type=radio]):not([type=checkbox]),textarea,label.pick,label.opt-check,label.way), .wiz__nav button, .wiz__draft button')].filter((e) => e.checkVisibility() && !e.closest('[hidden]')).map((e) => { const r = e.getBoundingClientRect(); const lbl = e.closest('label'); const h2 = Math.max(r.height, lbl ? lbl.getBoundingClientRect().height : 0); return { n: (e.className || e.tagName) + ':' + (e.textContent || e.id || '').trim().slice(0, 20), h: Math.round(h2) }; }).filter((x) => x.h < 44));
    if (mobile && bad.length) P(`Touch-Ziel < 44px in Schritt ${n}: ${bad.map((x) => `${x.n}(${x.h})`).slice(0, 5).join(', ')}`);
    if (mobile) { const small = await p.evaluate(() => [...document.querySelectorAll('.step:not([hidden]) :is(input,select,textarea)')].filter((e) => e.checkVisibility() && !['checkbox', 'radio', 'file'].includes(e.type) && parseFloat(getComputedStyle(e).fontSize) < 16).map((e) => e.id)); if (small.length) P(`Eingabeschrift < 16px: ${small.join(',')}`); }
  };

  // --- Schritt 1 ---
  await p.click('[data-next]'); if (!(await p.isVisible('#firma-e'))) P('Validierung Schritt 1 fehlt (Firma)');
  if (!(await p.isVisible('#branche-e'))) P('Validierung Schritt 1 fehlt (Branche)');
  if ((await p.getAttribute('#more-company', 'open')) !== null) P('„Weitere Angaben“ sollte eingeklappt sein');
  await p.fill('#firma', 'Müller Elektrotechnik GmbH'); await p.fill('#kontakt_name', 'Max Müller'); await p.fill('#kontakt_email', 'max@mueller-elektro.example');
  await p.click('#branche_q'); const nAll = await p.locator('#branche_lb [role=option]:visible').count(); if (nAll !== 8) P(`Branchenliste hat ${nAll} statt 8 Einträgen`);
  await p.fill('#branche_q', 'han'); const nF = await p.locator('#branche_lb [role=option]:visible').count(); if (nF !== 1) P(`Suche „han“ liefert ${nF} Treffer statt 1`);
  await p.fill('#branche_q', 'zzz'); if (!(await p.isVisible('.combo__none'))) P('Hinweis „Keine Treffer“ fehlt');
  await p.fill('#branche_q', 'gast'); await p.keyboard.press('ArrowDown'); await p.keyboard.press('Enter');
  if ((await p.inputValue('#branche_q')) !== 'Gastronomie') P(`Tastatur-Auswahl Gastronomie fehlgeschlagen: ${await p.inputValue('#branche_q')}`);
  if ((await p.getAttribute('#branche_q', 'aria-expanded')) !== 'false') P('Liste nach Auswahl noch offen');
  await p.click('#branche_q'); await p.keyboard.press('Escape'); if ((await p.getAttribute('#branche_q', 'aria-expanded')) !== 'false') P('Escape schließt Liste nicht');
  await p.click('#branche_q'); await p.fill('#branche_q', 'hand'); await p.locator('#branche_lb [role=option]:visible').first().click(); if ((await p.inputValue('#branche_q')) !== 'Handwerk') P('Mausauswahl Handwerk fehlgeschlagen');
  await p.click('#more-company summary'); if (!(await p.isVisible('#kontakt_tel'))) P('„Weitere Angaben“ klappt nicht auf');
  await p.fill('#einzugsgebiet', 'Raum Hamburg'); await p.fill('#website', 'https://mueller-elektro.example');
  await overflow('Schritt 1'); await touch(1); await scrollH(1); await shot(1);
  await p.click('[data-next]');

  // --- Schritt 2 ---
  await p.click('[data-next]'); if (!(await p.isVisible('#leistungen-e'))) P('Validierung Schritt 2 fehlt');
  const leistChips = await p.locator('[data-leist-sugg] .chipbtn').count(); if (!leistChips) P('Keine Leistungsvorschläge (Chips)');
  await p.locator('[data-leist-sugg] .chipbtn').first().click(); if (!(await p.inputValue('#leistungen')).startsWith('- ')) P('Leistungs-Chip fügt nichts ein');
  for (const id of ['#sect-hours', '#sect-faq', '#more-docs']) if (await p.getAttribute(id, 'open') !== null) P('Bereich ' + id + ' ist nicht eingeklappt');
  await p.click('#sect-hours > summary'); await p.selectOption('#h_preset', 'mf-8-16'); if ((await p.inputValue('#h0_from')) !== '08:00') P('Zeiten-Preset wirkt nicht');
  if (!/08:00/.test(await p.textContent('[data-hours-sum]'))) P('Zeiten-Kurzwert in der Kopfzeile fehlt');
  await p.click('#more-hours summary'); await p.fill('#h0_from', '07:30'); if ((await p.inputValue('#h_preset')) !== 'custom') P('Preset springt nicht auf „Individuell“');
  await p.click('#more-hours summary'); await p.click('#sect-hours > summary');
  await p.click('#sect-faq > summary');
  await p.locator('[data-sugg] .chipbtn').first().click(); if ((await p.locator('.faq-row').count()) !== 1) P('FAQ-Vorschlag fügt keine Zeile hinzu');
  if ((await p.textContent('[data-faq-count]')).trim() !== '1') P('FAQ-Zähler in der Kopfzeile fehlt');
  await p.fill('.faq-row [data-a]', 'Meist innerhalb von zwei Werktagen.');
  await p.click('.faq-row > summary'); if ((await p.locator('.faq-row [data-a]').isVisible())) P('FAQ-Akkordeon klappt nicht zu');
  await p.click('#sect-faq > summary');
  await p.click('#more-docs > summary'); await writeFile(`${out}/.preisliste.txt`, 'Anfahrt 39 EUR\nStundensatz 78 EUR'); await p.setInputFiles('#docs', [`${out}/.preisliste.txt`]);
  if (!(await p.isVisible('[data-files] li'))) P('Upload nicht angezeigt');
  if ((await p.textContent('[data-doc-count]')).trim() !== '1') P('Dokument-Zähler in der Kopfzeile fehlt');
  await p.click('#more-docs > summary');
  await shot(2); await overflow('Schritt 2'); await touch(2); await scrollH(2);
  await p.click('[data-next]');

  // --- Schritt 3 ---
  const gr = await p.inputValue('#begruessung'); if (!gr.includes('Müller Elektrotechnik')) P('Begrüßung nicht vorbelegt');
  await p.fill('#begruessung', 'Hallo, hier ist der Assistent von Müller.'); if (!(await p.textContent('[data-preview-host="short"]')).includes('Assistent von Müller')) P('Vorschau nicht live');
  await shot(3); await overflow('Schritt 3'); await touch(3); await scrollH(3);
  await p.click('[data-next]');

  // --- Schritt 4 ---
  if ((await p.locator('input[name=aufgaben]:checked').count()) < 1) P('Keine vorausgewählten Aufgaben');
  if (await p.isVisible('#eskal_ziel')) P('Eskalationsziel ist ohne Bedarf sichtbar');
  await p.selectOption('#eskal', 'weiterleiten'); if (!(await p.isVisible('#eskal_ziel'))) P('Eskalationsziel erscheint nicht bei Weiterleitung');
  await p.click('[data-next]'); if (!(await p.isVisible('#eskal_ziel-e'))) P('Validierung Eskalationsziel fehlt');
  await p.fill('#eskal_ziel', '+49 40 123456'); await shot(4); await overflow('Schritt 4'); await touch(4); await scrollH(4);
  await p.click('[data-next]');

  // --- Schritt 5 ---
  if (!(await p.isVisible('#nummer_wert'))) P('Nummernfeld bei „Weiterleiten“ fehlt');
  await p.selectOption('#nummer', 'neu'); if (await p.isVisible('#nummer_wert')) P('Nummernfeld bei „Neue Nummer“ sollte verborgen sein');
  await p.selectOption('#nummer', 'weiterleitung'); await p.fill('#nummer_wert', '+49 30 123456');
  await p.click('#integr_q'); await p.fill('#integr_q', 'kal'); await p.keyboard.press('Enter'); await p.fill('#integr_q', 'crm'); await p.keyboard.press('Enter');
  if ((await p.locator('[data-chips] .wchip').count()) !== 2) P('Mehrfachauswahl Anbindungen: erwartet 2 Chips');
  await p.click('[data-chips] .wchip button >> nth=1'); if ((await p.locator('[data-chips] .wchip').count()) !== 1) P('Chip entfernen funktioniert nicht');
  await shot(5); await overflow('Schritt 5'); await touch(5); await scrollH(5);
  await p.click('[data-next]');

  // --- Schritt 6 ---
  if (await p.isVisible('[data-next]')) P('„Weiter“ auf letztem Schritt sichtbar');
  await p.click('[data-download]'); if (!(await p.isVisible('#consent-e'))) P('Einwilligung nicht geprüft');
  await p.click('[data-summary] .linklike >> nth=0'); if (!(await p.isVisible('#firma'))) P('„Ändern“ springt nicht zu Schritt 1');
  for (let i = 0; i < 5; i++) await p.click('[data-next]');
  await p.check('input[name=consent]'); if (await p.isVisible('#consent-e')) P('Fehlermeldung bleibt stehen');
  await shot(6); await overflow('Schritt 6'); await touch(6); await scrollH(6);
  const [dl] = await Promise.all([p.waitForEvent('download'), p.click('[data-download]')]);
  const zpath = `${out}/.paket-${tag}.zip`; await dl.saveAs(zpath); const zbuf = await readFile(zpath).then((x) => x.toString('latin1'));
  for (const f of ['konfiguration.json', 'wissensbasis.md', 'begruessung.txt', 'dokumente/.preisliste.txt', 'LIESMICH.txt']) if (!zbuf.includes(f)) P(`ZIP enthält ${f} nicht`);
  if (!zbuf.includes('"schemaVersion": 3') || !zbuf.includes('Raum Hamburg')) P('ZIP-Konfiguration unvollständig (Schema/Einzugsgebiet)');
  met.zip = dl.suggestedFilename();

  // --- Entwurf wiederherstellen ---
  await p.reload({ waitUntil: 'networkidle' });
  if ((await p.inputValue('#firma')) !== 'Müller Elektrotechnik GmbH') P('Entwurf (Firma) nicht wiederhergestellt');
  if ((await p.inputValue('#branche_q')) !== 'Handwerk') P('Entwurf (Branche) nicht wiederhergestellt');
  await p.click('[data-next]'); if ((await p.inputValue('#leistungen')).length < 3 || (await p.locator('.faq-row').count()) !== 1) P('Entwurf (Wissen) nicht wiederhergestellt');
  await p.click('[data-back]'); if ((await p.inputValue('#firma')) !== 'Müller Elektrotechnik GmbH') P('Datenverlust beim Zurückgehen');

  // --- Tastaturbedienung (nur Tastatur durch Schritt 1) ---
  await p.evaluate(() => localStorage.clear()); await p.goto(URL0, { waitUntil: 'networkidle' });
  if (!mobile) {
    await p.focus('#firma'); await p.keyboard.type('Tastatur GmbH'); await p.keyboard.press('Tab');
    await p.keyboard.type('hand'); await p.keyboard.press('ArrowDown'); await p.keyboard.press('Enter'); await p.keyboard.press('Tab');
    await p.keyboard.type('Tina Test'); await p.keyboard.press('Tab'); await p.keyboard.type('tina@test.example'); await p.keyboard.press('Enter');
    if (!(await p.isVisible('#leistungen'))) P('Tastaturflow Schritt 1 → 2 fehlgeschlagen');
    const focusVisible = await p.evaluate(() => { const e = document.activeElement; return e && e !== document.body && getComputedStyle(e).outlineStyle !== 'none'; }); if (!focusVisible) P('Kein sichtbarer Fokus nach Schrittwechsel');
  }

  // --- XSS ---
  await p.evaluate(() => localStorage.clear()); await p.goto(URL0, { waitUntil: 'networkidle' });
  await p.fill('#firma', '<img src=x onerror="window.__xss=1">'); await p.fill('#kontakt_name', '<script>window.__xss=2</script>'); await p.fill('#kontakt_email', 'a@b.de');
  await p.click('#branche_q'); await p.keyboard.type('hand'); await p.keyboard.press('Enter'); await p.click('[data-next]');
  await p.fill('#leistungen', '<svg onload="window.__xss=3">'); await p.evaluate(() => { document.getElementById('sect-faq').open = true; }); await p.click('[data-faq-add]'); await p.fill('.faq-row [data-q]', '<b onmouseover="window.__xss=4">x</b>');
  await p.click('[data-next]'); await p.click('[data-next]'); await p.click('[data-next]'); await p.click('[data-next]'); await p.fill('#nummer_wert', '1'); await p.click('[data-next]').catch(() => {});
  if (await p.evaluate(() => window.__xss)) P('XSS ausgeführt');
  if (await p.evaluate(() => !!document.querySelector('[data-wizard-root] img[src="x"], [data-wizard-root] script, [data-wizard-root] svg[onload], [data-wizard-root] b[onmouseover]'))) P('HTML aus Eingabe im DOM');

  // --- Unterstützungs-Weg ---
  await p.evaluate(() => localStorage.clear()); await p.goto(URL0 + '?weg=telvo', { waitUntil: 'networkidle' });
  if ((await p.locator('.progress__t').textContent()).indexOf('von 2') < 0) P('Unterstützungs-Weg hat nicht 2 Schritte');
  if (/KI-Berater|Geplant/.test(await p.textContent('body'))) P('Wizard enthält verbotene Begriffe');

  // --- Reduced Motion ---
  await p.emulateMedia({ reducedMotion: 'reduce' }); const an = await p.evaluate(() => getComputedStyle(document.querySelector('.step:not([hidden])')).animationName); if (an !== 'none') P(`prefers-reduced-motion ignoriert (animation: ${an})`);

  // --- Performance (frischer Kontext, Kaltstart) ---
  const ctx2 = await b.newContext({ viewport: { width: w, height: h }, isMobile: mobile, hasTouch: mobile }); const p2 = await ctx2.newPage();
  await p2.addInitScript(() => { window.__lcp = 0; new PerformanceObserver((l) => { for (const e of l.getEntries()) window.__lcp = e.startTime; }).observe({ type: 'largest-contentful-paint', buffered: true }); });
  await p2.goto(URL0, { waitUntil: 'load' }); await p2.waitForTimeout(400);
  const perf = await p2.evaluate(() => { const n = performance.getEntriesByType('navigation')[0]; const r = performance.getEntriesByType('resource'); const sum = (f) => Math.round(r.filter(f).reduce((s, x) => s + (x.encodedBodySize || 0), 0) / 1024); return { dcl: Math.round(n.domContentLoadedEventEnd), load: Math.round(n.loadEventEnd), lcp: Math.round(window.__lcp), kbJs: sum((x) => /\.js(\?|$)/.test(x.name)), kbCss: sum((x) => /\.css(\?|$)/.test(x.name)), kbImg: sum((x) => /\.(webp|png|jpg|svg)/.test(x.name)), kbFonts: sum((x) => /\.woff2/.test(x.name)), requests: r.length + 1 }; });
  Object.assign(met, perf); if (perf.load > 2000) P(`Ladezeit ${perf.load} ms > 2000 ms`); if (perf.lcp > 2500) P(`LCP ${perf.lcp} ms > 2500 ms`);
  await ctx2.close();
  if (mobile) { // gedrosselt: ca. „Slow 4G“ (1,6 Mbit/s, 150 ms RTT), Kaltstart
    const ctx3 = await b.newContext({ viewport: { width: w, height: h }, isMobile: true, hasTouch: true }); const p3 = await ctx3.newPage();
    await p3.addInitScript(() => { window.__lcp = 0; new PerformanceObserver((l) => { for (const e of l.getEntries()) window.__lcp = e.startTime; }).observe({ type: 'largest-contentful-paint', buffered: true }); });
    const cdp = await ctx3.newCDPSession(p3); await cdp.send('Network.enable'); await cdp.send('Network.emulateNetworkConditions', { offline: false, latency: 150, downloadThroughput: (1.6 * 1024 * 1024) / 8, uploadThroughput: (750 * 1024) / 8 });
    await p3.goto(URL0, { waitUntil: 'load' }); await p3.waitForTimeout(400);
    const slow = await p3.evaluate(() => ({ loadSlow: Math.round(performance.getEntriesByType('navigation')[0].loadEventEnd), lcpSlow: Math.round(window.__lcp) }));
    Object.assign(met, slow); if (slow.loadSlow > 2000) P(`Ladezeit (Slow 4G) ${slow.loadSlow} ms > 2000 ms`); await ctx3.close();
  }
  await ctx.close(); metrics.push(met);
}
await writeFile(`${out}/metrics.json`, JSON.stringify(metrics, null, 2));
await b.close(); srv.kill();
console.table(metrics);
console.log(problems.length ? `PROBLEME (${problems.length}):\n` + problems.join('\n') : 'Wizard-QA: keine Probleme (6 Viewports)');
process.exit(problems.length ? 1 : 0);
