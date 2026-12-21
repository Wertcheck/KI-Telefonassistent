import { spawn } from 'node:child_process';
import { mkdtempSync, writeFileSync, mkdirSync } from 'node:fs'; import { tmpdir } from 'node:os'; import { join } from 'node:path';
import { totpAt } from '../server/core/security.mjs';
import { contrastFn } from './qa-contrast-fn.mjs';
export { totpAt };
export const BASE = process.env.PORTAL || 'http://localhost:4173/portal/', API = process.env.API || 'http://localhost:8787/api/v1';
const ORIGIN = new URL(BASE).origin;
export const SHOTS = (process.env.SHOTS || 'artifacts/qa/telvo/portal-audit/').replace(/\\/g, '/'); mkdirSync(SHOTS, { recursive: true });
export const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
export async function start(port = 9420 + Math.floor(Math.random() * 60)) {
  const prof = mkdtempSync(join(tmpdir(), 'telvo-ux-'));
  const ch = spawn(process.env.CHROME || 'C:/Program Files/Google/Chrome/Application/chrome.exe', ['--headless=new', `--remote-debugging-port=${port}`, `--user-data-dir=${prof}`, '--no-first-run', '--disable-gpu', 'about:blank'], { stdio: 'ignore' });
  let targets; for (let i = 0; i < 50; i++) { try { targets = await (await fetch(`http://127.0.0.1:${port}/json`)).json(); if (targets.length) break; } catch {} await sleep(200); }
  const page = targets.find((t) => t.type === 'page'); const ws = new WebSocket(page.webSocketDebuggerUrl); await new Promise((r) => ws.addEventListener('open', r));
  let id = 0; const pend = new Map(); const errors = [];
  ws.addEventListener('message', (e) => { const m = JSON.parse(e.data); if (m.id && pend.has(m.id)) { pend.get(m.id)(m); pend.delete(m.id); }
    if (m.method === 'Runtime.exceptionThrown') errors.push('exception: ' + (m.params.exceptionDetails.exception?.description || m.params.exceptionDetails.text));
    if (m.method === 'Runtime.consoleAPICalled' && ['error', 'warning'].includes(m.params.type)) errors.push('console.' + m.params.type + ': ' + m.params.args.map((a) => a.value ?? a.description).join(' '));
    if (m.method === 'Log.entryAdded' && m.params.entry.level === 'error') errors.push('log: ' + m.params.entry.text + ' ' + (m.params.entry.url || '')); });
  const send = (method, params = {}) => new Promise((r) => { const i = ++id; pend.set(i, r); ws.send(JSON.stringify({ id: i, method, params })); });
  const ev = async (expr) => { const r = await send('Runtime.evaluate', { expression: expr, awaitPromise: true, returnByValue: true }); if (r.result.exceptionDetails) throw new Error((r.result.exceptionDetails.exception?.description || 'eval') + '\n' + expr.slice(0, 200)); return r.result.result.value; };
  await send('Runtime.enable'); await send('Page.enable'); await send('Network.enable'); await send('Log.enable'); await send('DOM.enable');
  await send('Page.addScriptToEvaluateOnNewDocument', { source: `(() => {
  const vis = (e) => !!(e.offsetWidth || e.offsetHeight || e.getClientRects().length);
  window.__q = {
    L: (t) => { document.querySelectorAll('details.sect:not([open])').forEach((d) => { d.open = true; }); const l = [...document.querySelectorAll('label,legend')].filter(vis).find((x) => x.textContent.trim().startsWith(t)); if (!l) return null; return l.htmlFor ? document.getElementById(l.htmlFor) : l.querySelector('input,select,textarea') || l.parentElement.querySelector('input,select,textarea'); },
    B: (t, scope) => (document.querySelectorAll('details.sect:not([open])').forEach((d) => { d.open = true; }), [...(scope || document).querySelectorAll('button,a.btn,a.chip,a,summary')].filter(vis).find((x) => x.textContent.trim() === t || x.getAttribute('aria-label') === t) || null),
    set: (el, v) => { const p = el.tagName === 'TEXTAREA' ? HTMLTextAreaElement.prototype : el.tagName === 'SELECT' ? HTMLSelectElement.prototype : HTMLInputElement.prototype; Object.getOwnPropertyDescriptor(p, 'value').set.call(el, v); el.dispatchEvent(new Event('input', { bubbles: true })); el.dispatchEvent(new Event('change', { bubbles: true })); },
    txt: () => document.body.innerText, vis };
  })()` });
  const o = { send, ev, errors, ch, ws, sleep };
  o.wait = async (expr, ms = 8000) => { const t = Date.now(); while (Date.now() - t < ms) { try { if (await ev(expr)) return true; } catch {} await sleep(120); } return false; };
  o.txt = () => ev('__q.txt()');
  o.has = (s, ms = 6000) => o.wait(`__q.txt().includes(${JSON.stringify(s)})`, ms);
  o.fill = async (label, v) => { const r = await ev(`(() => { const e = __q.L(${JSON.stringify(label)}); if (!e) return false; __q.set(e, ${JSON.stringify(v)}); return true; })()`); if (!r) throw new Error('Feld nicht gefunden: ' + label); };
  o.click = async (label, scope) => { const r = await ev(`(() => { const e = __q.B(${JSON.stringify(label)}${scope ? ', document.querySelector(' + JSON.stringify(scope) + ')' : ''}); if (!e) return false; e.click(); return true; })()`); if (!r) throw new Error('Button nicht gefunden: ' + label); await sleep(200); };
  o.go = async (hash) => { await ev(`location.hash = ${JSON.stringify(hash)}`); await sleep(500); };
  o.vp = (w, h) => send('Emulation.setDeviceMetricsOverride', { width: w, height: h, deviceScaleFactor: 1, mobile: w < 700 });
  o.shot = async (n) => { const r = await send('Page.captureScreenshot', { format: 'png' }); writeFileSync(SHOTS + n + '.png', Buffer.from(r.result.data, 'base64')); return SHOTS + n + '.png'; };
  o.audit = async () => ev(`(() => { const out = {}; out.hs = document.documentElement.scrollWidth - innerWidth;
    out.small = []; for (const e of document.querySelectorAll('button,.btn,.tab,.navlink,.chip,input:not([type=checkbox]):not([type=radio]),select,textarea,summary,.choice')) { if (!__q.vis(e) || e.closest('[hidden]')) continue; const r = e.getBoundingClientRect(); if (r.height < 43.5 || (r.width < 43.5 && !e.matches('input'))) out.small.push(e.tagName + '.' + e.className + ' "' + (e.textContent||e.name||'').trim().slice(0,25) + '" ' + Math.round(r.width) + 'x' + Math.round(r.height)); }
    out.contrast = (${contrastFn})(); return out; })()`);
  o.fresh = async (url = BASE) => { await send('Network.clearBrowserCookies'); await send('Page.navigate', { url }); await sleep(1000); await ev('localStorage.clear(); sessionStorage.clear()'); await send('Page.navigate', { url }); await sleep(1200); };
  o.close = () => { try { ws.close(); } catch {} try { ch.kill(); } catch {} };
  o.api = async (method, path, body, cookie) => { const r = await ev(`(async () => { const r = await fetch(${JSON.stringify(API + path)}, { method: ${JSON.stringify(method)}, credentials: 'include', headers: { 'content-type': 'application/json', ...(sessionStorage.getItem('telvo-mandant') ? { 'x-tenant-id': sessionStorage.getItem('telvo-mandant') } : {}) }, body: ${body === undefined ? 'undefined' : JSON.stringify(JSON.stringify(body))} }); let j = null; try { j = await r.json(); } catch {} return { status: r.status, body: j }; })()`); return r; };
  return o;
}
export const outbox = async (to) => { for (let i = 0; i < 20; i++) { const r = await (await fetch(`${API}/dev/outbox?to=${encodeURIComponent(to)}`)).json(); if (r.mails.length) return r.mails; await sleep(250); } return []; };
import { TelvoModel } from '../server/core/model.mjs';
export const PW = 'Telvo-QA-Passwort-9!';
export const mkModel = (email, over = {}) => { const m = TelvoModel.create(); m.unternehmen = { ...m.unternehmen, name: 'UX Heizung GmbH', branche: 'handwerk', ansprechpartner: 'Uta Test', email }; m.leistungen = 'Heizungsbau, Wartung und Notdienst'; m.verhalten.begruessung = 'Guten Tag, UX Heizung GmbH, wie kann ich helfen?'; m.rufnummer = { variante: 'weiterleitung', bestehendeNummer: '+49 511 1234567' }; return { ...m, ...over }; };
// Gemeinsame Hilfen für scripts/qa-portal-runde4.mjs (Chrome per DevTools-Protokoll, ohne Playwright).
/** Registriert Owner (Übergabe-Token), bestätigt E-Mail, richtet MFA ein. Browser danach angemeldet auf '#/'. */
export async function signup(b, tag = 'x') {
  const email = `ux-${tag}-${Date.now()}@example.test`;
  const ho = await (await fetch(`${API}/onboarding/handover`, { method: 'POST', headers: { 'content-type': 'application/json', origin: ORIGIN }, body: JSON.stringify({ model: mkModel(email) }) })).json();
  await b.fresh(); await b.go(`#/register?handover=${ho.token}`); await b.has('Konto anlegen');
  await b.fill('E-Mail-Adresse', email); await b.fill('Passwort', PW); await b.fill('Ihr Name', 'Uta Test'); await b.fill('Firma', 'UX Heizung GmbH'); await b.ev(`document.getElementById('terms').click()`); await b.ev(`__q.B('Konto anlegen').click()`);
  await b.has('Bitte prüfen Sie Ihr Postfach'); const m = await outbox(email); const tok = /token=([\w-]+)/.exec(m.find((x) => /token=/.test(x.body_text)).body_text)[1];
  await b.ev(`location.hash='#/verify?token=${tok}'`); await b.has('bestätigt'); await b.go('#/login'); await b.has('Anmelden'); await b.fill('E-Mail-Adresse', email); await b.fill('Passwort', PW); await b.ev(`__q.B('Anmelden').click()`);
  await b.wait(`location.hash==='#/mfa'`); await b.wait(`document.querySelector('.secret')`);
  const secret = (await b.ev(`document.querySelector('.secret').textContent`)).replace(/\s/g, '');
  await b.fill('6-stelliger Code', totpAt(secret, Math.floor(Date.now() / 30000))); await b.ev(`__q.B('Code bestätigen und aktivieren').click()`); await b.has('Recovery-Codes');
  const codes = await b.ev(`[...document.querySelectorAll('.codes code')].map((c) => c.textContent)`);
  await b.ev(`__q.L('Ich habe die Recovery-Codes gesichert').click()`); await b.ev(`[...document.querySelectorAll('button')].find((x) => x.textContent === 'Weiter').click()`); await b.wait(`location.hash==='#/'`); await sleep(500);
  const aid = (await b.api('GET', '/assistants')).body.assistants[0].id;
  return { email, secret, codes, aid };
}
/** Tarif, Veröffentlichung, Pool-Nummer (nur Dev) – bereit zum Start. */
export async function ready(b, u, { plan = 'starter', interval = 'monthly', pool = true } = {}) {
  const r1 = await b.api('POST', '/billing/subscription', { planId: plan, interval });
  const pr = await b.api('POST', '/dev/operator/pool-add', { did: `+4930${String(600000 + (Date.now() % 390000))}`, provider: 'ux-test' }).catch(() => ({}));
  const g = await b.api('GET', `/assistants/${u.aid}`);
  const put = await b.api('PUT', `/assistants/${u.aid}/draft`, { model: g.body.draft?.model || mkModel(u.email) });
  const pub = await b.api('POST', `/assistants/${u.aid}/publish`, { note: 'UX' });
  return { sub: r1.status, pool: pr.status, put: put.status, pub: pub.status };
}
/** Nur lokale Dev-Datenbank: QA_PSQL = Befehl und Argumente, getrennt durch „|“, SQL wird als letztes Argument angehängt,
    z. B. `wsl|--|psql|-h|/tmp/telvo-pgtest|-p|5499|-U|postgres|-d|telvo_dev_ux|-At|-c`. Ohne Variable: null (Zustand „fehlgeschlagen“ wird dann übersprungen). */
