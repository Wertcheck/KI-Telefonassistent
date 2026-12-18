// QA der interaktiven Hero-Demo: Smartphone, Audio (erzeugtes WAV, kein Anbieter), Rückruf-Dialog gegen den lokalen
// Rückruf-Dienst im Simulationsmodus. Es werden KEINE echten Anrufe ausgelöst.
// Aufruf: node scripts/qa-hero.mjs   (baut dist mit lokalem Endpunkt und stellt am Ende den Normalzustand wieder her)
import { createRequire } from 'node:module'; import { spawn, execFileSync } from 'node:child_process'; import { mkdir } from 'node:fs/promises';
const { chromium } = createRequire(import.meta.url)(process.env.PLAYWRIGHT_PATH || 'playwright');
const out = 'artifacts/qa/telvo/hero'; await mkdir(out, { recursive: true });
const WEB = 4196, API = 8796, ORIGIN = `http://localhost:${WEB}`, ENDPOINT = `http://localhost:${API}`;
const build = (env) => execFileSync('node', ['scripts/build.mjs'], { env: { ...process.env, ...env }, stdio: 'ignore' });
build({ TELVO_CALLBACK_ENDPOINT: ENDPOINT });
const kids = [
  spawn('node', ['scripts/serve.mjs'], { env: { ...process.env, PORT: WEB }, stdio: 'ignore' }),
  spawn('node', ['server/index.mjs'], { env: { ...process.env, PORT: API, TELVO_PROVIDER: 'mock', TELVO_ALLOWED_ORIGINS: ORIGIN, TELVO_LIMIT_IP_PER_HOUR: '200', TELVO_PHONE_COOLDOWN_MIN: '0', TELVO_LIMIT_PHONE_PER_DAY: '50', TELVO_DAILY_CALL_BUDGET: '500', TELVO_MAX_CONCURRENT_CALLS: '100' }, stdio: 'ignore' }),
];
process.on('exit', () => kids.forEach((k) => k.kill()));
await new Promise((r) => setTimeout(r, 900));
const b = await chromium.launch(); const problems = []; const log = [];
const VIEWPORTS = [[320, 640], [360, 800], [390, 844], [412, 915], [768, 1024], [1024, 768], [1280, 800], [1440, 900], [1920, 1080]].filter(([w]) => !process.env.ONLY || process.env.ONLY.split(',').includes(String(w)));
const ok = (c, m, P) => { if (!c) P(m); };

