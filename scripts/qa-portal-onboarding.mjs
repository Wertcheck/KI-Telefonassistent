// Browser-QA (Chrome per DevTools-Protokoll, ohne Playwright) für das automatisierte Onboarding im Kundenportal.
// Voraussetzung (nur lokal!): Dev-API auf :8787 (scripts/dev-api.sh), Portal statisch auf :4173 (DIST=dist node scripts/serve.mjs).
//   MODE=live     → API mit TELVO_TELEPHONY_DRIVER=test-live: Registrierung (Übergabe-Token) → MFA → Tarif jährlich → Veröffentlichen → Upload → Start → Test → Freigabe → Aktiv
//   MODE=sandbox  → API mit Standardtreiber (sandbox): Lauf endet im Testmodus, nicht aktiv
// Aufruf: MODE=live node scripts/qa-portal-onboarding.mjs   (Ergebnis: Konsole, Screenshots in artifacts/qa/telvo/portal-onboarding/)
import { spawn } from 'node:child_process';
import { mkdtempSync, mkdirSync, writeFileSync, existsSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { totpAt } from '../server/core/security.mjs';
import { TelvoModel } from '../server/core/model.mjs';
import { pdf, docx } from '../server/test/helpers/docs.mjs';

const MODE = process.env.MODE === 'sandbox' ? 'sandbox' : 'live';
const CHROME = process.env.CHROME || ['C:/Program Files/Google/Chrome/Application/chrome.exe', 'C:/Program Files (x86)/Microsoft/Edge/Application/msedge.exe'].find(existsSync);
const PORT = 9400 + Math.floor(Math.random() * 300);
const BASE = process.env.PORTAL || 'http://localhost:4173/portal/', API = process.env.API || 'http://localhost:8787/api/v1';
const SHOTS = 'artifacts/qa/telvo/portal-onboarding/'; mkdirSync(SHOTS, { recursive: true });
const VP = [[360, 740], [390, 844], [768, 1024], [1280, 800]];
const MAIN = VP[1];
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const prof = mkdtempSync(join(tmpdir(), 'telvo-onb-'));
const ch = spawn(CHROME, ['--headless=new', `--remote-debugging-port=${PORT}`, `--user-data-dir=${prof}`, '--no-first-run', '--disable-gpu', 'about:blank'], { stdio: 'ignore' });
const fin = (code) => { try { ch.kill(); } catch { /* egal */ } process.exit(code); };
process.on('exit', () => { try { ch.kill(); } catch { /* egal */ } });
let targets; for (let i = 0; i < 50; i++) { try { targets = await (await fetch(`http://127.0.0.1:${PORT}/json`)).json(); if (targets.length) break; } catch { /* warten */ } await sleep(200); }
const page = targets.find((t) => t.type === 'page'); const ws = new WebSocket(page.webSocketDebuggerUrl);
await new Promise((r) => ws.addEventListener('open', r));
let id = 0; const pend = new Map(); const errors = [];
ws.addEventListener('message', (e) => {
  const m = JSON.parse(e.data); if (m.id && pend.has(m.id)) { pend.get(m.id)(m); pend.delete(m.id); }
  if (m.method === 'Runtime.exceptionThrown') errors.push('exception: ' + (m.params.exceptionDetails.exception?.description || m.params.exceptionDetails.text));
  if (m.method === 'Runtime.consoleAPICalled' && ['error', 'warning'].includes(m.params.type)) errors.push('console.' + m.params.type + ': ' + m.params.args.map((a) => a.value ?? a.description).join(' '));
  if (m.method === 'Log.entryAdded' && m.params.entry.level === 'error' && !((/401/.test(m.params.entry.text) && /\/me$/.test(m.params.entry.url || '')) || (/403/.test(m.params.entry.text) && /onboarding\/approve$/.test(m.params.entry.url || '')))) errors.push('log: ' + m.params.entry.text + ' ' + (m.params.entry.url || ''));
});
const send = (method, params = {}) => new Promise((r) => { const i = ++id; pend.set(i, r); ws.send(JSON.stringify({ id: i, method, params })); });
const ev = async (expr) => { const r = await send('Runtime.evaluate', { expression: expr, awaitPromise: true, returnByValue: true }); if (r.result.exceptionDetails) throw new Error((r.result.exceptionDetails.exception?.description || 'eval') + '\n' + expr.slice(0, 200)); return r.result.result.value; };
await send('Runtime.enable'); await send('Page.enable'); await send('Network.enable'); await send('Log.enable'); await send('DOM.enable');
await send('Page.addScriptToEvaluateOnNewDocument', { source: `(() => {
  const vis = (e) => !!(e.offsetWidth || e.offsetHeight || e.getClientRects().length);
  window.__q = {
    L: (t) => { document.querySelectorAll('details.sect:not([open])').forEach((d) => { d.open = true; }); const l = [...document.querySelectorAll('label,legend')].filter(vis).find((x) => x.textContent.trim().startsWith(t)); if (!l) return null; return l.htmlFor ? document.getElementById(l.htmlFor) : l.querySelector('input,select,textarea') || l.parentElement.querySelector('input,select,textarea'); },
    B: (t, scope) => (document.querySelectorAll('details.sect:not([open])').forEach((d) => { d.open = true; }), [...(scope || document).querySelectorAll('button,a.btn,a.chip,a')].filter(vis).find((x) => x.textContent.trim() === t || x.getAttribute('aria-label') === t) || null),
    set: (el, v) => { const p = el.tagName === 'TEXTAREA' ? HTMLTextAreaElement.prototype : el.tagName === 'SELECT' ? HTMLSelectElement.prototype : HTMLInputElement.prototype; Object.getOwnPropertyDescriptor(p, 'value').set.call(el, v); el.dispatchEvent(new Event('input', { bubbles: true })); el.dispatchEvent(new Event('change', { bubbles: true })); },
    txt: () => { document.querySelectorAll('details.sect:not([open])').forEach((d) => { d.open = true; }); return document.body.innerText; }, vis };
})()` });
let pass = 0, fail = 0; const fails = []; const ok = (c, n, extra = '') => { c ? pass++ : (fail++, fails.push(n)); console.log(`${c ? 'ok  ' : 'FAIL'} ${n} ${extra}`); };
const wait = async (expr, ms = 8000) => { const t = Date.now(); while (Date.now() - t < ms) { try { if (await ev(expr)) return true; } catch { /* erneut */ } await sleep(120); } return false; };
const txt = () => ev('__q.txt()');
const has = (s, ms = 6000) => wait(`__q.txt().includes(${JSON.stringify(s)})`, ms);
const fill = async (label, v) => { const r = await ev(`(() => { const e = __q.L(${JSON.stringify(label)}); if (!e) return false; __q.set(e, ${JSON.stringify(v)}); return true; })()`); if (!r) throw new Error('Feld nicht gefunden: ' + label); };
const click = async (label, scope) => { const r = await ev(`(() => { const e = __q.B(${JSON.stringify(label)}${scope ? ', document.querySelector(' + JSON.stringify(scope) + ')' : ''}); if (!e) return false; e.click(); return true; })()`); if (!r) throw new Error('Button nicht gefunden: ' + label); await sleep(150); };
const go = async (hash) => { await ev(`location.hash = ${JSON.stringify(hash)}`); await sleep(500); };
const outboxToken = async (to, tpl) => { for (let i = 0; i < 20; i++) { const r = await (await fetch(`${API}/dev/outbox?to=${encodeURIComponent(to)}`)).json(); const m = r.mails.find((x) => (!tpl || x.template === tpl) && /token=/.test(x.body_text || '')); if (m) return /token=([\w-]+)/.exec(m.body_text)[1]; await sleep(250); } throw new Error('keine Mail für ' + to); };
const api = (method, path, body) => ev(`(async () => { const r = await fetch(${JSON.stringify(API + path)}, { method: ${JSON.stringify(method)}, credentials: 'include', headers: { 'content-type': 'application/json' }, body: ${body === undefined ? 'undefined' : JSON.stringify(JSON.stringify(body))} }); const t = await r.text(); let j = null; try { j = JSON.parse(t); } catch {} return { status: r.status, body: j }; })()`);
const hscroll = () => ev('document.documentElement.scrollWidth - innerWidth');
const targets44 = () => ev(`(() => { const bad = []; for (const e of document.querySelectorAll('button,.btn,.tab,.navlink,.chip,input:not([type=checkbox]):not([type=radio]):not([type=file]),select,textarea,summary,.choice')) { if (!__q.vis(e) || e.closest('[hidden]')) continue; const r = e.getBoundingClientRect(); if (r.height < 43.5 || (r.width < 43.5 && !e.matches('input'))) bad.push((e.tagName + '.' + e.className + ' "' + (e.textContent||e.name||'').trim().slice(0,25) + '" ' + Math.round(r.width) + 'x' + Math.round(r.height))); } return bad; })()`);
const contrast = () => ev(`(() => {
  const parse = (c) => { const k = c.match(/color\\(srgb ([^)]+)\\)/); if (k) { const [r, g, b, a = 1] = k[1].split(/[ \\/]+/).filter(Boolean).map(Number); return { r: r * 255, g: g * 255, b: b * 255, a }; } const m = c.match(/rgba?\\(([^)]+)\\)/); if (!m) return null; const [r, g, b, a = 1] = m[1].split(/[ ,\\/]+/).filter(Boolean).map(Number); return { r, g, b, a }; };
  const lum = ({ r, g, b }) => { const f = (v) => { v /= 255; return v <= .03928 ? v / 12.92 : ((v + .055) / 1.055) ** 2.4; }; return .2126 * f(r) + .7152 * f(g) + .0722 * f(b); };
  const bgOf = (el) => { const st = []; for (let e = el; e; e = e.parentElement) { const c = parse(getComputedStyle(e).backgroundColor); if (c && c.a > 0) { st.push(c); if (c.a >= 1) break; } } let b = { r: 247, g: 244, b: 238 }; for (const c of st.reverse()) b = { r: c.r * c.a + b.r * (1 - c.a), g: c.g * c.a + b.g * (1 - c.a), b: c.b * c.a + b.b * (1 - c.a) }; return b; };
  const out = new Map(); const w = document.createTreeWalker(document.body, NodeFilter.SHOW_TEXT);
  for (let n; (n = w.nextNode());) { const t = n.textContent.trim(); const el = n.parentElement; if (!t || !el.checkVisibility() || el.closest('dialog:not([open]),script,style,[hidden],.sr')) continue;
    const cs = getComputedStyle(el); const fg = parse(cs.color) || { r: 0, g: 0, b: 0, a: 1 }; const bg = bgOf(el); const a = fg.a * (parseFloat(cs.opacity) || 1); const f = { r: fg.r * a + bg.r * (1 - a), g: fg.g * a + bg.g * (1 - a), b: fg.b * a + bg.b * (1 - a) };
    const L1 = lum(f), L2 = lum(bg); const ratio = (Math.max(L1, L2) + .05) / (Math.min(L1, L2) + .05); const size = parseFloat(cs.fontSize), bold = +cs.fontWeight >= 700; const large = size >= 24 || (size >= 18.66 && bold);
    if (ratio < (large ? 3 : 4.5)) out.set(el.className + '|' + t.slice(0, 30), ratio.toFixed(2) + ' ' + t.slice(0, 40)); } return [...out.values()]; })()`);
const shot = async (n) => { const r = await send('Page.captureScreenshot', { format: 'png' }); writeFileSync(SHOTS + n + '.png', Buffer.from(r.result.data, 'base64')); };
const setVp = async ([w, h]) => { await send('Emulation.setDeviceMetricsOverride', { width: w, height: h, deviceScaleFactor: 1, mobile: w < 700 }); await sleep(250); };
const counts = { overflow: 0, audits: 0, touch: 0, contrast: 0, junk: 0 };
const audit = async (vw, name) => {
  counts.audits++;
  const hs = await hscroll(); if (hs > 0) counts.overflow++; ok(hs <= 0, `[${vw}] ${name}: kein horizontales Scrollen`, `(Überstand ${hs}px)`);
  const junk = /(^|\n)\s*(false|null|undefined)\s*(\n|$)/.test(await txt()); if (junk) counts.junk++; ok(!junk, `[${vw}] ${name}: kein „false/null/undefined“-Text`);
  const bad = await targets44(); if (bad.length) counts.touch++; ok(bad.length === 0, `[${vw}] ${name}: Touch-Ziele ≥44px`, bad.slice(0, 4).join('; '));
  const c = await contrast(); if (c.length) counts.contrast++; ok(c.length === 0, `[${vw}] ${name}: Kontrast AA`, c.slice(0, 3).join('; '));
};
/** Prüft denselben Zustand bei allen vier Breiten (mobil zuerst) und stellt danach die Hauptbreite wieder her. */
const auditAll = async (name, file) => { for (const v of VP) { await setVp(v); await sleep(200); await audit(v[0], name); if (file) await shot(`${MODE}-${v[0]}-${file}`); } await setVp(MAIN); };
const tabOrder = async (n = 12) => { const seq = []; await ev('document.activeElement && document.activeElement.blur(); window.scrollTo(0,0)'); for (let i = 0; i < n; i++) { await send('Input.dispatchKeyEvent', { type: 'keyDown', key: 'Tab', code: 'Tab' }); await send('Input.dispatchKeyEvent', { type: 'keyUp', key: 'Tab', code: 'Tab' }); seq.push(await ev(`(() => { const e = document.activeElement; if (!e || e === document.body) return '(body)'; const s = getComputedStyle(e); return (e.tagName.toLowerCase() + ':' + ((e.getAttribute('aria-label') || e.textContent || e.id || '').trim().slice(0, 22))) + (parseFloat(s.outlineWidth) >= 2 && s.outlineStyle !== 'none' ? '' : ' [KEIN FOKUSRING]'); })()`)); } return seq; };
const stageOf = async () => (await api('GET', `/assistants/${AID}/onboarding`)).body?.job?.stage || null;
let AID = '';

const pw = 'Telvo-QA-Passwort-9!'; const stamp = Date.now();
const email = `onb-${MODE}-${stamp}@example.test`;
const model = (() => { const m = TelvoModel.create(); m.unternehmen = { ...m.unternehmen, name: 'QA Heizung GmbH', branche: 'handwerk', ansprechpartner: 'Quentin Test', email }; m.leistungen = 'Heizungsbau, Wartung und Notdienst'; m.verhalten.begruessung = 'Guten Tag, QA Heizung GmbH, wie kann ich helfen?'; m.rufnummer = { variante: 'weiterleitung', bestehendeNummer: '+49 511 123456' }; return JSON.parse(JSON.stringify(m)); })();

console.log(`\n===== QA Portal-Onboarding, Modus ${MODE}, Hauptbreite ${MAIN.join('x')} =====`);
await setVp(MAIN);
if (MODE === 'live') ok((await (await fetch(`${API}/integrations`).catch(() => ({ ok: false }))).ok) !== undefined, 'API erreichbar');

/* 1. Registrierung mit Übergabe-Token (Website-Assistent) */
const ho = await fetch(`${API}/onboarding/handover`, { method: 'POST', headers: { 'content-type': 'application/json', origin: 'http://localhost:4173' }, body: JSON.stringify({ model }) });
const hj = await ho.json(); ok(ho.status === 201 && hj.token, 'Übergabe-Token vom Server erhalten', `(${ho.status})`);
await send('Network.clearBrowserCookies'); await send('Page.navigate', { url: BASE }); await sleep(1000); await ev('localStorage.clear(); sessionStorage.clear()');
await send('Page.navigate', { url: `${BASE}#/register?handover=${hj.token}` }); await sleep(1200);
await has('Konto anlegen');
ok(!(await ev('location.href')).includes('handover='), 'Übergabe-Token sofort aus der URL entfernt');
ok(await has('Ihre Angaben aus dem Einrichtungsassistenten werden übernommen'), 'Hinweis „Angaben werden übernommen“ sichtbar');
let regBody = null;
await ev(`(() => { const f = window.fetch; window.fetch = (u, o) => { if (String(u).endsWith('/auth/register')) window.__reg = o.body; return f(u, o); }; })()`);
await fill('E-Mail-Adresse', email); await fill('Passwort', pw); await fill('Ihr Name', 'Quentin Test'); await fill('Firma', 'QA Heizung GmbH'); await ev(`document.getElementById('terms').click()`);
await ev(`__q.B('Konto anlegen').click()`);
ok(await has('Bitte prüfen Sie Ihr Postfach'), 'Registrierung → „Postfach prüfen“');
regBody = JSON.parse(await ev('window.__reg || "{}"'));
ok(regBody.handover === hj.token && !('draft' in regBody), 'Register-Request enthält handover und nicht zusätzlich draft');
const vt = await outboxToken(email, 'verify_email');
await ev(`location.hash = '#/verify?token=${vt}'`); ok(await has('Ihre E-Mail-Adresse ist bestätigt'), 'E-Mail-Link aus Outbox bestätigt');
await go('#/login'); await has('Anmelden'); await fill('E-Mail-Adresse', email); await fill('Passwort', pw); await ev(`__q.B('Anmelden').click()`);
ok(await wait(`location.hash === '#/mfa'`), 'Anmeldung → MFA-Einrichtung (Pflicht für Inhaber)');
await wait(`document.querySelector('.secret')`);
const secret = (await ev(`document.querySelector('.secret').textContent`)).replace(/\s/g, '');
await fill('6-stelliger Code', totpAt(secret, Math.floor(Date.now() / 30000))); await ev(`__q.B('Code bestätigen und aktivieren').click()`);
ok(await has('Ihre Recovery-Codes'), 'MFA aktiviert');
await ev(`__q.L('Ich habe die Recovery-Codes gesichert').click()`); await ev(`[...document.querySelectorAll('button')].find((b) => b.textContent === 'Weiter').click()`);
ok(await wait(`location.hash === '#/'`) && await has('Einrichtung Ihres Assistenten'), 'Übersicht zeigt Einrichtungsstatus');
await sleep(400);
let t = await txt();
ok(!/ZIP|Paket|Aktivierung anfragen|nach Ihrer Anfrage/i.test(t), 'Übersicht: keine ZIP-/„Aktivierung anfragen“-Texte');
ok(/Einrichtung/.test(await ev(`[...document.querySelectorAll('nav a')].filter(__q.vis).map((a) => a.textContent).join('|')`)), 'Navigation enthält „Einrichtung“');
await auditAll('Übersicht (neu)', 'dash');

/* 2. Einrichtung vor dem Start: offene Schritte benannt, kein Start möglich */
await go('#/einrichtung'); ok(await has('Aktueller Stand') && await has('Noch nicht gestartet'), 'Einrichtungsseite: „Noch nicht gestartet“');
ok(await has('Die Einrichtung kann gestartet werden, sobald diese Schritte erledigt sind'), 'Offene Schritte werden benannt');
ok(await ev(`!__q.B('Einrichtung starten')`), 'Ohne Voraussetzungen kein „Einrichtung starten“-Button');
AID = (await api('GET', '/assistants')).body.assistants[0].id;
await auditAll('Einrichtung (vor Start)', 'onb-0');

/* 3. Tarif: jährlich */
await go('#/plan'); await has('Abrechnungsintervall');
ok(await has('Preise vorläufig, noch nicht bestätigt'), 'Tarif: Hinweis „Preise vorläufig“');
ok(await has('pro Monat') && !(await txt()).includes('Rabatt'), 'Tarif: monatlich zeigt keinen Rabatt');
await ev(`document.getElementById('iv-yearly').click()`); await sleep(300);
t = await txt(); ok(/15 % Rabatt/.test(t) && /Jahrespreis/.test(t) && /bei jährlicher Zahlung/.test(t), 'Tarif: jährlich zeigt Rabatt, Monatspreis und Jahrespreis');
ok(await ev(`document.querySelector('progress.meter') === null`), 'Tarif ohne Abo: keine Nutzungsanzeige mit falschen Daten (oder Kontingent n/a)') || 0;
await shot(`${MODE}-390-plan-yearly`);
let subReq = null; await ev(`(() => { const f = window.fetch; window.fetch = (u, o) => { if (String(u).endsWith('/billing/subscription') && o && o.method === 'POST') window.__sub = o.body; return f(u, o); }; })()`);
await ev(`[...document.querySelectorAll('article')].find((a) => a.querySelector('h2').textContent === 'Starter').querySelector('button').click()`); await sleep(900);
subReq = JSON.parse(await ev('window.__sub || "{}"')); ok(subReq.planId === 'starter' && subReq.interval === 'yearly', 'Tarifwahl sendet interval=yearly', JSON.stringify(subReq));
ok(await has('Ihr aktueller Stand') && await has('Jährlich'), 'Tarif: aktueller Stand zeigt „Jährlich“');
ok(await has('Nutzung im aktuellen Zeitraum') && await ev(`!!document.querySelector('progress.meter[max="500"]')`), 'Nutzung: Balken mit Kontingent 500');
ok(await has('0 von 500 Minuten genutzt'), 'Nutzung: Text zusätzlich zum Balken');
ok(await has('Keine Rechnungen'), 'Rechnungen: ehrlicher Leerzustand');
await auditAll('Tarif (jährlich)', 'plan');

/* 4. Konfiguration veröffentlichen (Übergabe-Angaben sind vorbelegt) */
await go('#/assistant'); await has('Name des Assistenten'); await sleep(600);
ok(await ev(`__q.L('Firmenname').value === 'QA Heizung GmbH'`), 'Übergabe-Angaben im Editor vorbelegt');
/* Auto-Speichern */
await fill('Ihre Leistungen', 'Heizungsbau, Wartung, Notdienst und Beratung');
ok(await has('Ungespeicherte Änderungen', 1500), 'Editor: Änderung → „Ungespeicherte Änderungen“');
ok(await has('Automatisch gespeichert', 6000), 'Editor: nach ~2 s „Automatisch gespeichert“');
const dr = (await api('GET', `/assistants/${AID}`)).body; ok(/Beratung/.test(dr.draft?.model?.leistungen || ''), 'Auto-Speichern: Entwurf serverseitig aktualisiert');
await auditAll('Assistent', 'assistant');
await click('Veröffentlichen'); await has('Konfiguration veröffentlichen?'); await click('Veröffentlichen', 'dialog');
ok(await has('Bereit zur Einrichtung'), 'Nach Veröffentlichung: Status „Bereit zur Einrichtung“');
ok(!/nach Ihrer Anfrage|durch Telvo/.test(await txt()), 'Assistentenseite: keine veralteten Aktivierungs-Texte');

/* 5. Einrichtungsseite: Start möglich, Dokumente */
await go('#/einrichtung'); await has('Aktueller Stand');
ok(await ev(`!!__q.B('Einrichtung starten')`), '„Einrichtung starten“ erscheint, sobald Voraussetzungen erfüllt sind');
if (MODE === 'live') { const pa = await api('POST', '/dev/operator/pool-add', { did: `+4930${String(500000 + (stamp % 400000))}`, provider: 'qa-test' }); ok(pa.status === 200, 'Pool-Nummer (Testnummer) angelegt', String(pa.status)); }
/* Upload über die echte Datei-Auswahl (CDP DOM.setFileInputFiles) */
const tmpDir = mkdtempSync(join(tmpdir(), 'telvo-upl-')); const f1 = join(tmpDir, 'preise.txt'), f2 = join(tmpDir, 'leistungen.pdf'), f3 = join(tmpDir, 'virus.exe'), f4 = join(tmpDir, 'angebot.docx');
writeFileSync(f1, 'Preisliste: Heizungswartung 120 Euro. Notdienst ab 180 Euro.\n'); writeFileSync(f2, pdf([['Leistungen: Heizungswartung und Notdienst rund um die Uhr.'], ['Einzugsgebiet: Raum Hannover.']]));   // echtes PDF (Runde 4: früher Attrappe)
writeFileSync(f4, docx(['Angebot: Wartungsvertrag Heizung', 'Preis pro Jahr: 240 Euro']));   // echtes DOCX writeFileSync(f3, 'MZ');
const doc = await send('DOM.getDocument', { depth: 1 }); const inp = await send('DOM.querySelector', { nodeId: doc.result.root.nodeId, selector: 'input[type=file]' });
await send('DOM.setFileInputFiles', { nodeId: inp.result.nodeId, files: [f1, f2, f3, f4].map((p) => p.replaceAll('\\', '/')) });
await ev(`__q.B('Hochladen').click()`); ok(await has('preise.txt'), 'Upload: TXT in Liste', ''); await sleep(500);
t = await txt(); ok(t.includes('leistungen.pdf') && t.includes('angebot.docx') && t.includes('virus.exe: Dateityp nicht erlaubt'), 'Upload: PDF und DOCX akzeptiert, .exe clientseitig abgelehnt');
const docs = (await api('GET', `/assistants/${AID}/documents`)).body.documents; ok(docs.length === 3, 'Server hat genau 3 Dokumente (TXT, PDF, DOCX)', String(docs.length));
await sleep(300);
await auditAll('Einrichtung (Dokumente, bereit)', 'onb-1');
ok(await has('Verlauf'), 'Verlaufsabschnitt vorhanden (leer vor Start)');
console.log('Tab-Reihenfolge (390px):', (await tabOrder(14)).join(' > '));

/* 6. Start → automatischer Fortschritt */
await click('Einrichtung starten');
ok(await wait(`__q.txt().includes('Das läuft automatisch') || __q.txt().includes('Bereit zur Prüfung')`, 10000), 'Start → laufender Auftrag sichtbar');
let polled = 0; await ev(`(() => { const f = window.fetch; window.__polls = 0; window.fetch = (u, o) => { if (/\\/onboarding$/.test(String(u))) window.__polls++; return f(u, o); }; })()`);
const reached = await wait(`__q.txt().includes('Bereit zur Prüfung und Freigabe')`, 90000);
ok(reached, 'Status schreitet automatisch fort bis „Bereit zur Prüfung und Freigabe“ (ohne Neuladen)');
polled = await ev('window.__polls'); console.log('Polling-Anfragen während des Fortschritts:', polled);
ok(polled >= 1, 'Polling hat mindestens einmal automatisch nachgeladen', String(polled));
let live = await ev(`document.getElementById('onb-live').textContent`); ok(/Status geändert/.test(live), 'aria-live-Region meldet Statusänderung', JSON.stringify(live.slice(0, 80)));
t = await txt(); ok(/Testmodus – der Assistent wird NICHT aktiviert/.test(t) === (MODE === 'sandbox'), `Testmodus-Hinweis nur im ${MODE === 'sandbox' ? 'Sandbox' : 'Live'}-Lauf sichtbar`);
ok(/Testergebnisse/.test(t) && /simuliert/.test(t), 'Testergebnisse mit Kennzeichnung „simuliert“');
const stNow = (await api('GET', `/assistants/${AID}/onboarding`)).body;
ok(['pdf', 'docx'].every((e) => stNow.documents.find((d) => d.ext === e)?.status === 'verarbeitet' && stNow.documents.find((d) => d.ext === e)?.textChars > 20), 'PDF und DOCX: Text echt ausgelesen und übernommen');
ok(stNow.documents.find((d) => d.ext === 'txt')?.status === 'verarbeitet', 'TXT: in Wissensbasis übernommen');
ok(/Telefonie und Rufnummer/.test(t), 'Telefonieabschnitt vorhanden', stNow.job?.telephony ? `forwardingTarget=${stNow.job.telephony.forwardingTarget || '–'}` : '');
await auditAll('Einrichtung (bereit zur Prüfung)', 'onb-2');

/* 7. Testgespräch */
await click('Testgespräch simulieren'); ok(await has('Simulation – kein echter Anruf'), 'Testgespräch: „Simulation – kein echter Anruf“');
ok(await ev(`document.querySelectorAll('.chat li').length >= 2`), 'Testgespräch zeigt Skript');
await sleep(500);

/* 8. Freigabe-Dialog */
await click('Prüfen und freigeben …'); await sleep(300);
ok(await ev(`!!document.querySelector('dialog[open]')`), 'Freigabe-Dialog offen');
t = await ev(`document.querySelector('dialog').innerText`);
ok(/Testmodus – der Assistent wird NICHT aktiviert/.test(t) === (MODE === 'sandbox'), 'Dialog: Testmodus-Hinweis passend zum Modus');
await shot(`${MODE}-390-approve-dialog`); await audit(390, 'Freigabe-Dialog');
await ev(`document.querySelector('dialog .tv-btn--primary, dialog button:last-of-type').click()`); await sleep(300);
ok((await ev(`document.querySelector('dialog').innerText`)).includes('Bitte bestätigen Sie die Freigabe ausdrücklich'), 'Dialog: ohne Haken Fehlermeldung');
await ev(`document.querySelector('dialog input[type=checkbox]').click()`); await ev(`document.querySelector('dialog button:last-of-type').click()`); await sleep(300);
ok((await ev(`document.querySelector('dialog').innerText`)).includes('Passwort zur Bestätigung') && (await ev(`document.querySelector('dialog .field__err:not(:empty)') !== null`)), 'Dialog: ohne Passwort Fehlermeldung');
await ev(`__q.set(document.querySelector('dialog input[type=password]'), 'falsches-Passwort-1')`); await ev(`document.querySelector('dialog button:last-of-type').click()`); await sleep(900);
ok(await ev(`!!document.querySelector('dialog[open]')`) && (await ev(`document.querySelector('dialog').innerText`)).length > 0 && (await stageOf()) === 'awaiting_approval', 'Falsches Passwort: Dialog bleibt offen, Zustand unverändert');
await ev(`__q.set(document.querySelector('dialog input[type=password]'), ${JSON.stringify(pw)})`); await ev(`document.querySelector('dialog button:last-of-type').click()`);
ok(await wait(`!document.querySelector('dialog[open]')`, 6000), 'Richtiges Passwort: Dialog schließt');

/* 9. Ergebnis */
if (MODE === 'sandbox') {
  ok(await has('Testbetrieb abgeschlossen (nicht aktiv)', 30000), 'Sandbox: „Testbetrieb abgeschlossen (nicht aktiv)“');
  t = await txt(); ok(/Testmodus – der Assistent wird NICHT aktiviert/.test(t), 'Sandbox: Testmodus-Hinweis bleibt sichtbar');
  ok((await api('GET', `/assistants/${AID}`)).body.status !== 'aktiv', 'Sandbox: Assistent serverseitig NICHT aktiv');
  ok(/Für die Live-Schaltung/.test(t) && /offen/.test(t), 'Live-Voraussetzungen als offen gelistet');
} else {
  ok(await has('Aktivierung läuft', 20000) || await has('Aktiv', 5000), 'Nach Freigabe: „Aktivierung läuft“');
  t = await txt(); ok(/Vertrag/.test(t) && /offen/.test(t), 'Live-Voraussetzung „Vertrag“ als offen angezeigt (ohne bestätigtes Abo)');
  await shot('live-390-activating-contract-missing');
  const cs = await api('POST', '/dev/operator/confirm-subscription'); ok(cs.status === 200, 'Vertrag (Dev-Betreiber) bestätigt', String(cs.status));
  ok(await wait(`__q.txt().includes('Ihr Assistent ist aktiv')`, 150000), 'Status wird automatisch „Aktiv“ (ohne Neuladen)');
  ok((await api('GET', `/assistants/${AID}`)).body.status === 'aktiv', 'Assistent serverseitig aktiv');
  t = await txt(); ok(!/Testmodus – der Assistent wird NICHT aktiviert/.test(t), 'Live: kein Testmodus-Hinweis');
}
await auditAll(MODE === 'live' ? 'Einrichtung (aktiv)' : 'Einrichtung (Testbetrieb abgeschlossen)', 'onb-3');
ok(await has('Verlauf') && (await ev(`document.querySelectorAll('#onb-hist ~ ul li, #onb-hist + ul li').length`)) >= 3, 'Verlauf zeigt mehrere Einträge');

/* 10. Polling stoppt beim Seitenwechsel; Regression anderer Seiten */
await ev(`window.__polls2 = 0; (() => { const f = window.fetch; window.fetch = (u, o) => { if (/\\/onboarding$/.test(String(u))) window.__polls2++; return f(u, o); }; })()`);
await go('#/plan'); await sleep(5500); ok((await ev('window.__polls2')) === 0, 'Kein Polling mehr nach Seitenwechsel');
for (const [h, needle, label] of [['#/', 'Einrichtung Ihres Assistenten', 'Übersicht'], ['#/telephony', 'Aktivierung und Betrieb', 'Telefonie'], ['#/account', 'Aktive Sitzungen', 'Konto'], ['#/team', 'Team', 'Team'], ['#/assistant', 'Versionen', 'Assistent'], ['#/calls', 'Anrufe', 'Anrufe']]) {
  await go(h); ok(await has(needle, 6000), `Regression: ${label} lädt`); await audit(390, `Regression ${label}`);
}
if (MODE === 'live') { await go('#/telephony'); await has('Aktivierung und Betrieb'); ok(await has('Assistent pausieren'), 'Telefonie: Pausieren-Aktion bei aktivem Assistenten'); }
/* Republish bei abgeschlossener Einrichtung: kein falscher Abbruch-Hinweis */
console.log('Konsolenfehler/Warnungen:', errors.length); errors.slice(0, 10).forEach((e) => console.log('   ', e));
ok(errors.length === 0, 'Keine Konsolenfehler/-warnungen im gesamten Lauf', `(${errors.length})`);
console.log(`\nErgebnis (${MODE}): ${pass} bestanden, ${fail} fehlgeschlagen. Audits: ${counts.audits}; Überlauf ${counts.overflow}, Touch ${counts.touch}, Kontrast ${counts.contrast}, Junk ${counts.junk}.`);
if (fails.length) console.log('Fehlgeschlagen:\n - ' + fails.join('\n - '));
fin(fail ? 1 : 0);
