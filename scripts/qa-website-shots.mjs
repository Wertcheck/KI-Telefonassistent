// Visual-QA der Website: Screenshots in denselben Zuschnitten wie die Vorher-Aufnahmen (artifacts/qa/telvo/redesign/vorher/website/).
// Aufruf: node scripts/qa-website-shots.mjs [dist-Ordner] [Ausgabeordner] [Browser-Pfad]
// Viewports: mobile 390x844 (Touch), tablet 768x1024, desktop 1440x900. Seiten als Full-Page; Wizard je Schritt 1-6; Mobilmenü als Viewport-Aufnahme.
// Zusätzlich je Seite/Viewport: horizontaler Überlauf, Konsolenfehler, Anzahl h1 (Ausgabe als Zusammenfassung, Exit 1 bei Befund).
import { spawn } from 'node:child_process';
import { mkdir, writeFile, mkdtemp } from 'node:fs/promises';
import { existsSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';

const dist = path.resolve(process.argv[2] || 'dist');
const out = process.argv[3] || 'artifacts/qa/telvo/redesign/nachher/website';
const exe = process.argv[4] || ['C:/Program Files/Google/Chrome/Application/chrome.exe', 'C:/Program Files (x86)/Microsoft/Edge/Application/msedge.exe'].find(existsSync);
await mkdir(out, { recursive: true });
const WEB = 4500 + Math.floor(Math.random() * 300), DBG = 9700 + Math.floor(Math.random() * 300);
const VP = [['mobile', 390, 844], ['tablet', 768, 1024], ['desktop', 1440, 900]];
const PAGES = ['index', 'kontakt', 'impressum', 'datenschutz', 'agb', 'avv', 'ki-und-aufzeichnung'];
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

const srv = spawn('node', ['scripts/serve.mjs'], { env: { ...process.env, PORT: WEB, DIST: dist }, stdio: 'ignore' });
const profile = await mkdtemp(path.join(os.tmpdir(), 'telvo-shots-'));
const br = spawn(exe, ['--headless=new', `--remote-debugging-port=${DBG}`, `--user-data-dir=${profile}`, '--no-first-run', '--disable-gpu', '--mute-audio', 'about:blank'], { stdio: 'ignore' });
const kill = () => { try { srv.kill(); } catch {} try { br.kill(); } catch {} };
process.on('exit', kill);
let ver; for (let i = 0; i < 25 && !ver; i++) { try { ver = await (await fetch(`http://127.0.0.1:${DBG}/json/version`)).json(); } catch { await sleep(400); } }
if (!ver) { console.error('Browser nicht erreichbar'); kill(); process.exit(2); }

class CDP {
  constructor(ws) { this.ws = ws; this.id = 0; this.cb = new Map(); this.ev = []; ws.onmessage = (m) => { const d = JSON.parse(m.data); if (d.id && this.cb.has(d.id)) { const { res, rej } = this.cb.get(d.id); this.cb.delete(d.id); d.error ? rej(new Error(d.error.message)) : res(d.result); } else if (d.method) this.ev.forEach((f) => f(d)); }; }
  send(method, params = {}, sessionId) { const id = ++this.id; this.ws.send(JSON.stringify({ id, method, params, sessionId })); return new Promise((res, rej) => this.cb.set(id, { res, rej })); }
}
const ws = new WebSocket(ver.webSocketDebuggerUrl); await new Promise((r) => (ws.onopen = r)); const cdp = new CDP(ws);
const problems = []; let shots = 0;

async function open(w, h) {
  const { targetId } = await cdp.send('Target.createTarget', { url: 'about:blank' });
  const { sessionId } = await cdp.send('Target.attachToTarget', { targetId, flatten: true });
  const S = (m, p) => cdp.send(m, p, sessionId);
  const errs = [];
  cdp.ev.push((d) => {
    if (d.sessionId !== sessionId) return;
    if (d.method === 'Runtime.exceptionThrown') errs.push('exception: ' + (d.params.exceptionDetails.exception?.description || d.params.exceptionDetails.text));
    if (d.method === 'Runtime.consoleAPICalled' && ['error', 'warning'].includes(d.params.type)) errs.push('console.' + d.params.type + ': ' + d.params.args.map((a) => a.value ?? a.description).join(' '));
  });
  await S('Runtime.enable'); await S('Page.enable');
  await S('Emulation.setDeviceMetricsOverride', { width: w, height: h, deviceScaleFactor: 1, mobile: w < 768, screenWidth: w, screenHeight: h });
  if (w < 768) await S('Emulation.setTouchEmulationEnabled', { enabled: true });
  const ev = async (expr) => { const r = await S('Runtime.evaluate', { expression: expr, awaitPromise: true, returnByValue: true }); if (r.exceptionDetails) throw new Error(r.exceptionDetails.exception?.description || 'eval'); return r.result.value; };
  const goto = async (url) => { const loaded = new Promise((r) => { const f = (d) => { if (d.sessionId === sessionId && d.method === 'Page.loadEventFired') r(); }; cdp.ev.push(f); }); await S('Page.navigate', { url }); await Promise.race([loaded, sleep(10000)]); await sleep(900); };
  const shot = async (file, full = true) => { const r = await S('Page.captureScreenshot', { format: 'png', captureBeyondViewport: full }); await writeFile(`${out}/${file}.png`, Buffer.from(r.data, 'base64')); shots++; };
  return { ev, goto, shot, S, errs, close: () => cdp.send('Target.closeTarget', { targetId }) };
}
/* Reveal-Elemente vorab sichtbar machen (Full-Page-Aufnahme scrollt nicht), danach wieder nach oben */
const settle = async (p) => { await p.ev(`(async()=>{const h=document.documentElement.scrollHeight;for(let y=0;y<h;y+=Math.max(300,innerHeight*.6)){scrollTo({top:y,behavior:'instant'});await new Promise(r=>setTimeout(r,160))}scrollTo({top:0,behavior:'instant'});await new Promise(r=>setTimeout(r,1800))})()`); };
const audit = (p) => p.ev(`({hs:document.documentElement.scrollWidth-innerWidth,h1:document.querySelectorAll('h1').length})`);
const setVal = (p, id, val) => p.ev(`(()=>{const e=document.getElementById(${JSON.stringify(id)});e.value=${JSON.stringify(val)};e.dispatchEvent(new Event('input',{bubbles:true}));e.dispatchEvent(new Event('change',{bubbles:true}))})()`);
const next = async (p) => { await p.ev(`document.querySelector('[data-next]').click()`); await sleep(450); };

for (const [name, w, h] of VP) {
  console.log(`== ${name} ${w}x${h}`);
  for (const pg of PAGES) {
    const p = await open(w, h);
    await p.goto(`http://localhost:${WEB}/${pg === 'index' ? '' : pg + '.html'}`);
    await settle(p);
    const a = await audit(p);
    if (a.hs > 0) problems.push(`${pg}-${name}: horizontaler Überlauf ${a.hs}px`);
    if (a.h1 !== 1) problems.push(`${pg}-${name}: ${a.h1} h1`);
    if (p.errs.length) problems.push(`${pg}-${name}: ${p.errs.join(' | ')}`);
    await p.shot(`${pg}-${name}`);
    if (pg === 'index' && w < 1000) {
      await p.ev("scrollTo({top:0,behavior:'instant'})"); await sleep(400);
      await p.ev(`document.querySelector('[data-menu-toggle]').click()`); await sleep(500);
      await p.shot(`index-mobilmenue-${name}`, false);
    }
    await p.close();
  }
  // Wizard: Schritte 1-6 (Vorschau-Build ohne API; Eingaben nur lokal)
  const p = await open(w, h);
  await p.goto(`http://localhost:${WEB}/einrichtung.html`);
  await p.ev('localStorage.clear()'); await p.goto(`http://localhost:${WEB}/einrichtung.html`);
  await p.shot(`einrichtung-schritt1-${name}`);
  await setVal(p, 'firma', 'Muster Heizungsbau GmbH'); await setVal(p, 'kontakt_name', 'Erika Muster'); await setVal(p, 'kontakt_email', 'erika@muster-heizung.example');
  await p.ev(`(()=>{const i=document.getElementById('branche_q');i.focus();i.click();})()`); await sleep(150);
  await p.ev(`document.querySelector('#branche_lb [data-value="handwerk"]').click()`); await sleep(150);
  await next(p);
  await setVal(p, 'leistungen', 'Heizungsbau, Wartung, Notdienst'); await p.shot(`einrichtung-schritt2-${name}`);
  await next(p); await p.shot(`einrichtung-schritt3-${name}`);
  await next(p); await p.shot(`einrichtung-schritt4-${name}`);
  await next(p); await p.shot(`einrichtung-schritt5-${name}`);
  await setVal(p, 'nummer_wert', '+49 40 1234567'); await next(p); await sleep(300);
  await p.shot(`einrichtung-schritt6-${name}`);
  const a = await audit(p); if (a.hs > 0) problems.push(`einrichtung-${name}: horizontaler Überlauf ${a.hs}px`);
  if (p.errs.length) problems.push(`einrichtung-${name}: ${p.errs.join(' | ')}`);
  await p.close();
}
console.log(`Screenshots: ${shots} → ${out}`);
console.log(problems.length ? 'BEFUNDE:\n- ' + problems.join('\n- ') : 'Keine Befunde (Überlauf, h1, Konsole).');
kill();
process.exit(problems.length ? 1 : 0);
