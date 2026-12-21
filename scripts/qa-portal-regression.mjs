import { spawn } from 'node:child_process';
import { mkdirSync, mkdtempSync, writeFileSync } from 'node:fs'; import { tmpdir } from 'node:os'; import { join } from 'node:path';
import { totpAt } from '../server/core/security.mjs';
import { contrastFn } from './qa-contrast-fn.mjs';
import cp from 'node:child_process';
/* Optional: lokale Dev-Datenbank für synthetische Anrufe. QA_PSQL = Befehl|Argumente|…|-c (SQL wird angehängt), z. B. wsl|--|psql|-h|/tmp/telvo-pgtest|-p|5499|-U|postgres|-d|telvo_dev_calls|-At|-c. Ohne Variable: nur Leerzustände werden geprüft. */
const psql = (sql) => { const pre = process.env.QA_PSQL; if (!pre) return null; const [c, ...a] = pre.split('|'); return cp.execFileSync(c, [...a, sql], { encoding: 'utf8' }); };
const CHROME = process.env.CHROME || 'C:/Program Files/Google/Chrome/Application/chrome.exe', PORT = Number(process.env.CDP_PORT) || 9355;
const BASE = process.env.PORTAL_BASE || 'http://localhost:4173/portal/', API = process.env.API_BASE || 'http://localhost:8787/api/v1';
const SHOTS = (process.env.SHOTS || 'artifacts/qa/telvo/portal-regression/'); mkdirSync(SHOTS, { recursive: true });
const VIEWPORTS = process.env.VPS ? JSON.parse(process.env.VPS) : [[360, 740], [390, 844], [768, 1024], [1280, 800]];
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const prof = mkdtempSync(join(tmpdir(), 'telvo-pqa-'));
const ch = spawn(CHROME, ['--headless=new', `--remote-debugging-port=${PORT}`, `--user-data-dir=${prof}`, '--no-first-run', '--disable-gpu', 'about:blank'], { stdio: 'ignore' });
let targets; for (let i = 0; i < 50; i++) { try { targets = await (await fetch(`http://127.0.0.1:${PORT}/json`)).json(); if (targets.length) break; } catch {} await sleep(200); }
const page = targets.find((t) => t.type === 'page'); const ws = new WebSocket(page.webSocketDebuggerUrl);
await new Promise((r) => ws.addEventListener('open', r));
let id = 0; const pend = new Map(); let errors = [];
ws.addEventListener('message', (e) => { const m = JSON.parse(e.data); if (m.id && pend.has(m.id)) { pend.get(m.id)(m); pend.delete(m.id); }
  if (m.method === 'Runtime.exceptionThrown') errors.push('exception: ' + (m.params.exceptionDetails.exception?.description || m.params.exceptionDetails.text));
  if (m.method === 'Runtime.consoleAPICalled' && ['error', 'warning'].includes(m.params.type)) errors.push('console.' + m.params.type + ': ' + m.params.args.map((a) => a.value ?? a.description).join(' '));
  if (m.method === 'Log.entryAdded' && m.params.entry.level === 'error') errors.push('log: ' + m.params.entry.text + ' ' + (m.params.entry.url || '')); });
