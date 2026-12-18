// Testet den Einrichtungsassistenten end-to-end: Eingabe, Validierung, Upload, Paket-Download (ZIP).
import { createRequire } from 'node:module'; import { spawn } from 'node:child_process'; import { writeFile, mkdir } from 'node:fs/promises';
const { chromium } = createRequire(import.meta.url)(process.env.PLAYWRIGHT_PATH || 'playwright');
const out = 'artifacts/qa/telvo'; await mkdir(out, { recursive: true });
const srv = spawn('node', ['scripts/serve.mjs'], { env: { ...process.env, PORT: 4194 }, stdio: 'ignore' }); await new Promise((r) => setTimeout(r, 700));
const b = await chromium.launch(); const problems = [];
for (const [w, h, tag] of [[1440, 900, 'd'], [390, 844, 'm']]) {
  const ctx = await b.newContext({ viewport: { width: w, height: h }, acceptDownloads: true }); const p = await ctx.newPage();
  p.on('console', (m) => ['error', 'warning'].includes(m.type()) && problems.push(`[${tag}] console: ${m.text()}`)); p.on('pageerror', (e) => problems.push(`[${tag}] pageerror: ${e.message}`));
  await p.goto('http://localhost:4194/einrichtung.html', { waitUntil: 'networkidle' });
  // Validierung: leeres Formular darf nicht weiter
  await p.click('[data-next]'); if (!(await p.isVisible('#firma-e'))) problems.push(`[${tag}] Validierung Schritt 1 fehlt`);
  await p.screenshot({ path: `${out}/16-einrichtung-1-${tag}.png`, fullPage: true });
  await p.fill('#firma', 'Müller Elektrotechnik GmbH'); await p.check('input[name=branche][value=handwerk]', { force: true }); await p.fill('#kontakt_name', 'Max Müller'); await p.fill('#kontakt_email', 'max@mueller-elektro.example'); await p.click('[data-next]');
  await p.click('[data-next]'); if (!(await p.isVisible('#leistungen-e'))) problems.push(`[${tag}] Validierung Schritt 2 fehlt`);
  await p.fill('#leistungen', 'Elektroinstallation, Smart Home, E-Check.\nKein Notdienst am Wochenende.');
  await p.click('[data-sugg] button >> nth=0'); await p.fill('.faq-row [data-a]', 'Meist innerhalb von zwei Werktagen.');
  await writeFile('/tmp/preisliste.txt', 'Anfahrt 39 EUR\nStundensatz 78 EUR'); await p.setInputFiles('#docs', ['/tmp/preisliste.txt']);
  if (!(await p.isVisible('[data-files] li'))) problems.push(`[${tag}] Upload nicht angezeigt`);
  await p.screenshot({ path: `${out}/16-einrichtung-2-${tag}.png`, fullPage: true });
  await p.click('[data-next]'); const gr = await p.inputValue('#begruessung'); if (!gr.includes('Müller Elektrotechnik')) problems.push(`[${tag}] Begrüßung nicht vorbelegt`);
  if (!(await p.isVisible('[data-preview-host="short"] *'))) problems.push(`[${tag}] Vorschau Schritt 3 leer`);
  await p.fill('#begruessung', 'Hallo, hier ist der Assistent von Müller.'); if (!(await p.textContent('[data-preview-host="short"]')).includes('hier ist der Assistent von Müller')) problems.push(`[${tag}] Vorschau aktualisiert sich nicht live`);
  await p.click('[data-next]'); await p.click('[data-next]'); await p.fill('#nummer_wert', '+49 30 123456'); await p.click('[data-next]');
  await p.click('[data-download]'); if (!(await p.isVisible('#consent-e'))) problems.push(`[${tag}] Einwilligung nicht geprüft`);
  if (await p.isVisible('[data-next]')) problems.push(`[${tag}] "Weiter" auf letztem Schritt sichtbar`);
  await p.check('input[name=consent]'); if (await p.isVisible('#consent-e')) problems.push(`[${tag}] Fehlermeldung bleibt stehen`);
  await p.screenshot({ path: `${out}/16-einrichtung-5-${tag}.png`, fullPage: true });
  const [dl] = await Promise.all([p.waitForEvent('download'), p.click('[data-download]')]);
  const path = `/tmp/paket-${tag}.zip`; await dl.saveAs(path); console.log(tag, dl.suggestedFilename());
  await p.reload({ waitUntil: 'networkidle' }); if ((await p.inputValue('#firma')) !== 'Müller Elektrotechnik GmbH') problems.push(`[${tag}] Entwurf nicht wiederhergestellt`);
  const ov = await p.evaluate(() => document.documentElement.scrollWidth - document.documentElement.clientWidth); if (ov > 0) problems.push(`[${tag}] horizontaler Overflow ${ov}`);
  // XSS: Eingaben dürfen nie als HTML ausgeführt werden
  await p.evaluate(() => localStorage.clear()); await p.goto('http://localhost:4194/einrichtung.html', { waitUntil: 'networkidle' });
  await p.fill('#firma', '<img src=x onerror="window.__xss=1">'); await p.check('input[name=branche][value=handwerk]', { force: true });
  await p.fill('#kontakt_name', '<script>window.__xss=2</script>'); await p.fill('#kontakt_email', 'a@b.de'); await p.click('[data-next]');
  await p.fill('#leistungen', '<svg onload="window.__xss=3">'); await p.click('[data-next]'); await p.click('[data-next]');
  if (await p.evaluate(() => window.__xss)) problems.push(`[${tag}] XSS ausgeführt`);
  if (await p.evaluate(() => !!document.querySelector('[data-wizard-root] img[src="x"], [data-wizard-root] script, [data-wizard-root] svg[onload]'))) problems.push(`[${tag}] HTML aus Eingabe im DOM`);
  // Telvo-Modus: nur Schritte 1 und 6
  await p.evaluate(() => localStorage.clear()); await p.goto('http://localhost:4194/einrichtung.html?weg=telvo', { waitUntil: 'networkidle' });
  if ((await p.locator('[data-stepper] li:visible').count()) > 2) problems.push(`[${tag}] Telvo-Modus zeigt mehr als 2 Schritte`);
  if (/KI-Berater|Geplant/.test(await p.textContent('body'))) problems.push(`[${tag}] Wizard enthält verbotene Begriffe`);
  await ctx.close();
}
await b.close(); srv.kill();
console.log(problems.length ? 'PROBLEME:\n' + problems.join('\n') : 'Wizard-QA: keine Probleme');