for (const [w, h] of VIEWPORTS) {
  const tag = `${w}x${h}`, touch = w < 768, P = (m) => problems.push(`[${tag}] ${m}`);
  const ctx = await b.newContext({ viewport: { width: w, height: h }, isMobile: touch, hasTouch: touch, deviceScaleFactor: 2 });
  const p = await ctx.newPage();
  p.on('console', (m) => ['error', 'warning'].includes(m.type()) && !/Failed to load resource/.test(m.text()) && P(`console ${m.type()}: ${m.text()}`));
  p.on('pageerror', (e) => P(`pageerror: ${e.message}`));
  const posts = []; p.on('request', (r) => r.method() === 'POST' && r.url().includes('/callback-requests') && posts.push(r.url()));
  await p.addInitScript(() => { window.__audio = 0; const A = window.Audio; window.Audio = function (...a) { window.__audio++; return new A(...a); }; });
  await p.goto(ORIGIN + '/', { waitUntil: 'networkidle' });
  const hero = p.locator('.hero--demo');

  // --- Inhalt und Anordnung ---
  ok((await p.locator('h1').textContent()).replace(/\s+/g, ' ').includes('KI-Telefonassistent: In wenigen Minuten eingerichtet.'), 'Headline', P);
  ok((await p.locator('.hero__badge').innerText()).trim() === 'KI-Telefonassistent' && (await p.locator('.hero__sub').innerText()) === 'Der digitale Telefonassistent für Ihr Unternehmen.', 'Badge/Untertitel', P);
  ok(!(await p.locator('[data-phone-listen]').count()), 'Zusatzbutton „Beispielgespräch anhören“ noch vorhanden', P);
  ok((await p.locator('.hero .bullets li').evaluateAll((l) => l.every((e) => getComputedStyle(e, '::before').maskImage !== 'none' && getComputedStyle(e, '::before').borderRadius === '0px'))), 'Bullets sind keine Pfeile', P);
  const bullets = await p.locator('.hero .bullets li').allInnerTexts();
  ok(JSON.stringify(bullets) === JSON.stringify(['Nimmt Anrufe entgegen.', 'Versteht Ihre Kunden.', 'Erledigt Aufgaben automatisch.']), `Bullets: ${bullets}`, P);
  const ctas = await p.locator('.hero__cta .btn').all(); if (ctas.length !== 2) { P(`erwartet 2 CTAs, gefunden ${ctas.length}`); await ctx.close(); continue; } ok(ctas.length === 2 && (await ctas[0].innerText()).trim() === 'Jetzt selbst einrichten' && (await ctas[1].innerText()).trim() === 'Jetzt Anruf erhalten', 'zwei CTAs', P);
  ok(!(await ctas[0].locator('.btn__icon').count()), 'Primär-CTA enthält ein Icon (soll ohne Icon sein)', P);
  for (const c of ctas) { const r = await c.boundingBox(); ok(r && r.x >= 0 && r.x + r.width <= w + 0.5, `CTA ragt seitlich heraus: ${await c.innerText()}`, P); }
  const lastCta = await ctas[1].boundingBox(); log.push(`${tag}: letzter CTA endet bei y=${Math.round(lastCta.y + lastCta.height)} (Viewport ${h})`);
  if (touch) ok(lastCta.y + lastCta.height <= h, 'mobil: alle CTAs im ersten Bildschirm', P);
  const ov = await p.evaluate(() => document.documentElement.scrollWidth - innerWidth); ok(ov <= 0, `horizontaler Überlauf ${ov}px`, P);
  const pb = await p.locator('[data-phone]').boundingBox(); ok(pb.x >= 0 && pb.x + pb.width <= w + 0.5, 'Smartphone seitlich abgeschnitten', P);
  const heroH = (await hero.boundingBox()).height; log.push(`${tag}: Hero-Höhe ${Math.round(heroH)}px`);
  await p.screenshot({ path: `${out}/${tag}-1-hero.jpg`, type: 'jpeg', quality: 80 });
  await p.locator('[data-phone]').scrollIntoViewIfNeeded(); await p.waitForTimeout(500);
  await p.locator('[data-phone]').screenshot({ path: `${out}/${tag}-2-phone.jpg`, type: 'jpeg', quality: 85 });

  // --- Skript-Modus (keine Aufnahme): ehrlich gekennzeichnet, kein Audio-Objekt ---
  const note = () => p.locator('[data-ph-note]').innerText();
  ok(/keine Aufnahme/.test(await note()), 'Platzhalter nicht gekennzeichnet', P);
  ok(await p.locator('[data-ph-vol]').evaluate((e) => e.closest('label').hidden), 'Lautstärke im Skript-Modus sichtbar', P);
  await p.locator('[data-ph-play]').click(); await p.waitForTimeout(3500);
  ok(await p.locator('.phone').evaluate((e) => e.classList.contains('is-playing')), 'Skript läuft nicht', P);
  ok((await p.locator('[data-ph-time]').innerText()) !== '00:00', 'Zeit läuft nicht', P);
  ok((await p.locator('[data-ph-chat] li').count()) >= 1, 'keine Sprechblasen', P);
  ok((await p.evaluate(() => window.__audio)) === 0, 'Audio-Objekt im Platzhalter-Modus erzeugt', P);
  ok((await p.locator('[data-ph-play]').getAttribute('aria-label')) === 'Beispielgespräch pausieren', 'aria-label Pause', P);
  await p.screenshot({ path: `${out}/${tag}-3-script-playing.jpg`, type: 'jpeg', quality: 80 });
  await p.locator('[data-ph-play]').click(); const tPaused = await p.locator('[data-ph-time]').innerText(); await p.waitForTimeout(1200);
  ok((await p.locator('[data-ph-time]').innerText()) === tPaused, 'Pause hält nicht an', P);
  // Szenario wechseln: alle fünf Branchen
  const picks = await p.locator('[data-ph-pick]').count(); ok(picks >= 5, 'weniger als 5 Branchen', P);
  for (let i = 0; i < picks; i++) { await p.locator('[data-ph-pick]').nth(i).click(); ok((await p.locator('[data-ph-time]').innerText()) === '00:00', 'Szenariowechsel setzt nicht zurück', P); }
  await p.locator('[data-ph-pick]').first().click();

  // --- Audio-Modus: erzeugtes WAV (Test-Signal), nicht als Aufnahme ausgegeben ---
  await p.evaluate(() => {
    const sr = 8000, n = sr * 6, buf = new ArrayBuffer(44 + n * 2), v = new DataView(buf), s = (o, t) => [...t].forEach((c, i) => v.setUint8(o + i, c.charCodeAt(0)));
    s(0, 'RIFF'); v.setUint32(4, 36 + n * 2, true); s(8, 'WAVEfmt '); v.setUint32(16, 16, true); v.setUint16(20, 1, true); v.setUint16(22, 1, true); v.setUint32(24, sr, true); v.setUint32(28, sr * 2, true); v.setUint16(32, 2, true); v.setUint16(34, 16, true); s(36, 'data'); v.setUint32(40, n * 2, true);
    for (let i = 0; i < n; i++) v.setInt16(44 + i * 2, Math.sin(i / 8) * 2000, true);
    document.querySelector('[data-phone]').dataset.audio = URL.createObjectURL(new Blob([buf], { type: 'audio/wav' }));
  });
  await p.locator('[data-ph-pick]').nth(1).click(); await p.waitForTimeout(300);
  ok(/Aufnahme/.test(await note()) && !/keine Aufnahme/.test(await note()), 'Audio-Modus nicht erkannt', P);
  await p.locator('[data-ph-play]').click(); await p.waitForTimeout(1800);
  ok(await p.locator('.phone').evaluate((e) => e.classList.contains('is-playing')), 'Audio spielt nicht', P);
  const t1 = await p.locator('[data-ph-time]').innerText(); ok(t1 !== '00:00', 'Audio-Zeit läuft nicht', P);
  ok(!(await p.locator('[data-ph-seek]').isDisabled()), 'Seek nach Metadaten gesperrt', P);
  await p.locator('[data-ph-seek]').evaluate((e) => { e.value = 800; e.dispatchEvent(new Event('input', { bubbles: true })); }); await p.waitForTimeout(250);
  const t2 = await p.locator('[data-ph-time]').innerText(); ok(t2 >= '00:04', `Seek wirkungslos (${t2})`, P);
  const volHidden = await p.locator('[data-ph-vol]').isHidden(); log.push(`${tag}: Lautstärkeregler ${volHidden ? 'ausgeblendet (Touch)' : 'sichtbar'}`);
  ok(touch === volHidden, 'Lautstärkeregler: Touch ausgeblendet / Desktop sichtbar', P);
  if (!volHidden) { await p.locator('[data-ph-vol]').evaluate((e) => { e.value = 30; e.dispatchEvent(new Event('input', { bubbles: true })); }); }
  await p.locator('[data-ph-play]').click(); await p.waitForTimeout(300);
  ok(!(await p.locator('.phone').evaluate((e) => e.classList.contains('is-playing'))), 'Audio-Pause', P);
  // Tastatur: Fokus auf Play, Leertaste
  await p.locator('[data-ph-play]').focus(); await p.keyboard.press('Space'); await p.waitForTimeout(500);
  ok(await p.locator('.phone').evaluate((e) => e.classList.contains('is-playing')), 'Leertaste startet nicht', P);
  await p.keyboard.press('Space');
  // Autoplay: frischer Seitenaufruf darf nichts abspielen
  const p2 = await ctx.newPage(); await p2.addInitScript(() => { window.__audio = 0; const A = window.Audio; window.Audio = function (...a) { window.__audio++; return new A(...a); }; });
  await p2.goto(ORIGIN + '/', { waitUntil: 'networkidle' }); await p2.waitForTimeout(800);
  ok(!(await p2.locator('.phone').evaluate((e) => e.classList.contains('is-playing'))), 'Autoplay!', P); await p2.close();

  // --- Rückruf-Dialog ---
  await p.evaluate(() => scrollTo(0, 0)); await p.locator('.hero__cta [data-open-callback]').click();
  const dlg = p.locator('#callback-dialog'); ok(await dlg.evaluate((d) => d.open), 'Dialog nicht offen', P);
  ok((await dlg.locator('h2').innerText()) === 'Lassen Sie sich von Telvo anrufen.', 'Dialog-Titel', P);
  ok((await dlg.locator('#cb-lead').innerText()).startsWith('Geben Sie Ihre Telefonnummer ein und erleben Sie Ihren KI-Telefonassistenten'), 'Dialog-Text', P);
  ok(await dlg.evaluate((d) => d.contains(document.activeElement) && document.activeElement.name === 'phone'), 'Fokus nicht im Telefonfeld', P);
  const submit = dlg.locator('[data-cb-submit]'); ok((await submit.innerText()).trim() === 'Jetzt Anruf erhalten', 'CTA-Text', P);
  await p.screenshot({ path: `${out}/${tag}-4-dialog.jpg`, type: 'jpeg', quality: 80 });
  // Validierung ohne Netzwerk
  await submit.click(); ok(posts.length === 0, 'Anfrage trotz leerem Formular', P);
  ok(/Telefonnummer/.test(await dlg.locator('[data-cb-phone-msg]').innerText()), 'Fehler leer', P);
  ok((await dlg.locator('[name=phone]').getAttribute('aria-invalid')) === 'true', 'aria-invalid', P);
  for (const [v, re] of [['123', /kurz|lang|Vorwahl|Nummer/], ['+1 202 555 0100', /Landesvorwahl/], ['+41 79 123 45 67', /nur in Deutschland/], ['0900 1234567', /Sonderrufnummer|Service/], ['abc', /Ziffern/]]) {
    await dlg.locator('[name=phone]').fill(v); await dlg.locator('[name=phone]').blur();
    ok(re.test(await dlg.locator('[data-cb-phone-msg]').innerText()), `Meldung für „${v}“: ${await dlg.locator('[data-cb-phone-msg]').innerText()}`, P);
  }
  await p.screenshot({ path: `${out}/${tag}-5-dialog-error.jpg`, type: 'jpeg', quality: 80 });
  await dlg.locator('[name=phone]').fill('0151 2345' + String(100 + w % 800).padStart(3, '0')); await submit.click();
  ok(posts.length === 0 && /Datenschutz/.test(await dlg.locator('[data-cb-consent-msg]').innerText()), 'Einwilligung erzwungen', P);
  // Netzfehler, 429, 502, 503 → verständliche Meldung, Button wieder aktiv
  await dlg.locator('[name=consent]').check();
  for (const [status, re] of [[429, /Zu viele|später/], [502, /nicht gestartet/], [503, /nicht verfügbar|belegt|ausgeschöpft|später/]]) {
    await p.route('**/api/v1/callback-requests', (r) => r.request().method() === 'POST' ? r.fulfill({ status, contentType: 'application/json', headers: { 'access-control-allow-origin': ORIGIN, 'retry-after': '120' }, body: JSON.stringify({ error: 'x', message: status === 503 ? 'Gerade sind alle Testleitungen belegt.' : 'Zu viele Anfragen. Bitte versuchen Sie es später erneut.' }) }) : r.continue());
    await submit.click(); await p.waitForTimeout(250);
    ok(re.test(await dlg.locator('[data-cb-msg]').innerText()), `Fehlertext ${status}: ${await dlg.locator('[data-cb-msg]').innerText()}`, P);
    ok(!(await submit.isDisabled()), `Button nach ${status} gesperrt`, P); await p.unroute('**/api/v1/callback-requests');
  }
  await p.route('**/api/v1/callback-requests', (r) => r.request().method() === 'POST' ? r.abort('failed') : r.continue());
  await submit.click(); await p.waitForTimeout(250); ok(/Verbindung/.test(await dlg.locator('[data-cb-msg]').innerText()), 'Netzfehlertext', P); await p.unroute('**/api/v1/callback-requests');
  // Erfolg im Simulationsmodus + Doppelklick-Schutz
  const before = posts.length; await dlg.locator('[name=scenario]').selectOption('kanzlei');
  await Promise.all([submit.dblclick({ delay: 0 }).catch(() => {}), p.waitForTimeout(50)]);
  await dlg.locator('[data-cb-done]:not([hidden])').waitFor({ timeout: 5000 });
  ok(posts.length - before === 1, `Doppelklick löste ${posts.length - before} Anfragen aus`, P);
  ok(await dlg.locator('[data-cb-sim]').isVisible(), 'Simulationshinweis fehlt', P);
  const doneTxt = await dlg.locator('[data-cb-done]').innerText();
  ok(/Simulation/.test(doneTxt) && /kein echter Anruf/.test(doneTxt), 'Simulation nicht deutlich', P);
  ok(!/Verbunden[\s\S]*is-now/.test(doneTxt) && !(await dlg.locator('.cb__steps li.is-now', { hasText: 'Verbunden' }).count()), 'Status „Verbunden“ simuliert', P);
  ok(/Wartend/.test(doneTxt), 'Status Wartend', P);
  await p.screenshot({ path: `${out}/${tag}-6-dialog-success.jpg`, type: 'jpeg', quality: 80 });
  ok(await dlg.evaluate((d) => d.scrollWidth <= d.clientWidth + 1), 'Dialog scrollt horizontal', P);
  await p.keyboard.press('Escape'); ok(!(await dlg.evaluate((d) => d.open)), 'Esc schließt nicht', P);

  // Barrierefreiheit (Grundprüfung): Namen für interaktive Elemente im Hero und Dialog
  const unnamed = await p.evaluate(() => [...document.querySelectorAll('.hero button, .hero input, #callback-dialog button, #callback-dialog input, #callback-dialog select')].filter((e) => e.type !== 'hidden' && !e.closest('.cb__hp') && !(e.getAttribute('aria-label') || e.labels?.[0]?.textContent.trim() || e.textContent.trim() || e.getAttribute('aria-labelledby'))).map((e) => e.outerHTML.slice(0, 60)));
  ok(!unnamed.length, `ohne Namen: ${unnamed}`, P);
  await ctx.close();
}

// Ohne Endpunkt: Funktion sichtbar, aber deaktiviert und ehrlich
build({ TELVO_CALLBACK_ENDPOINT: '' });
{ const ctx = await b.newContext({ viewport: { width: 390, height: 844 } }); const p = await ctx.newPage(); await p.goto(ORIGIN + '/', { waitUntil: 'networkidle' });
  await p.locator('.hero__cta [data-open-callback]').click();
  const d = p.locator('#callback-dialog');
  if (!(await d.locator('[data-cb-unavailable]').isVisible())) problems.push('Ohne Endpunkt: kein Hinweis'); if (!(await d.locator('[data-cb-submit]').isDisabled())) problems.push('Ohne Endpunkt: Senden aktiv');
  await p.screenshot({ path: `${out}/390x844-7-dialog-unavailable.jpg`, type: 'jpeg', quality: 80 }); await ctx.close(); }
await b.close(); build({});
console.log(log.join('\n')); console.log(problems.length ? 'PROBLEME:\n' + problems.join('\n') : 'Hero-QA: alles in Ordnung'); process.exit(problems.length ? 1 : 0);