const send = (method, params = {}) => new Promise((r) => { const i = ++id; pend.set(i, r); ws.send(JSON.stringify({ id: i, method, params })); });
const ev = async (expr) => { const r = await send('Runtime.evaluate', { expression: expr, awaitPromise: true, returnByValue: true }); if (r.result.exceptionDetails) throw new Error((r.result.exceptionDetails.exception?.description || 'eval') + '\n' + expr.slice(0, 200)); return r.result.result.value; };
await send('Runtime.enable'); await send('Page.enable'); await send('Network.enable'); await send('Log.enable');
await send('Page.addScriptToEvaluateOnNewDocument', { source: `(() => {
  const vis = (e) => !!(e.offsetWidth || e.offsetHeight || e.getClientRects().length);
  window.__q = {
    L: (t) => { document.querySelectorAll('details.sect:not([open])').forEach((d) => { d.open = true; }); const l = [...document.querySelectorAll('label,legend')].filter(vis).find((x) => x.textContent.trim().startsWith(t)); if (!l) return null; return l.htmlFor ? document.getElementById(l.htmlFor) : l.querySelector('input,select,textarea') || l.parentElement.querySelector('input,select,textarea'); },
    B: (t, scope) => (document.querySelectorAll('details.sect:not([open])').forEach((d) => { d.open = true; }), [...(scope || document).querySelectorAll('button,a.btn,a.chip,a')].filter(vis).find((x) => x.textContent.trim() === t || x.getAttribute('aria-label') === t) || null),
    set: (el, v) => { const p = el.tagName === 'TEXTAREA' ? HTMLTextAreaElement.prototype : el.tagName === 'SELECT' ? HTMLSelectElement.prototype : HTMLInputElement.prototype; Object.getOwnPropertyDescriptor(p, 'value').set.call(el, v); el.dispatchEvent(new Event('input', { bubbles: true })); el.dispatchEvent(new Event('change', { bubbles: true })); },
    txt: () => { document.querySelectorAll('details.sect:not([open])').forEach((d) => { d.open = true; }); return document.body.innerText; },
    vis };
})()` });
let pass = 0, fail = 0; const fails = []; const ok = (c, n, extra = '') => { c ? pass++ : (fail++, fails.push(n)); console.log(`${c ? 'ok  ' : 'FAIL'} ${n} ${extra}`); };
const wait = async (expr, ms = 8000) => { const t = Date.now(); while (Date.now() - t < ms) { try { if (await ev(expr)) return true; } catch {} await sleep(120); } return false; };
const txt = () => ev('__q.txt()');
const has = async (s, ms = 6000) => wait(`__q.txt().includes(${JSON.stringify(s)})`, ms);
const fill = async (label, v) => { const r = await ev(`(() => { const e = __q.L(${JSON.stringify(label)}); if (!e) return false; __q.set(e, ${JSON.stringify(v)}); return true; })()`); if (!r) throw new Error('Feld nicht gefunden: ' + label); };
const click = async (label, scope) => { const r = await ev(`(() => { const e = __q.B(${JSON.stringify(label)}${scope ? ', document.querySelector(' + JSON.stringify(scope) + ')' : ''}); if (!e) return false; e.click(); return true; })()`); if (!r) throw new Error('Button nicht gefunden: ' + label); await sleep(150); };
const go = async (hash) => { await ev(`location.hash = ${JSON.stringify(hash)}`); await sleep(400); };
const outboxToken = async (to) => { for (let i = 0; i < 20; i++) { const r = await (await fetch(`${API}/dev/outbox?to=${encodeURIComponent(to)}`)).json(); const m = r.mails.find((x) => /token=/.test(x.body_text || '')); if (m) return /token=([\w-]+)/.exec(m.body_text)[1]; await sleep(250); } throw new Error('keine Mail für ' + to); };
const lastMailToken = async (to, tpl) => { const r = await (await fetch(`${API}/dev/outbox?to=${encodeURIComponent(to)}`)).json(); const m = r.mails.find((x) => x.template === tpl); return /token=([\w-]+)/.exec(m.body_text)[1]; };
const hscroll = () => ev('document.documentElement.scrollWidth - innerWidth');
const targets44 = () => ev(`(() => { const bad = []; for (const e of document.querySelectorAll('button,.btn,.tab,.navlink,.chip,input:not([type=checkbox]):not([type=radio]),select,textarea,summary,.choice')) { if (!__q.vis(e) || e.closest('[hidden]')) continue; const r = e.getBoundingClientRect(); if (r.height < 43.5 || (r.width < 43.5 && !e.matches('input'))) bad.push((e.tagName + '.' + e.className + ' "' + (e.textContent||e.name||'').trim().slice(0,25) + '" ' + Math.round(r.width) + 'x' + Math.round(r.height))); } return bad; })()`);
const contrast = () => ev(`(${contrastFn})()`);
const audit = async (vw, name) => {
  const hs = await hscroll(); ok(hs <= 0, `[${vw}] ${name}: kein horizontales Scrollen`, `(Überstand ${hs}px)`);
  const junk = /(^|\n)\s*(false|null|undefined)\s*(\n|$)/.test(await txt()); ok(!junk, `[${vw}] ${name}: kein „false/null/undefined“-Text`);
  const bad = await targets44(); ok(bad.length === 0, `[${vw}] ${name}: Touch-Ziele ≥44px`, bad.slice(0, 4).join('; '));
  const c = await contrast(); ok(c.length === 0, `[${vw}] ${name}: Kontrast AA`, c.slice(0, 3).join('; '));
};
const shot = async (n) => { const r = await send('Page.captureScreenshot', { format: 'png' }); writeFileSync(SHOTS + n + '.png', Buffer.from(r.result.data, 'base64')); };

