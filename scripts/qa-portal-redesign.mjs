// Visual-QA „Redesign“: erzeugt die Screenshot-Serie des Kundenportals in denselben Zuschnitten wie die Vorher-Serie
// (artifacts/qa/telvo/redesign/vorher/portal/NN-name-{mobile,tablet,desktop}.png): mobil 390x844 (Touch), Tablet 768x1024, Desktop 1440x900.
// Seiten als Vollbild (ganze Dokumenthöhe), Dialoge/Blatt/Widget als Ausschnitt. Mit --audit je Ansicht: horizontaler Überlauf, Touch-Ziele < 44 px, Kontrast.
// Voraussetzung (nur lokal): Dev-API :8787 (TELVO_ASSIST_PROVIDER=fake), Portal statisch :4173/portal/. Aufruf: node scripts/qa-portal-redesign.mjs
import { writeFileSync, mkdirSync } from 'node:fs';
import { start, sleep, BASE, API, totpAt, outbox, PW, mkModel } from './qa-cdp-lib.mjs';
const OUT = (process.env.SHOTS || 'artifacts/qa/telvo/redesign/nachher/portal/').replace(/\\/g, '/'); mkdirSync(OUT, { recursive: true });
const VPS = [['mobile', 390, 844, true], ['tablet', 768, 1024, false], ['desktop', 1440, 900, false]];
const b = await start(9500 + Math.floor(Math.random() * 40));
let pass = 0, fail = 0; const audits = [];
const ok = (c, n, x = '') => { c ? pass++ : fail++; console.log(`${c ? 'ok  ' : 'FAIL'} ${n} ${x}`); };
const vp = async (w, h, touch) => { await b.send('Emulation.setDeviceMetricsOverride', { width: w, height: h, deviceScaleFactor: 1, mobile: !!touch }); await b.send('Emulation.setTouchEmulationEnabled', { enabled: !!touch }); await sleep(250); };
const write = (name, data) => writeFileSync(`${OUT}${name}.png`, Buffer.from(data, 'base64'));
async function snapAll(name, { full = true, only, audit = true } = {}) {
  for (const [vn, w, h, touch] of VPS) {
    if (only && !only.includes(vn)) continue;
    await vp(w, h, touch);
    if (full) { const H = await b.ev('Math.max(document.documentElement.scrollHeight, innerHeight)'); await b.ev('window.scrollTo(0,0)'); const r = await b.send('Page.captureScreenshot', { format: 'png', captureBeyondViewport: true, clip: { x: 0, y: 0, width: w, height: H, scale: 1 } }); write(`${name}-${vn}`, r.result.data); }
    else { const r = await b.send('Page.captureScreenshot', { format: 'png' }); write(`${name}-${vn}`, r.result.data); }
    if (audit) { const a = await b.audit(); audits.push([name, vn, a]); ok(a.hs <= 0 && !a.small.length && !a.contrast.length, `${name} ${vn}: Überlauf/Touch/Kontrast`, `hs=${a.hs} small=${a.small.length} kontrast=${a.contrast.length}${a.small.length ? ' ' + JSON.stringify(a.small.slice(0, 2)) : ''}${a.contrast.length ? ' ' + JSON.stringify(a.contrast.slice(0, 2)) : ''}`); }
  }
  await vp(1440, 900, false);
}
const email = `redesign-${Date.now()}@example.test`;
try {
  await vp(1440, 900, false); await b.fresh(); await b.go('#/login'); await b.has('Anmelden'); await sleep(400);
  await snapAll('01-login'); await b.go('#/forgot'); await b.has('Passwort vergessen'); await snapAll('01b-passwort-vergessen');
  await b.go('#/register'); await b.has('Konto anlegen'); await snapAll('02-registrierung');
  const ho = await (await fetch(`${API}/onboarding/handover`, { method: 'POST', headers: { 'content-type': 'application/json', origin: new URL(BASE).origin }, body: JSON.stringify({ model: mkModel(email) }) })).json();
  await b.fresh(); await b.go(`#/register?handover=${ho.token}`); await b.has('Konto anlegen');
  await b.fill('E-Mail-Adresse', email); await b.fill('Passwort', PW); await b.fill('Ihr Name', 'Uta Test'); await b.fill('Firma', 'UX Heizung GmbH'); await b.ev(`document.getElementById('terms').click()`); await b.ev(`__q.B('Konto anlegen').click()`);
  await b.has('Bitte prüfen Sie Ihr Postfach'); const m = await outbox(email); const tok = /token=([\w-]+)/.exec(m.find((x) => /token=/.test(x.body_text)).body_text)[1];
  await b.ev(`location.hash='#/verify?token=${tok}'`); await b.has('bestätigt'); await b.go('#/login'); await b.has('Anmelden'); await b.fill('E-Mail-Adresse', email); await b.fill('Passwort', PW); await b.ev(`__q.B('Anmelden').click()`);
  await b.wait(`location.hash==='#/mfa'`); await b.wait(`document.querySelector('.secret')`); await sleep(300); await snapAll('03-2fa-einrichtung');
  const secret = (await b.ev(`document.querySelector('.secret').textContent`)).replace(/\s/g, '');
  await b.fill('6-stelliger Code', totpAt(secret, Math.floor(Date.now() / 30000))); await b.ev(`__q.B('Code bestätigen und aktivieren').click()`); await b.has('Recovery-Codes'); await sleep(300); await snapAll('03b-recovery-codes');
  await b.ev(`__q.L('Ich habe die Recovery-Codes gesichert').click()`); await b.ev(`[...document.querySelectorAll('button')].find((x) => x.textContent === 'Weiter').click()`); await b.wait(`location.hash==='#/'`);
  await b.has('Einrichtung Ihres Assistenten'); await sleep(700); await snapAll('04-uebersicht');
  await b.go('#/einrichtung'); await b.has('Aktueller Stand'); await sleep(500); await snapAll('05-einrichtung-cockpit');
  await b.go('#/assistant'); await b.wait("document.getElementById('sec-unternehmen')"); await sleep(700); await snapAll('06-assistent-konfiguration');
  await b.ev(`document.querySelectorAll('details.sect').forEach((d) => { d.open = true; })`); await snapAll('06b-assistent-alle-abschnitte-offen', { audit: false });
  await b.go('#/assistant'); await sleep(600); await b.ev(`__q.B('Veröffentlichen').click()`); await sleep(500); await snapAll('16-assistent-veroeffentlichen', { audit: false });
  await b.go('#/plan'); await b.has('Business'); await sleep(500); await snapAll('07-tarif');
  await b.go('#/telephony'); await b.has('Voraussetzungen'); await sleep(500); await snapAll('08-telefonie');
  await b.go('#/calls'); await b.has('Anrufliste'); await sleep(600); await snapAll('09-anrufe-leer');
  await b.go('#/team'); await b.has('Person einladen'); await sleep(500); await snapAll('10-team');
  await b.fill('E-Mail-Adresse der Person', 'kollegin@example.test'); await snapAll('15-team-einladen', { audit: false });
  await b.go('#/account'); await b.has('Aktive Sitzungen'); await sleep(700); await snapAll('11-konto-sicherheit');
  await b.fill('Passwort zur Bestätigung', PW); await b.ev(`__q.B('Löschung beantragen').click()`); await b.wait(`document.querySelector('dialog[open]')`); await sleep(500); await snapAll('14-konto-loeschen-dialog', { full: false, audit: false });
  await b.ev(`[...document.querySelectorAll('dialog button')].find((x) => x.textContent === 'Abbrechen')?.click()`); await sleep(300);
  // Mehr-Menü (nur mobil)
  await vp(390, 844, true); await b.go('#/'); await b.has('Einrichtung Ihres Assistenten'); await sleep(500); await b.ev(`__q.B('Mehr').click()`); await b.wait(`document.querySelector('dialog.sheet[open]')`); await sleep(500);
  { const r = await b.send('Page.captureScreenshot', { format: 'png' }); write('13-mehr-menue-mobile', r.result.data); } await b.ev(`document.querySelector('dialog.sheet')?.close()`);
  // Telvo Assist im Portal
  const ask = async (q) => { await b.ev(`(() => { const t = document.querySelector('.tva-input'); Object.getOwnPropertyDescriptor(HTMLTextAreaElement.prototype, 'value').set.call(t, ${JSON.stringify(q)}); t.dispatchEvent(new Event('input', { bubbles: true })); document.querySelector('.tva-send').click(); })()`); await sleep(400); await b.wait(`!document.querySelector('.tva-send--stop')`, 20000); await sleep(400); };
  for (const [vn, w, h, touch] of VPS) {
    await vp(w, h, touch); await b.go('#/assistant'); await b.wait("document.getElementById('sec-unternehmen')"); await sleep(600);
    await b.ev(`document.querySelector('.tva-fab')?.click()`); await sleep(600); { const r = await b.send('Page.captureScreenshot', { format: 'png' }); write(`12a-assist-offen-${vn}`, r.result.data); }
    await ask('Bitte einen Vorschlag für die Begrüßung erstellen.'); await b.wait(`document.querySelector('.tva-card')`, 20000); await sleep(400);
    await b.ev(`document.querySelector('.tva-card')?.scrollIntoView({ block: 'center' })`); await sleep(300); { const r = await b.send('Page.captureScreenshot', { format: 'png' }); write(`12b-assist-vorschlag-${vn}`, r.result.data); }
    await b.ev(`[...document.querySelectorAll('.tva-card button')].find((x) => x.textContent === 'Übernehmen')?.click()`); await sleep(500); await b.ev(`document.querySelector('.tva-confirm')?.scrollIntoView({ block: 'center' })`); await sleep(300); { const r = await b.send('Page.captureScreenshot', { format: 'png' }); write(`12c-assist-bestaetigung-${vn}`, r.result.data); }
    await b.ev(`document.querySelector('.tva-hbtn--ic')?.click()`); await sleep(300);
  }
  const real = b.errors.filter((e) => !/401 \(Unauthorized\).*\/me/.test(e)); ok(!real.length, 'Keine Konsolenfehler (erwartetes 401 von /me vor dem Login ausgenommen)', real.slice(0, 3).join(' | '));
} catch (e) { fail++; console.log('FEHLER', e.message); }
writeFileSync(`${OUT}audit.json`, JSON.stringify(audits.map(([n, v, a]) => ({ n, v, hs: a.hs, small: a.small.length, kontrast: a.contrast.length })), null, 1));
console.log(`\nErgebnis: ${pass} bestanden, ${fail} fehlgeschlagen.`); b.close(); process.exit(fail ? 1 : 0);
