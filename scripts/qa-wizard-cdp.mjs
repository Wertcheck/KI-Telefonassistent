// Wizard-QA ohne Playwright (Chrome/Edge per DevTools-Protokoll). Ersetzt qa-wizard.mjs für den Wizard ohne ZIP.
// Aufruf: node scripts/qa-wizard-cdp.mjs [dist-Ordner] [Browser-Pfad]
// Umgebung: WIZ_API=http://localhost:8788/api/v1 (laufende Dev-API; aktiviert den Live-Teil, der Build muss mit TELVO_API_URL/TELVO_PORTAL_URL erstellt sein),
//           WIZ_PORT (Standard 4174, statischer Server; Origin muss in TELVO_ALLOWED_ORIGINS der API stehen).
// Prüft je Viewport (360/390/768/1280): Validierung, kompletter Durchlauf, Fortsetzen nach Neuladen, kein ZIP/Download/mailto/Datei-Input,
// Abschluss (ohne Anbindung: ehrliche Meldung, keine Anfrage; mit Dev-API: Token, Weiterleitung, Fehlerpfade 422/429/503/offline, Entwurf bleibt),
// danach per API: Registrierung mit handover → Angaben im Entwurf. Screenshots: artifacts/qa/telvo/r3/.
import { spawn } from 'node:child_process';
import { mkdir, writeFile, mkdtemp } from 'node:fs/promises';
import { existsSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';

const dist = path.resolve(process.argv[2] || 'dist');
const exe = process.argv[3] || ['C:/Program Files/Google/Chrome/Application/chrome.exe', 'C:/Program Files (x86)/Microsoft/Edge/Application/msedge.exe'].find(existsSync);
const API = process.env.WIZ_API || '';
const WEB = Number(process.env.WIZ_PORT) || 4174, DBG = 9500 + Math.floor(Math.random() * 300);
const out = 'artifacts/qa/telvo/r3'; await mkdir(out, { recursive: true });
const VP = [[360, 740], [390, 844], [768, 1024], [1280, 800]];
import { createHmac } from 'node:crypto';
const totp = (secret) => { const A = 'ABCDEFGHIJKLMNOPQRSTUVWXYZ234567'; let bits = ''; for (const ch of secret.replace(/=+$/, '').toUpperCase()) bits += A.indexOf(ch).toString(2).padStart(5, '0'); const key = Buffer.from(bits.match(/.{8}/g).map((b) => parseInt(b, 2))); const c = Buffer.alloc(8); c.writeBigUInt64BE(BigInt(Math.floor(Date.now() / 30000))); const h = createHmac('sha1', key).update(c).digest(); const o = h[19] & 15; return String(((h.readUInt32BE(o) & 0x7fffffff) % 1e6)).padStart(6, '0'); };
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

const srv = spawn('node', ['scripts/serve.mjs'], { env: { ...process.env, PORT: WEB, DIST: dist }, stdio: 'ignore' });
const profile = await mkdtemp(path.join(os.tmpdir(), 'telvo-wiz-'));
const br = spawn(exe, ['--headless=new', `--remote-debugging-port=${DBG}`, `--user-data-dir=${profile}`, '--no-first-run', '--disable-gpu', '--mute-audio', 'about:blank'], { stdio: 'ignore' });
const kill = () => { try { srv.kill(); } catch {} try { br.kill(); } catch {} };
process.on('exit', kill);
let ver; for (let i = 0; i < 25 && !ver; i++) { try { ver = await (await fetch(`http://127.0.0.1:${DBG}/json/version`)).json(); } catch { await sleep(400); } }
if (!ver) { console.error('Browser nicht erreichbar'); kill(); process.exit(2); }
console.log('Browser:', ver.Browser, '| Seite: http://localhost:' + WEB, '| API:', API || '(keine, Teil ohne Anbindung)');

class CDP {
  constructor(ws) { this.ws = ws; this.id = 0; this.cb = new Map(); this.ev = []; ws.onmessage = (m) => { const d = JSON.parse(m.data); if (d.id && this.cb.has(d.id)) { const { res, rej } = this.cb.get(d.id); this.cb.delete(d.id); d.error ? rej(new Error(d.error.message)) : res(d.result); } else if (d.method) this.ev.forEach((f) => f(d)); }; }
  send(method, params = {}, sessionId) { const id = ++this.id; this.ws.send(JSON.stringify({ id, method, params, sessionId })); return new Promise((res, rej) => this.cb.set(id, { res, rej })); }
}
const ws = new WebSocket(ver.webSocketDebuggerUrl); await new Promise((r) => (ws.onopen = r)); const cdp = new CDP(ws);
const problems = []; let checks = 0;
const ok = (cond, msg) => { checks++; if (!cond) { problems.push(msg); console.log('  FEHLER:', msg); } };

async function open(w, h) {
  const { targetId } = await cdp.send('Target.createTarget', { url: 'about:blank' });
  const { sessionId } = await cdp.send('Target.attachToTarget', { targetId, flatten: true });
  const S = (m, p) => cdp.send(m, p, sessionId);
  const errs = [], navs = [];
  const handlers = new Map();   // Fetch-Interception: Pfadteil -> Antwort
  cdp.ev.push((d) => {
    if (d.sessionId !== sessionId) return;
    if (d.method === 'Page.frameNavigated' && !d.params.frame.parentId) navs.push(d.params.frame.url + (d.params.frame.urlFragment || ''));
    if (d.method === 'Runtime.exceptionThrown') errs.push('exception: ' + (d.params.exceptionDetails.exception?.description || d.params.exceptionDetails.text));
    if (d.method === 'Runtime.consoleAPICalled' && d.params.type === 'error') errs.push('console.error: ' + d.params.args.map((a) => a.value ?? a.description).join(' '));
    if (d.method === 'Fetch.requestPaused') {
      const u = d.params.request.url; const h = [...handlers].find(([k]) => u.includes(k));
      if (h && d.params.request.method !== 'OPTIONS') S('Fetch.fulfillRequest', { requestId: d.params.requestId, responseCode: h[1].status, responseHeaders: [{ name: 'content-type', value: 'application/json' }, { name: 'access-control-allow-origin', value: '*' }], body: Buffer.from(JSON.stringify(h[1].body)).toString('base64') });
      else if (h) S('Fetch.fulfillRequest', { requestId: d.params.requestId, responseCode: 204, responseHeaders: [{ name: 'access-control-allow-origin', value: '*' }, { name: 'access-control-allow-headers', value: '*' }, { name: 'access-control-allow-methods', value: '*' }] });
      else S('Fetch.continueRequest', { requestId: d.params.requestId });
    }
  });
  await S('Runtime.enable'); await S('Page.enable'); await S('Network.enable');
  await S('Emulation.setDeviceMetricsOverride', { width: w, height: h, deviceScaleFactor: 1, mobile: w < 768, screenWidth: w, screenHeight: h });
  if (w < 768) await S('Emulation.setTouchEmulationEnabled', { enabled: true });
  // Beobachter vor jedem Seitenstart: Blob-/Download-Versuche und fetch-Aufrufe protokollieren
  await S('Page.addScriptToEvaluateOnNewDocument', { source: `window.__qa={blobs:0,clicks:[],fetches:[]};
    const cu=URL.createObjectURL;URL.createObjectURL=function(){window.__qa.blobs++;return cu.apply(this,arguments)};
    const oc=HTMLAnchorElement.prototype.click;HTMLAnchorElement.prototype.click=function(){window.__qa.clicks.push(this.getAttribute('download')||this.href);return oc.apply(this,arguments)};
    const of=window.fetch;window.fetch=function(u,o){window.__qa.fetches.push((o&&o.method||'GET')+' '+u);return of.apply(this,arguments)};` });
  const ev = async (expr) => { const r = await S('Runtime.evaluate', { expression: expr, awaitPromise: true, returnByValue: true }); if (r.exceptionDetails) throw new Error(r.exceptionDetails.exception?.description || 'eval'); return r.result.value; };
  const goto = async (url) => { const loaded = new Promise((r) => { const f = (d) => { if (d.sessionId === sessionId && d.method === 'Page.loadEventFired') r(); }; cdp.ev.push(f); }); await S('Page.navigate', { url }); await Promise.race([loaded, sleep(10000)]); await sleep(600); };
  const shot = async (file) => { const r = await S('Page.captureScreenshot', { format: 'jpeg', quality: 70 }); await writeFile(`${out}/${file}.jpg`, Buffer.from(r.data, 'base64')); };
  return { ev, goto, shot, errs, navs, S, handlers, close: () => cdp.send('Target.closeTarget', { targetId }) };
}

const step = (p) => p.ev(`(()=>{const s=[...document.querySelectorAll('.step')].find(n=>!n.hidden);return s?+s.dataset.step:0})()`);
const click = (p, sel) => p.ev(`document.querySelector(${JSON.stringify(sel)}).click()`);
const setVal = (p, id, val) => p.ev(`(()=>{const e=document.getElementById(${JSON.stringify(id)});e.value=${JSON.stringify(val)};e.dispatchEvent(new Event('input',{bubbles:true}));e.dispatchEvent(new Event('change',{bubbles:true}))})()`);
const overflow = (p) => p.ev('document.documentElement.scrollWidth-innerWidth');
const next = async (p) => { await click(p, '[data-next]'); await sleep(250); };

for (const [w, h] of VP) {
  console.log(`\n== ${w}x${h} ==`);
  const p = await open(w, h); const tag = `${w}x${h}`;
  await p.goto(`http://localhost:${WEB}/einrichtung.html`);
  await p.ev('localStorage.clear()'); await p.goto(`http://localhost:${WEB}/einrichtung.html`);
  const cfgNow = await p.ev(`({api:document.querySelector('[data-wizard-root]').dataset.apiUrl,portal:document.querySelector('[data-wizard-root]').dataset.portalUrl,preview:document.body.classList.contains('is-preview')})`);
  const live = !!(API && cfgNow.api && cfgNow.portal);
  if (API && !live) problems.push('WIZ_API gesetzt, aber der Build enthält keine API-/Portal-URL');

  // 1. Kein alter Ablauf
  const old = await p.ev(`({dl:document.querySelectorAll('a[download]').length,mail:document.querySelectorAll('a[href^="mailto:"]').length,file:document.querySelectorAll('input[type=file]').length,way:document.querySelectorAll('[data-way],.ways').length,btns:[...document.querySelectorAll('button,a')].map(b=>b.textContent).filter(t=>/ZIP|Paket|herunterladen|an Telvo senden|Mit Unterstützung/i.test(t)).length,txt:/\\bZIP\\b|Einrichtungspaket|an Telvo senden/.test(document.body.innerText)})`);
  ok(old.dl === 0 && old.mail === 0 && old.file === 0 && old.way === 0 && old.btns === 0 && !old.txt, `${tag}: Reste des alten Ablaufs: ${JSON.stringify(old)}`);
  ok(await step(p) === 1, `${tag}: Start nicht bei Schritt 1`);

  // 2. Validierung Schritt 1
  await next(p);
  ok(await step(p) === 1, `${tag}: Schritt 1 ließ leere Pflichtfelder durch`);
  ok(await p.ev(`['firma-e','branche-e','kontakt_name-e','kontakt_email-e'].every(i=>!document.getElementById(i).hidden)`), `${tag}: Fehlermeldungen Schritt 1 fehlen`);
  await setVal(p, 'firma', 'Muster Heizungsbau GmbH'); await setVal(p, 'kontakt_name', 'Erika Muster'); await setVal(p, 'kontakt_email', 'kaputt');
  await p.ev(`(()=>{const i=document.getElementById('branche_q');i.focus();i.click();})()`); await sleep(150);
  await p.ev(`document.querySelector('#branche_lb [data-value="handwerk"]').click()`); await sleep(150);
  await next(p); ok(await step(p) === 1 && !(await p.ev(`document.getElementById('kontakt_email-e').hidden`)), `${tag}: ungültige E-Mail nicht abgewiesen`);
  await setVal(p, 'kontakt_email', 'erika@muster-heizung.example'); await next(p);
  ok(await step(p) === 2, `${tag}: Weiter zu Schritt 2 fehlgeschlagen`);

  // 3. Schritt 2 Pflicht, dann Fortsetzen nach Neuladen
  await next(p); ok(await step(p) === 2 && !(await p.ev(`document.getElementById('leistungen-e').hidden`)), `${tag}: Leistungen nicht als Pflicht geprüft`);
  ok(await p.ev(`!!document.querySelector('#more-docs') && /Portal/.test(document.querySelector('#more-docs').innerText + document.querySelector('#more-docs').textContent)`), `${tag}: Dokumenten-Hinweis (Upload im Portal) fehlt`);
  await setVal(p, 'leistungen', 'Heizungsbau, Wartung, Notdienst');
  await p.goto(`http://localhost:${WEB}/einrichtung.html`);
  const restored = await p.ev(`({f:document.getElementById('firma').value,l:document.getElementById('leistungen').value,e:document.getElementById('kontakt_email').value,b:document.getElementById('branche_q').value,note:document.querySelector('[data-draft-note]').textContent})`);
  ok(restored.f === 'Muster Heizungsbau GmbH' && restored.l.includes('Notdienst') && restored.e.includes('@') && /Handwerk/i.test(restored.b), `${tag}: Entwurf nach Neuladen nicht wiederhergestellt ${JSON.stringify(restored)}`);
  ok(/wiederhergestellt/.test(restored.note), `${tag}: Hinweis zur Wiederherstellung fehlt`);
  // Nach Neuladen beginnt der Assistent wieder bei Schritt 1; durchklicken
  for (let i = 1; i <= 4; i++) await next(p);
  ok(await step(p) === 5, `${tag}: Schritt 5 nicht erreicht`);
  await next(p); ok(await step(p) === 5 && !(await p.ev(`document.getElementById('nummer_wert-e').hidden`)), `${tag}: Rufnummer bei Weiterleitung nicht als Pflicht geprüft`);
  await setVal(p, 'nummer_wert', '+49 40 1234567'); await next(p);
  const at = await step(p); ok(at === 6, `${tag}: Durchlauf endet bei Schritt ${at} statt 6 (Überlauf ${await overflow(p)}px)`);
  ok((await overflow(p)) <= 0, `${tag}: horizontaler Überlauf am Abschluss`);
  ok(await p.ev(`document.querySelector('[data-summary] dl').textContent.includes('Muster Heizungsbau GmbH')`), `${tag}: Zusammenfassung ohne Firmenname`);
  ok(await p.ev(`document.querySelector('[data-handover]').textContent.includes('Weiter zur Registrierung')`), `${tag}: Button „Weiter zur Registrierung“ fehlt`);
  ok(await p.ev(`!!document.querySelector('[name=consent]') && /2 Stunden/.test(document.querySelector('[name=consent]').parentElement.textContent) && /keine Dokumente/.test(document.querySelector('[name=consent]').parentElement.textContent) && !!document.querySelector('[name=consent]').parentElement.querySelector('a[href*="datenschutz"]')`), `${tag}: Einwilligungstext unvollständig`);
  await p.shot(`wizard-${tag}-abschluss`);

  // 4. Abschluss ohne Einwilligung
  await click(p, '[data-handover]'); await sleep(250);
  ok(!(await p.ev(`document.getElementById('consent-e').hidden`)), `${tag}: fehlende Einwilligung nicht gemeldet`);
  ok(!(await p.ev('__qa.fetches.some(f=>f.includes("handover"))')), `${tag}: Übergabe ohne Einwilligung gesendet`);
  await p.ev(`(()=>{const c=document.querySelector('[name=consent]');c.checked=true;c.dispatchEvent(new Event('change',{bubbles:true}))})()`);

  if (!live) {
    await click(p, '[data-handover]'); await sleep(500);
    const r = await p.ev(`({t:document.querySelector('[data-result]').textContent,hidden:document.querySelector('[data-result]').hidden,f:__qa.fetches.filter(f=>!f.includes('botcheck')),url:location.href,draft:!!localStorage.getItem('telvo-einrichtung-v2')})`);
    ok(!r.hidden && /nicht angeschlossen/.test(r.t) && /in diesem Browser gespeichert/.test(r.t), `${tag}: ehrliche Meldung fehlt: ${r.t}`);
    ok(r.f.length === 0, `${tag}: es wurde trotz fehlender Anbindung gesendet: ${r.f}`);
    ok(r.draft && r.url.includes('einrichtung.html') && !r.url.includes('handover'), `${tag}: Entwurf/URL nach nicht angeschlossenem Abschluss: ${JSON.stringify(r)}`);
    await p.shot(`wizard-${tag}-ohne-anbindung`);
  } else {
    const handoverBtn = '[data-handover]';
    // Fehlerpfade mit abgefangenen Antworten
    for (const [status, body, re] of [[422, { error: 'validierung', message: 'Angaben ungültig' }, /nicht akzeptiert/], [429, { error: 'zu_viele_anfragen', message: 'x' }, /Zu viele Anfragen/], [503, { error: 'ausgelastet', message: 'x' }, /nicht verfügbar/], [413, { error: 'zu_gross', message: 'x' }, /zu umfangreich/]]) {
      await p.S('Fetch.enable', { patterns: [{ urlPattern: '*/onboarding/handover*' }] }); p.handlers.set('/onboarding/handover', { status, body });
      await click(p, handoverBtn); await sleep(2800);
      const r = await p.ev(`({t:document.querySelector('[data-result]').textContent,dis:document.querySelector('[data-handover]').disabled,url:location.href,draft:!!localStorage.getItem('telvo-einrichtung-v2')})`);
      ok(re.test(r.t) && !r.dis && r.draft && r.url.includes('einrichtung.html'), `${tag}: Fehlerpfad ${status}: ${JSON.stringify(r)}`);
      p.handlers.clear(); await p.S('Fetch.disable');
    }
    // Server nicht erreichbar (Verbindungsfehler)
    await p.S('Network.emulateNetworkConditions', { offline: true, latency: 0, downloadThroughput: -1, uploadThroughput: -1 });
    await click(p, handoverBtn); await sleep(2800);
    const off = await p.ev(`({t:document.querySelector('[data-result]').textContent,dis:document.querySelector('[data-handover]').disabled,draft:!!localStorage.getItem('telvo-einrichtung-v2')})`);
    ok(/nicht erreichbar/.test(off.t) && !off.dis && off.draft, `${tag}: Offline-Pfad: ${JSON.stringify(off)}`);
    await p.S('Network.emulateNetworkConditions', { offline: false, latency: 0, downloadThroughput: -1, uploadThroughput: -1 });
    await p.shot(`wizard-${tag}-fehler`);
    // Erfolg: Token + Weiterleitung (Portal-Seite selbst kann 404 liefern, relevant ist die URL)
    p.pre = await p.ev('({blobs:__qa.blobs,clicks:__qa.clicks.filter(c=>c)})');
    const errsBefore = p.errs.length; p.navs.length = 0;
    await click(p, handoverBtn); await sleep(3500);
    p.wizErrs = p.errs.slice(0, errsBefore);
    const fin = { url: p.navs.find((u) => /handover=/.test(u)) || p.navs.at(-1) || '' };
    const m = /#\/register\?handover=([A-Za-z0-9_-]+)/.exec(fin.url);
    ok(!!m && fin.url.startsWith(cfgNow.portal.replace(/#.*/, '')), `${tag}: keine Weiterleitung mit Token: ${fin.url}`);
    if (m) {
      const token = m[1];
      ok(token.length >= 20, `${tag}: Token zu kurz`);
      // Registrierung mit handover (Portal-Seite folgt durch anderen Agenten) → Angaben im Entwurf
      const draftOf = async (handover, label) => {
        const email = `wiz-${label}-${Date.now()}-${w}@example.test`, PW = 'Sehr-geheim-2026!', origin = `http://localhost:${WEB}`;
        let cookie = '', tenant = '';
        const call = async (method, p2, body) => { const r = await fetch(API + p2, { method, headers: { 'content-type': 'application/json', origin, ...(cookie ? { cookie } : {}), ...(tenant ? { 'x-tenant-id': tenant } : {}) }, body: body ? JSON.stringify(body) : undefined }); const t = await r.text(); const sc = r.headers.get('set-cookie'); if (sc) cookie = sc.split(';')[0]; return { status: r.status, body: t ? JSON.parse(t) : null }; };
        const reg = await call('POST', '/auth/register', { email, password: PW, name: 'Erika Muster', company: 'X', acceptTerms: true, handover });
        ok(reg.status === 202, `${tag}: Registrierung ${reg.status}`);
        const mails = await call('GET', `/dev/outbox?to=${encodeURIComponent(email)}`); const tok = /token=([^\s&]+)/.exec(mails.body.mails.find((x) => x.template === 'verify_email').body_text)[1];
        ok((await call('POST', '/auth/verify-email', { token: tok })).status === 200, `${tag}: E-Mail-Bestätigung`);
        const lg = await call('POST', '/auth/login', { email, password: PW }); ok(lg.status === 200, `${tag}: Login ${lg.status}`);
        tenant = lg.body.memberships[0].tenantId;
        const su = await call('POST', '/me/mfa/setup'); await call('POST', '/me/mfa/enable', { code: totp(su.body.secret) });   // Inhaber:innen müssen MFA aktivieren
        const l2 = await call('GET', '/assistants'); const a0 = l2.body.assistants?.[0];
        const det = a0 ? await call('GET', '/assistants/' + a0.id) : { status: l2.status, body: {} };
        return det.body?.draft?.model || { _status: det.status };
      };
      const d1 = await draftOf(token, 'a');
      ok(d1.unternehmen?.name === 'Muster Heizungsbau GmbH', `${tag}: Entwurf aus Übergabe fehlt (${JSON.stringify(d1).slice(0, 120)})`);
      ok(d1.leistungen?.includes('Notdienst') && d1.unternehmen?.branche === 'handwerk', `${tag}: Leistungen/Branche nicht im Entwurf`);
      const d2 = await draftOf(token, 'b');   // Token ist einmalig: zweite Registrierung darf die Angaben nicht erhalten
      ok(d2.unternehmen?.name !== 'Muster Heizungsbau GmbH', `${tag}: Token ließ sich zweimal einlösen`);
    }
  }
  const after = p.pre || await p.ev('({blobs:__qa.blobs,clicks:__qa.clicks.filter(c=>c)})');
  ok(after.blobs === 0, `${tag}: Blob-URL erzeugt (${after.blobs})`);
  ok(!after.clicks.some((c) => /^(zip|telvo)|\.zip|mailto:/i.test(c)), `${tag}: Download-/mailto-Klick: ${after.clicks}`);
  { const we = p.wizErrs || p.errs; ok(we.length === 0, `${tag}: Konsolenfehler im Wizard: ${we.join(' | ')}`); if (p.errs.length > we.length) console.log('  Hinweis (Portal-Seite nach Weiterleitung, nicht Teil des Wizards):', p.errs.slice(we.length).join(' | ')); }

  // Zurücksetzen
  if (!live) {
    await p.goto(`http://localhost:${WEB}/einrichtung.html`);
    await click(p, '[data-reset]'); await sleep(300);
    ok(await p.ev(`document.getElementById('firma').value===''&&!localStorage.getItem('telvo-einrichtung-v2')||document.getElementById('firma').value===''`), `${tag}: Zurücksetzen`);
  }
  await p.close();
}
console.log(`\n${checks} Prüfungen, ${problems.length} Probleme${problems.length ? ':\n' + problems.join('\n') : ''}`);
kill(); process.exit(problems.length ? 1 : 0);