async function flow(vw, vh, idx) {
  console.log(`\n===== Viewport ${vw}x${vh} =====`);
  const email = `portal-qa-${Date.now()}-${idx}@example.test`, pw = 'Telvo-QA-Passwort-9!';
  await send('Emulation.setDeviceMetricsOverride', { width: vw, height: vh, deviceScaleFactor: 1, mobile: vw < 700 });
  await send('Network.clearBrowserCookies');
  await send('Page.navigate', { url: BASE }); await sleep(1200);
  await ev(`localStorage.clear()`);
  await send('Page.navigate', { url: BASE }); await sleep(1200);
  ok((await ev('location.hash')) === '#/login', `[${vw}] Start ohne Sitzung → #/login`);
  await audit(vw, 'Login');
  for (let i = 0; i < 3; i++) { await send('Input.dispatchKeyEvent', { type: 'keyDown', key: 'Tab', code: 'Tab' }); await send('Input.dispatchKeyEvent', { type: 'keyUp', key: 'Tab', code: 'Tab' }); }
  ok(await ev(`(() => { const e = document.activeElement; const s = getComputedStyle(e); return e !== document.body && e.matches(':focus-visible') && parseFloat(s.outlineWidth) >= 2 && s.outlineStyle !== 'none'; })()`), `[${vw}] Tastatur: Tab erreicht Element mit sichtbarem Fokusring`);
  await ev(`(() => { const m = TelvoModel.normalize({ unternehmen: { name: 'QA Handwerk GmbH', branche: 'handwerk', ansprechpartner: 'Quentin Test', email: ${JSON.stringify(email)} }, leistungen: 'Heizungswartung und Notdienst', verhalten: { begruessung: 'Guten Tag, QA Handwerk, was kann ich tun?', aufgaben: ['anliegen','termine'], eskalation: { modus: 'rueckruf', ziel: '' } }, rufnummer: { variante: 'weiterleitung', bestehendeNummer: '+49 511 000000' } }); localStorage.setItem('telvo-einrichtung-v2', JSON.stringify({ modell: m })); return true; })()`);
  await go('#/register'); await has('Konto anlegen');
  ok(await ev(`__q.L('Firma').value === 'QA Handwerk GmbH'`), `[${vw}] Wizard-Entwurf: Firma vorbelegt`);
  ok(await has('aus dem Einrichtungsassistenten'), `[${vw}] Hinweis zur Entwurfsübernahme`);
  await audit(vw, 'Registrierung'); await shot(`${vw}-register`);
  await fill('E-Mail-Adresse', ''); await fill('Ihr Name', ''); await fill('Firma', ''); await ev(`__q.B('Konto anlegen').click()`); await sleep(300);
  const t = await txt();
  ok(t.includes('Bitte geben Sie eine gültige E-Mail-Adresse an') && t.includes('Das Passwort braucht mindestens 10 Zeichen') && t.includes('Bitte stimmen Sie den AGB'), `[${vw}] Registrierung: Feldfehler bei leerem Absenden`);
  ok(await ev(`(() => { const e = __q.L('E-Mail-Adresse'); const eid = e.getAttribute('aria-describedby').split(' ').pop(); return e.getAttribute('aria-invalid') === 'true' && document.getElementById(eid).textContent.length > 0 && document.getElementById(eid).getAttribute('aria-live') === 'polite'; })()`), `[${vw}] Fehler: aria-invalid + aria-describedby + aria-live`);
  ok(await ev(`document.getElementById('mk').checked === false`), `[${vw}] Marketing-Checkbox standardmäßig nicht angekreuzt`);
  await fill('E-Mail-Adresse', email); await fill('Ihr Name', 'Quentin'); await fill('Firma', 'QA Handwerk GmbH'); await fill('Passwort', 'kurz'); await ev(`document.getElementById('terms').click()`);
  await ev(`__q.B('Konto anlegen').click()`); await sleep(300);
  ok((await txt()).includes('mindestens 10 Zeichen'), `[${vw}] Kurzes Passwort wird abgewiesen`);
  await fill('Passwort', pw); await ev(`__q.B('Konto anlegen').click()`);
  ok(await has('Bitte prüfen Sie Ihr Postfach'), `[${vw}] Registrierung → „E-Mail prüfen“`);
  ok((await ev(`localStorage.getItem('telvo-einrichtung-v2')`)) === null, `[${vw}] Entwurf erst nach 202 gelöscht`);
  await audit(vw, 'E-Mail prüfen');
  const vt = await outboxToken(email);
  await ev(`location.hash = '#/verify?token=${vt}'`); await has('Ihre E-Mail-Adresse ist bestätigt');
  ok(!(await ev('location.href')).includes('token='), `[${vw}] Token nach Verify aus der URL entfernt`);
  ok(await has('Ihre E-Mail-Adresse ist bestätigt'), `[${vw}] Verify erfolgreich`);
  await ev(`location.hash = '#/verify?token=${vt}'`); ok(await has('ungültig oder abgelaufen'), `[${vw}] Verify-Token ist nur einmal nutzbar`);
  await go('#/login'); await has('Anmelden'); await fill('E-Mail-Adresse', email); await fill('Passwort', 'falsches-Passwort-1'); await ev(`__q.B('Anmelden').click()`);
  ok(await has('stimmen nicht'), `[${vw}] Falsches Passwort → verständliche Meldung`);
  await fill('Passwort', pw); await ev(`__q.B('Anmelden').click()`);
  ok(await wait(`location.hash === '#/mfa'`), `[${vw}] Owner ohne MFA → #/mfa`);
  await has('Zwei-Faktor-Anmeldung einrichten'); await wait(`document.querySelector('.secret')`);
  await go('#/assistant'); ok(await wait(`location.hash === '#/mfa'`), `[${vw}] Gesperrte Bereiche leiten auf MFA um`);
  await audit(vw, 'MFA-Einrichtung'); await shot(`${vw}-mfa`);
  const secret = (await ev(`document.querySelector('.secret').textContent`)).replace(/\s/g, '');
  ok(/^[A-Z2-7]{32}$/.test(secret), `[${vw}] Secret als Text angezeigt (Base32)`, `${secret.length} Zeichen`);
  ok((await ev(`document.querySelector('.secret--uri').textContent`)).startsWith('otpauth://totp/'), `[${vw}] otpauth-URI vorhanden`);
  ok(!(await ev(`JSON.stringify([localStorage, sessionStorage])`)).includes(secret), `[${vw}] Secret nicht in Web-Storage`);
  await fill('6-stelliger Code', '000000'); await ev(`__q.B('Code bestätigen und aktivieren').click()`); ok(await has('Der Code stimmt nicht'), `[${vw}] Falscher TOTP-Code → Fehler am Feld`);
  await fill('6-stelliger Code', totpAt(secret, Math.floor(Date.now() / 30000))); await ev(`__q.B('Code bestätigen und aktivieren').click()`);
  ok(await has('Ihre Recovery-Codes'), `[${vw}] MFA aktiviert, Recovery-Codes angezeigt`);
  const codes = await ev(`[...document.querySelectorAll('.codes code')].map((c) => c.textContent)`); ok(codes.length === 8 && codes.every((c) => /^[0-9a-f]{4}(-[0-9a-f]{4}){3}$/.test(c)), `[${vw}] 8 Recovery-Codes im erwarteten Format`);
  ok(await ev(`[...document.querySelectorAll('button')].find((b) => b.textContent === 'Weiter').disabled`), `[${vw}] „Weiter“ gesperrt bis Bestätigung`);
  await shot(`${vw}-recovery`); await audit(vw, 'Recovery-Codes');
  await ev(`__q.L('Ich habe die Recovery-Codes gesichert').click()`); await ev(`[...document.querySelectorAll('button')].find((b) => b.textContent === 'Weiter').click()`);
  ok(await wait(`location.hash === '#/'`) && await has('Einrichtung Ihres Assistenten'), `[${vw}] Weiter → Übersicht`);
  ok(!(await ev(`JSON.stringify([localStorage, sessionStorage])`)).includes(codes[0]), `[${vw}] Recovery-Codes nicht im Web-Storage`);
  await has('Einrichtung'); await sleep(500);
  ok(await has('Offene Konfigurationsschritte') && await has('Schritten erledigt') && await has('Noch keine Anrufe. Sobald Ihr Assistent Anrufe annimmt'), `[${vw}] Übersicht: Einrichtungsstand, offene Schritte + ehrlicher Leerzustand für Anrufe (keine erfundenen Zahlen)`);
  ok(!/\b\d+\s*Anrufe\b/.test(await txt()) && await has('Assistent einstellen'), `[${vw}] Übersicht: keine Anrufzahlen ohne Anrufe, Zugang zu Einstellungen`);   // Runde 4: Checkliste liegt jetzt unter „Einrichtung“
  await audit(vw, 'Übersicht'); await shot(`${vw}-dash`);
  const nav = await ev(`[...document.querySelectorAll('nav[aria-label="Hauptnavigation"]')].filter(__q.vis).length`); ok(nav === 1, `[${vw}] Genau eine sichtbare Hauptnavigation (${vw < 900 ? 'Tab-Leiste' : 'Seitenleiste'})`);
  await go('#/assistant'); await has('Name des Assistenten'); await sleep(600);
  ok(await ev(`__q.L('Firmenname').value === 'QA Handwerk GmbH' && __q.L('Branche').value === 'handwerk'`), `[${vw}] Entwurf aus Registrierung übernommen (Firma/Branche)`);
  await audit(vw, 'Assistent'); await shot(`${vw}-assistant`);
  await fill('Firmenname', ''); ok(await has('Ungespeicherte Änderungen'), `[${vw}] Statusleiste zeigt ungespeicherte Änderungen`);
  await go('#/plan'); ok(await has('Sie haben Änderungen an Ihrem Assistenten nicht gespeichert'), `[${vw}] Dialog beim Verlassen`); ok((await ev('location.hash')) === '#/assistant', `[${vw}] Hash bleibt auf Assistent (Wechsel blockiert)`);
  await shot(`${vw}-dirty-dialog`);
  await click('Hier bleiben'); await sleep(200);
  ok(await ev(`!document.querySelector('dialog')`), `[${vw}] Dialog schließt`);
  await click('Entwurf speichern'); await sleep(900);
  ok((await txt()).includes('Bitte geben Sie Ihren Firmennamen an'), `[${vw}] Clientseitiger Fehler am Feld Firma`);
  ok(await ev(`__q.L('Firmenname').getAttribute('aria-invalid') === 'true'`), `[${vw}] Feld aria-invalid`);
  await shot(`${vw}-errors`);
  await click('Veröffentlichen'); await sleep(300); ok(!(await ev(`!!document.querySelector('dialog')`)), `[${vw}] Veröffentlichen mit Fehlern öffnet keinen Dialog`);
  await fill('Firmenname', 'QA Handwerk GmbH'); await fill('E-Mail für Rückfragen', email);
  await fill('Begrüßung', 'Guten Tag, hier ist der Assistent von QA Handwerk. Wie kann ich Ihnen helfen?');
  await click('Entwurf speichern'); await sleep(900);
  ok((await txt()).includes('Entwurf gespeichert (Revision'), `[${vw}] Entwurf gespeichert (Revision angezeigt)`);
  const rev1 = await ev(`/Revision (\\d+)/.exec(document.querySelector('.actionbar__st').textContent)[1]`);
  await ev(`(() => { const r = document.querySelector('[role=group][aria-label=Montag]'); const t = r.querySelectorAll('input[type=time]'); __q.set(t[1], '08:00'); __q.set(t[0], '09:00'); })()`);
  await click('Entwurf speichern'); await sleep(700);
  ok((await txt()).includes('Montag: Ende muss nach dem Beginn liegen'), `[${vw}] Modellfehler pro Feld (Öffnungszeit)`);
  await ev(`(() => { const r = document.querySelector('[role=group][aria-label=Montag]'); const t = r.querySelectorAll('input[type=time]'); __q.set(t[0], '08:00'); __q.set(t[1], '16:00'); })()`);
  await click('Entwurf speichern'); await sleep(700);
  const rev2 = await ev(`/Revision (\\d+)/.exec(document.querySelector('.actionbar__st').textContent)[1]`);
  ok(Number(rev2) > Number(rev1), `[${vw}] Revision steigt je Speichern (If-Match ok)`, `${rev1} → ${rev2}`);
  const ext = await ev(`(async () => { const a = await (await fetch('${API}/assistants', { credentials: 'include' })).json(); const id = a.assistants[0].id; const g = await (await fetch('${API}/assistants/' + id, { credentials: 'include' })).json(); const m = g.draft.model; m.leistungen = m.leistungen + ' (extern)'; const r = await fetch('${API}/assistants/' + id + '/draft', { method: 'PUT', credentials: 'include', headers: { 'content-type': 'application/json', 'if-match': String(g.draft.rev) }, body: JSON.stringify({ model: m }) }); return r.status; })()`);
  ok(ext === 200, `[${vw}] Externe Änderung des Entwurfs`, `HTTP ${ext}`);
  await fill('Ihre Leistungen', 'Heizungswartung, Notdienst und Installation (lokal)'); await click('Entwurf speichern');
  ok(await has('Der Entwurf wurde zwischenzeitlich geändert'), `[${vw}] 412 → Konfliktdialog`); await shot(`${vw}-conflict`);
  await click('Neu laden'); await sleep(900);
  ok(await ev(`__q.L('Ihre Leistungen').value.includes('(extern)')`), `[${vw}] „Neu laden“ übernimmt die neue Fassung`);
  await click('Veröffentlichen'); ok(await has('Konfiguration veröffentlichen?'), `[${vw}] Veröffentlichen-Dialog`);
  await fill('Notiz zur Version', 'QA Erstveröffentlichung'); await click('Veröffentlichen', 'dialog'); ok(await has('ist veröffentlicht'), `[${vw}] Veröffentlicht (Hinweis)`); await sleep(1000);
  ok((await txt()).includes('QA Erstveröffentlichung'), `[${vw}] Versionsverlauf zeigt Notiz`);
  await fill('Ihre Leistungen', 'Heizungswartung, Notdienst und Installation, Version zwei'); await click('Entwurf speichern'); await sleep(800);
  await click('Veröffentlichen'); await has('Konfiguration veröffentlichen?'); await click('Veröffentlichen', 'dialog'); await has('ist veröffentlicht'); await sleep(1000);
  const nv = await ev(`document.querySelectorAll('.vlist li').length`); ok(nv === 2, `[${vw}] Zwei Versionen im Verlauf`, `${nv}`);
  await ev(`__q.B('Version 1 wiederherstellen').click()`); ok(await has('Version 1 wiederherstellen?'), `[${vw}] Rollback-Bestätigung`); await click('Wiederherstellen', 'dialog'); await has('wiederhergestellt'); await sleep(1100);
  const nv2 = await ev(`document.querySelectorAll('.vlist li').length`); ok(nv2 === 3 && (await txt()).includes('Rollback auf Version 1'), `[${vw}] Rollback erzeugt neue Version`, `${nv2} Versionen`);
  await click('Textvorschau laden'); await sleep(900); const bubs = await ev(`document.querySelectorAll('.chat .bub').length`); ok(bubs >= 3, `[${vw}] Textvorschau (/preview) zeigt Gespräch`, `${bubs} Beiträge`);
  ok((await txt()).includes('keine KI und keine Sprachausgabe'), `[${vw}] Vorschau ehrlich als Simulation gekennzeichnet`);
  await audit(vw, 'Assistent (voll)');
  /* Konfigurationsmodell v4: neue Abschnitte, Anker, Autosave/If-Match, Validierung */
  ok(await ev(`['name','unternehmen','leistungen','verhalten','verabschiedung','konflikt','rueckruf','ablaeufe','eskalation','rufnummer','begruessung','aufgaben','regeln','ton','faqs'].every((k) => !!document.getElementById('sec-' + k))`), `[${vw}] Editor v4: Anker sec-<Schlüssel> für Assist-Kontext vorhanden`);
  ok(await ev(`['Verabschiedung','Konfliktregeln','Rückrufregeln','Abläufe'].every((t) => [...document.querySelectorAll('.subnav .chip')].some((c) => c.textContent === t))`), `[${vw}] Editor v4: Abschnitte in der Navigation`);
  await fill('Verabschiedung', 'Vielen Dank für Ihren Anruf und einen schönen Tag!');
  await click('Konfliktregel hinzufügen'); await fill('Situation 1', 'Anrufer ist verärgert'); await click('Entwurf speichern'); await sleep(900);
  ok((await txt()).includes('Konfliktregel 1: Bitte beschreiben Sie die Reaktion') && await ev(`__q.L('Reaktion 1').getAttribute('aria-invalid') === 'true'`), `[${vw}] Editor v4: Validierung am Feld „Reaktion 1“`);
  await fill('Reaktion 1', 'Ruhig bleiben, Verständnis zeigen und einen Rückruf anbieten.');
  await click('Ablauf hinzufügen'); await fill('Name des Ablaufs 1', 'Terminanfrage'); await fill('Schritt 1 von Ablauf 1', 'Namen erfragen'); await click('Schritt hinzufügen'); await fill('Schritt 2 von Ablauf 1', 'Wunschtermin erfragen');
  await fill('Rückrufverhalten', 'immer'); await fill('Rückruffenster', 'werktags 9 bis 12 Uhr');
  const revPre = await ev(`/Revision (\\d+)/.exec(document.querySelector('.actionbar__st').textContent)?.[1] ?? '0'`);
  await click('Entwurf speichern'); await sleep(900);
  const rev3 = await ev(`/Revision (\\d+)/.exec(document.querySelector('.actionbar__st').textContent)[1]`); ok(Number(rev3) > Number(revPre), `[${vw}] Editor v4: Speichern mit If-Match-Revision`, `${revPre} → ${rev3}`);
  const d4 = await ev(`(async () => { const a = await (await fetch('${API}/assistants', { credentials: 'include' })).json(); const g = await (await fetch('${API}/assistants/' + a.assistants[0].id, { credentials: 'include' })).json(); return g.draft.model; })()`);
  ok(d4.schemaVersion === 4 && d4.verhalten.verabschiedung.startsWith('Vielen Dank') && d4.verhalten.regeln.konflikt.length === 1 && d4.verhalten.regeln.rueckruf.modus === 'immer' && d4.verhalten.regeln.ablaeufe[0].schritte.length === 2, `[${vw}] Editor v4: Felder serverseitig gespeichert (Schema 4)`, JSON.stringify([d4.schemaVersion, d4.verhalten.verabschiedung, d4.verhalten.regeln]).slice(0, 400));
  await ev(`location.reload()`); await sleep(1200); await has('Name des Assistenten'); await sleep(500);
  ok(await ev(`__q.L('Situation 1').value === 'Anrufer ist verärgert' && __q.L('Schritt 2 von Ablauf 1').value === 'Wunschtermin erfragen' && __q.L('Rückrufverhalten').value === 'immer'`), `[${vw}] Editor v4: Werte nach Neuladen vorhanden`);
  await go('#/assistant?abschnitt=konflikt'); await sleep(800); ok(await ev(`(() => { const r = document.getElementById('sec-konflikt').getBoundingClientRect(); return r.top >= -2 && r.top < innerHeight; })()`), `[${vw}] Editor v4: Deep-Link ?abschnitt=konflikt scrollt zum Abschnitt`);
  ok(await ev(`(() => { const ab = document.querySelector('.actionbar'); const h = parseFloat(getComputedStyle(document.documentElement).getPropertyValue('--action-h')); return Math.abs(h - ab.offsetHeight) <= 1 && h > 0; })()`), `[${vw}] Editor: --action-h entspricht der Höhe der Aktionsleiste`);
  await click('Konfliktregel hinzufügen'); await click('Entfernen', '.rules'); await sleep(200);
  ok(await ev(`document.querySelectorAll('#sec-konflikt .rule').length === 1`), `[${vw}] Editor v4: Eintrag hinzufügen/entfernen`);
  await audit(vw, 'Assistent (v4)'); await shot(`${vw}-assistant-v4`);
  await click('Entwurf speichern'); await sleep(700);
  await go('#/plan'); await has('Business'); await sleep(500);
  ok(await has('Zahlungsabwicklung ist noch nicht aktiviert'), `[${vw}] Tarif: Banner „Zahlung nicht aktiviert“ (driver none)`);
  ok((await txt()).replace(/\u00a0/g,' ').includes('299 €') && (await txt()).replace(/\u00a0/g,' ').includes('999 €'), `[${vw}] Preise formatiert (Cent→€, „ab“ bei Setup)`);
  ok(!(await ev(`!!document.querySelector('input[autocomplete*=cc]')`)), `[${vw}] Keine Kartendaten-Felder`);
  ok((await txt()).includes('Auf Anfrage'), `[${vw}] Enterprise: Auf Anfrage`);
  await audit(vw, 'Tarif'); await shot(`${vw}-plan`);
  await ev(`__q.B('Diesen Tarif wählen').click()`); await sleep(900);
  ok((await txt()).includes('Vorgemerkt (noch nicht aktiv)'), `[${vw}] Tarifwahl als „vorgemerkt“, nicht als aktiv`);
  await go('#/telephony'); await has('Voraussetzungen'); await sleep(600);
  ok((await txt()).includes('Tarif gewählt') && (await txt()).includes('Die Aktivierung läuft vollständig über die Einrichtung') && await ev(`!!__q.B('Zur Einrichtung')`), `[${vw}] Aktivierung nur über die Einrichtung (Tarif noch offen, kein „Anfragen“-Button)`);   // Runde 4: alter Ablauf „Aktivierung bei Telvo anfragen“ entfiel
  ok(!(await txt()).includes('Assistent pausieren'), `[${vw}] Pause nur bei aktiv/pausiert sichtbar`);
  await audit(vw, 'Telefonie'); await shot(`${vw}-tel`);
  await go('#/calls'); ok(await has('Noch keine Anrufe') && await has('Kennzahlen der letzten 30 Tage') && await has('keine Anrufe'), `[${vw}] Anrufe: ehrlicher Leerzustand statt Platzhalter-/Beispieldaten`); await audit(vw, 'Anrufe (leer)');
  const tenantId = await ev(`(async () => (await (await fetch('${API}/me', { credentials: 'include' })).json()).memberships[0].tenantId)()`);
  if (psql) {
    psql(`INSERT INTO calls (tenant_id, direction, status, caller_hash, caller_display, started_at, ended_at, billed_seconds, summary_text, callback_status)
      SELECT '${tenantId}', 'eingehend', CASE WHEN i <= 20 THEN 'beendet' WHEN i <= 23 THEN 'fehlgeschlagen' ELSE 'abgewiesen' END, repeat('a', 64), CASE WHEN i % 4 = 0 THEN 'unterdrückt' ELSE '…' || lpad((i * 37 % 1000)::text, 3, '0') END,
        now() - i * interval '3 hours', now() - i * interval '3 hours' + interval '90 seconds', CASE WHEN i <= 20 THEN 90 END,
        CASE WHEN i = 1 THEN '<img src=x onerror="window.__xss=1">Test-Zusammenfassung' END, CASE WHEN i IN (2, 3) THEN 'offen' ELSE 'none' END FROM generate_series(1, 25) AS i`);
    await go('#/calls'); await go('#/'); await sleep(400); await go('#/calls'); await has('Mehr laden', 8000);
    ok(await ev(`document.querySelectorAll('tr[data-call]').length === 20`), `[${vw}] Anrufe: erste Seite 20 Einträge`);
    ok((await txt()).includes('25') && await has('offene Rückrufe') && await has('1 Min. 30 Sek.'), `[${vw}] Anrufe: echte Kennzahlen (25 Anrufe, offene Rückrufe, Dauer)`);
    ok(!/Rufnummer \+?\d{6,}|\+49|0151/.test(await txt()) && /Rufnummer …\d{3}/.test(await txt()) && (await txt()).includes('Nummer unterdrückt'), `[${vw}] Anrufe: nur maskierte Rufnummern (…123) bzw. „unterdrückt“`);
    ok(await ev(`document.querySelector('.calls').getAttribute('role') === 'table' && !!document.querySelector('.calls tr[role=row] td[role=cell]')`), `[${vw}] Anrufe: Tabellensemantik auch als Karten`);
    await audit(vw, 'Anrufe (Liste)'); await shot(`${vw}-calls`);
    await click('Mehr laden'); await wait(`document.querySelectorAll('tr[data-call]').length === 25`); ok(await ev(`document.querySelectorAll('tr[data-call]').length === 25`) && !(await ev(`!!__q.B('Mehr laden')`)), `[${vw}] Anrufe: „Mehr laden“ lädt den Rest, Button verschwindet`);
    await fill('Status', 'abgewiesen'); await wait(`document.querySelectorAll('tr[data-call]').length === 2`); ok(await ev(`document.querySelectorAll('tr[data-call]').length === 2`), `[${vw}] Anrufe: Statusfilter`);
    await fill('Status', ''); await wait(`document.querySelectorAll('tr[data-call]').length === 20`);
    await ev(`document.querySelector('tr[data-call] button').click()`); ok(await has('Anruf im Detail'), `[${vw}] Anrufe: Detaildialog`);
    ok((await txt()).includes('<img src=x') && !(await ev(`!!document.querySelector('dialog img, .calls img')`)) && !(await ev(`window.__xss === 1`)), `[${vw}] Anrufe: Zusammenfassung als Text (kein HTML/XSS)`);
    ok(await has('Kein Transkript vorhanden') && await has('1 Min. 30 Sek.'), `[${vw}] Anrufe: Detail mit Dauer und ehrlichem Transkript-Hinweis`);
    await audit(vw, 'Anruf-Detail'); await shot(`${vw}-call-detail`);
    await fill('Rückrufstatus', 'offen'); await click('Rückrufstatus speichern'); ok(await has('Rückrufstatus gespeichert'), `[${vw}] Anrufe: Rückrufstatus ändern`);
    await click('Schließen', 'dialog'); await sleep(300);
    ok(await ev(`!!document.querySelector('tr[data-call] .pill--blocked')`) && (await txt()).includes('Rückruf offen'), `[${vw}] Anrufe: Rückrufstatus in Liste sichtbar`);
    const cbApi = await ev(`(async () => (await (await fetch('${API}/calls?callback=offen', { credentials: 'include' })).json()).calls.length)()`); ok(cbApi === 3, `[${vw}] Anrufe: Rückrufstatus serverseitig gespeichert`, `${cbApi}`);
    await go('#/'); await has('Letzte Anrufe'); await sleep(500);
    ok((await txt()).includes('Letzte 7 Tage') && await has('Alle Anrufe ansehen') && await ev(`document.querySelectorAll('#dash-calls ~ .vlist li').length === 5`), `[${vw}] Übersicht: echte Kennzahlen + 5 letzte Anrufe`);
    await audit(vw, 'Übersicht (mit Anrufen)'); await shot(`${vw}-dash-calls`);
  } else console.log('INFO QA_PSQL nicht gesetzt: Anrufliste mit Daten wird nicht geprüft');
  /* Mobile Navigation: „Mehr“ (Telefonie, Anrufe, Team, Konto) in der Tableiste; Seitenleiste am Desktop */
  await go('#/');
  if (vw < 900) {
    ok(await ev(`!!__q.B('Mehr') && [...document.querySelectorAll('.tabs a.tab')].length === 4`), `[${vw}] Tableiste: 4 Bereiche + „Mehr“`);
    ok(await ev(`parseFloat(getComputedStyle(document.documentElement).getPropertyValue('--tab-h')) >= 0 || getComputedStyle(document.documentElement).getPropertyValue('--tab-h').includes('60px')`) && await ev(`getComputedStyle(document.documentElement).getPropertyValue('--action-h').trim() === '0px'`), `[${vw}] CSS-Variablen --tab-h/--action-h vorhanden`);
    await click('Mehr'); ok(await ev(`!!document.querySelector('dialog.sheet[open]')`) && await has('Weitere Bereiche') && await ev(`['Telefonie','Anrufe','Konto','Abmelden'].every((t) => !!__q.B(t, document.querySelector('dialog.sheet')))`), `[${vw}] „Mehr“ öffnet Blatt mit Telefonie, Anrufe, Konto, Abmelden`);
    ok(await ev(`[...document.querySelectorAll('dialog.sheet a, dialog.sheet button')].every((e) => e.getBoundingClientRect().height >= 44)`), `[${vw}] „Mehr“-Blatt: Touch-Ziele ≥44px`); await shot(`${vw}-more`);
    await send('Input.dispatchKeyEvent', { type: 'rawKeyDown', key: 'Escape', code: 'Escape', windowsVirtualKeyCode: 27 }); await send('Input.dispatchKeyEvent', { type: 'keyUp', key: 'Escape', code: 'Escape', windowsVirtualKeyCode: 27 }); await sleep(300);
    ok(await ev(`!document.querySelector('dialog.sheet')`), `[${vw}] „Mehr“-Blatt schließt mit Escape`);
    await click('Mehr'); await click('Anrufe', 'dialog.sheet'); ok(await wait(`location.hash === '#/calls'`) && await ev(`!document.querySelector('dialog.sheet')`) && await ev(`document.querySelector('.tabs button.tab').getAttribute('aria-current') === 'page'`), `[${vw}] „Mehr“ → Anrufe erreichbar, „Mehr“ als aktuell markiert`);
  } else {
    ok(await ev(`!!__q.B('Anrufe') && !!__q.B('Telefonie') && !!__q.B('Konto')`), `[${vw}] Seitenleiste enthält Telefonie, Anrufe, Konto`);
  }
  await go('#/plan'); await has('Vormerkung zurückziehen'); await click('Vormerkung zurückziehen'); ok(await has('Vormerkung zurückziehen?'), `[${vw}] Bestätigungsdialog Kündigen/Zurückziehen`); await click('Ja, kündigen', 'dialog'); await sleep(900);
  ok((await txt()).includes('Beendet'), `[${vw}] Vormerkung beendet`);
  await go('#/account'); await has('Aktive Sitzungen'); await sleep(900);
  ok(await ev(`document.querySelectorAll('.vlist li').length >= 2`), `[${vw}] Sitzungen + Audit-Protokoll gelistet`);
  ok((await txt()).includes('Konfiguration veröffentlicht'), `[${vw}] Aktivitätsprotokoll (Owner)`);
  ok((await txt()).includes('kann nicht deaktiviert werden'), `[${vw}] MFA-Status: Pflicht für Owner`);
  await audit(vw, 'Konto'); await shot(`${vw}-account`);
  await fill('Name', 'QA Neuer Name'); await click('Name speichern'); await sleep(700); await go('#/'); await sleep(500);
  ok((await txt()).includes('QA Neuer Name'), `[${vw}] Profilname geändert`);
  await go('#/account'); await has('Abmelden'); await ev(`[...document.querySelectorAll('section.card')].pop().querySelector('button').click()`); ok(await wait(`location.hash === '#/login'`), `[${vw}] Abmelden → Login`);
  ok(!(await ev(`document.cookie`)).includes('telvo_session'), `[${vw}] Sitzungscookie nicht per JS lesbar (HttpOnly)`);
  await go('#/assistant'); ok(await wait(`location.hash === '#/login'`), `[${vw}] Geschützte Route ohne Sitzung → Login`);
  await fill('E-Mail-Adresse', email); await fill('Passwort', pw); await ev(`__q.B('Anmelden').click()`);
  ok(await has('Code aus der Authenticator-App'), `[${vw}] Login: TOTP-Schritt`); await audit(vw, 'Login TOTP'); await shot(`${vw}-login-mfa`);
  await fill('Code aus der Authenticator-App', '123456'); await ev(`__q.B('Bestätigen').click()`); ok(await has('nicht gültig'), `[${vw}] Falscher Code → Fehler am Feld`);
  await fill('Code aus der Authenticator-App', totpAt(secret, Math.floor(Date.now() / 30000) + 1)); await ev(`__q.B('Bestätigen').click()`);
  ok(await wait(`location.hash === '#/assistant'`) && await has('Name des Assistenten'), `[${vw}] Login mit TOTP → Rückkehr zur zuvor gewünschten Seite`);
  await send('Network.deleteCookies', { name: 'telvo_session', domain: 'localhost' }); await go('#/plan'); ok(await wait(`location.hash === '#/login'`), `[${vw}] Sitzung weg (401) → Login`);
  ok(await has('Ihre Sitzung ist abgelaufen'), `[${vw}] Hinweis „Sitzung abgelaufen“`);
  await fill('E-Mail-Adresse', email); await fill('Passwort', pw); await ev(`__q.B('Anmelden').click()`); await has('Code aus der Authenticator-App');
  await ev(`__q.B('Stattdessen Recovery-Code verwenden').click()`); await fill('Recovery-Code', codes[0]); await ev(`__q.B('Bestätigen').click()`);
  ok(await wait(`location.hash === '#/plan'`) && await has('Tarif und Abo'), `[${vw}] Recovery-Code-Login → Rückkehr zu #/plan`);
  await ev(`fetch('${API}/auth/logout', { method: 'POST', credentials: 'include', headers: { 'content-type': 'application/json' }, body: '{}' })`); await sleep(300);
  await ev(`location.hash='#/login'; location.reload()`); await sleep(800); await has('Anmelden'); await fill('E-Mail-Adresse', email); await fill('Passwort', pw); await ev(`__q.B('Anmelden').click()`); await has('Code aus der Authenticator-App');
  await ev(`__q.B('Stattdessen Recovery-Code verwenden').click()`); await fill('Recovery-Code', codes[0]); await ev(`__q.B('Bestätigen').click()`);
  ok(await has('nicht gültig oder bereits verwendet'), `[${vw}] Verbrauchter Recovery-Code wird abgewiesen`);
  await go('#/forgot'); await has('Passwort vergessen'); await fill('E-Mail-Adresse', email); await ev(`__q.B('Link zum Zurücksetzen senden').click()`); ok(await has('Wenn die Adresse bekannt ist'), `[${vw}] Passwort vergessen: neutrale Antwort`);
  await sleep(300); const rt = await lastMailToken(email, 'password_reset');
  await ev(`location.hash = '#/reset?token=${rt}'`); await has('Neues Passwort festlegen'); ok(!(await ev('location.href')).includes('token='), `[${vw}] Reset-Token aus URL entfernt`);
  await audit(vw, 'Passwort zurücksetzen');
  await fill('Neues Passwort', 'Neues-QA-Passwort-77'); await fill('Neues Passwort wiederholen', 'abweichend-1234567'); await ev(`__q.B('Passwort speichern').click()`); ok(await has('stimmen nicht überein'), `[${vw}] Reset: Abweichung der Wiederholung`);
  await fill('Neues Passwort wiederholen', 'Neues-QA-Passwort-77'); await ev(`__q.B('Passwort speichern').click()`); ok(await wait(`location.hash === '#/login'`), `[${vw}] Passwort zurückgesetzt → Login`);
  const own = errors.filter((e) => !/Failed to load resource/.test(e));
  ok(own.length === 0, `[${vw}] Keine Konsolenfehler/Exceptions`, own.slice(0, 3).join(' | '));
  errors.length = 0;
}
let idx = 0;
try { for (const [w, h] of VIEWPORTS) { try { await flow(w, h, idx++); } catch (e) { fail++; fails.push(`ABBRUCH ${w}: ${e.message}`); console.log('ABBRUCH', w, e.message); await shot(`${w}-abbruch`).catch(() => {}); } } }
finally { console.log(`\nErgebnis: ${pass} ok, ${fail} Fehler`); fails.forEach((f) => console.log(' -', f)); ws.close(); ch.kill(); }