import cp from 'node:child_process';
export const psql = (sql) => { const pre = process.env.QA_PSQL; if (!pre) return null; const [cmd, ...args] = pre.split('|'); return cp.execFileSync(cmd, [...args, sql], { encoding: 'utf8' }); };
/** Einladung als Owner (angemeldet) erzeugen → Token. */
export async function invite(b, role) { const email = `ux-${role}-${Date.now()}@example.test`; const inv = await b.api('POST', '/team/invitations', { email, role }); if (inv.status >= 300) throw new Error('Einladung: ' + JSON.stringify(inv)); const mails = await outbox(email); const itok = /token=([\w-]+)/.exec(mails.find((x) => /token=/.test(x.body_text)).body_text)[1]; return { email, itok }; }
export async function joinAs(b, { email, itok }, role) {
  await b.fresh(); await b.go('#/register'); await b.has('Konto anlegen');
  await b.fill('E-Mail-Adresse', email); await b.fill('Passwort', PW); await b.fill('Ihr Name', 'Mitglied ' + role); await b.fill('Firma', 'Fremde Firma'); await b.ev(`document.getElementById('terms').click()`); await b.ev(`__q.B('Konto anlegen').click()`);
  await b.has('Bitte prüfen Sie Ihr Postfach'); const m = (await outbox(email)).find((x) => x.template === 'verify_email'); const vt = /token=([\w-]+)/.exec(m.body_text)[1];
  await b.ev(`location.hash='#/verify?token=${vt}'`); await b.has('bestätigt');
  await b.go(`#/invite?token=${itok}`); await b.sleep(600);
  await b.go('#/login'); await b.has('Anmelden'); await b.fill('E-Mail-Adresse', email); await b.fill('Passwort', PW); await b.ev(`__q.B('Anmelden').click()`); await b.wait(`location.hash==='#/mfa'`); await b.wait(`document.querySelector('.secret')`);
  const secret = (await b.ev(`document.querySelector('.secret').textContent`)).replace(/\s/g, '');
  await b.fill('6-stelliger Code', totpAt(secret, Math.floor(Date.now() / 30000))); await b.ev(`__q.B('Code bestätigen und aktivieren').click()`); await b.has('Recovery-Codes');
  await b.ev(`__q.L('Ich habe die Recovery-Codes gesichert').click()`); await b.ev(`[...document.querySelectorAll('button')].find((x) => x.textContent === 'Weiter').click()`); await b.wait(`location.hash==='#/invite' || location.hash==='#/'`); await b.sleep(1500);
  const txt = await b.ev('document.body.innerText'); if (/Weiter zum Portal/.test(txt)) { await b.click('Weiter zum Portal'); await b.sleep(1500); }
  return { email };
}
