// Abhängigkeitsfreie Browser-QA (Chrome/Edge per DevTools-Protokoll, ohne Playwright).
// Aufruf: node scripts/qa-cdp.mjs <dist-Ordner> [Etikett] [Browser-Pfad]
// Prüft je Viewport (360/390/412/768/1280) und Seite: horizontaler Überlauf, Konsolenfehler, h1, Vorschau-Banner/robots/canonical,
// Kontrast (Textknoten), interne Links/Anker (HTTP 200), Hero-Player (Wiedergabe, Chips, Tastatur). Screenshots: artifacts/qa/telvo/r2/.
import { spawn } from 'node:child_process';
import { mkdir, writeFile, mkdtemp, readFile } from 'node:fs/promises';
import { existsSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';

const dist = path.resolve(process.argv[2] || 'dist');
const label = process.argv[3] || 'qa';
const exe = process.argv[4] || ['C:/Program Files/Google/Chrome/Application/chrome.exe', 'C:/Program Files (x86)/Microsoft/Edge/Application/msedge.exe'].find(existsSync);
const out = 'artifacts/qa/telvo/r2'; await mkdir(out, { recursive: true });
const WEB = 4300 + Math.floor(Math.random() * 400), DBG = 9300 + Math.floor(Math.random() * 400);
const PAGES = ['/', '/einrichtung.html', '/kontakt.html', '/impressum.html', '/datenschutz.html', '/agb.html', '/avv.html', '/ki-und-aufzeichnung.html'];
const VP = [[360, 640], [390, 844], [412, 915], [768, 1024], [1280, 800]];

const srv = spawn('node', ['scripts/serve.mjs'], { env: { ...process.env, PORT: WEB, DIST: dist }, stdio: 'ignore' });
const profile = await mkdtemp(path.join(os.tmpdir(), 'telvo-qa-'));
const br = spawn(exe, ['--headless=new', `--remote-debugging-port=${DBG}`, `--user-data-dir=${profile}`, '--no-first-run', '--disable-gpu', '--mute-audio', '--autoplay-policy=no-user-gesture-required', 'about:blank'], { stdio: 'ignore' });
const kill = () => { try { srv.kill(); } catch {} try { br.kill(); } catch {} };
process.on('exit', kill);
await new Promise((r) => setTimeout(r, 1500));
let ver; for (let i = 0; i < 20 && !ver; i++) { try { ver = await (await fetch(`http://127.0.0.1:${DBG}/json/version`)).json(); } catch { await new Promise((r) => setTimeout(r, 400)); } }
if (!ver) { console.error('Browser nicht erreichbar'); kill(); process.exit(2); }
console.log('Browser:', ver.Browser, '| Seite: ', `http://localhost:${WEB}`, '| Modus:', label);

class CDP {
  constructor(ws) { this.ws = ws; this.id = 0; this.cb = new Map(); this.ev = []; ws.onmessage = (m) => { const d = JSON.parse(m.data); if (d.id && this.cb.has(d.id)) { const { res, rej } = this.cb.get(d.id); this.cb.delete(d.id); d.error ? rej(new Error(d.error.message)) : res(d.result); } else if (d.method) this.ev.forEach((f) => f(d)); }; }
  send(method, params = {}, sessionId) { const id = ++this.id; this.ws.send(JSON.stringify({ id, method, params, sessionId })); return new Promise((res, rej) => this.cb.set(id, { res, rej })); }
}
const ws = new WebSocket(ver.webSocketDebuggerUrl); await new Promise((r) => (ws.onopen = r)); const cdp = new CDP(ws);
const problems = [], notes = [], allLinks = new Set();
const base = `http://localhost:${WEB}`;
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

async function open(w, h, url) {
  const { targetId } = await cdp.send('Target.createTarget', { url: 'about:blank' });
  const { sessionId } = await cdp.send('Target.attachToTarget', { targetId, flatten: true });
  const S = (m, p) => cdp.send(m, p, sessionId);
  const errs = [];
  cdp.ev.push((d) => {
    if (d.sessionId !== sessionId) return;
    if (d.method === 'Runtime.exceptionThrown') errs.push('exception: ' + (d.params.exceptionDetails.exception?.description || d.params.exceptionDetails.text));
    if (d.method === 'Runtime.consoleAPICalled' && ['error', 'warning'].includes(d.params.type)) errs.push('console.' + d.params.type + ': ' + d.params.args.map((a) => a.value ?? a.description).join(' '));
    if (d.method === 'Log.entryAdded' && ['error', 'warning'].includes(d.params.entry.level) && !/favicon/.test(d.params.entry.url || '')) errs.push('log.' + d.params.entry.level + ': ' + d.params.entry.text + ' ' + (d.params.entry.url || ''));
  });
  await S('Runtime.enable'); await S('Log.enable'); await S('Page.enable');
  await S('Emulation.setDeviceMetricsOverride', { width: w, height: h, deviceScaleFactor: 1, mobile: w < 768, screenWidth: w, screenHeight: h });
  if (w < 768) await S('Emulation.setTouchEmulationEnabled', { enabled: true });
  const loaded = new Promise((r) => { const f = (d) => { if (d.sessionId === sessionId && d.method === 'Page.loadEventFired') r(); }; cdp.ev.push(f); });
  await S('Page.navigate', { url });
  await Promise.race([loaded, sleep(10000)]); await sleep(1500);
  const ev = async (expr) => { const r = await S('Runtime.evaluate', { expression: expr, awaitPromise: true, returnByValue: true }); if (r.exceptionDetails) throw new Error(r.exceptionDetails.exception?.description || 'eval'); return r.result.value; };
  const shot = async (file, full = false) => { const r = await S('Page.captureScreenshot', { format: 'jpeg', quality: 70, captureBeyondViewport: full }); await writeFile(`${out}/${file}.jpg`, Buffer.from(r.data, 'base64')); };
  const key = async (k, code, vk) => { await S('Input.dispatchKeyEvent', { type: k.length === 1 ? 'keyDown' : 'rawKeyDown', key: k, code, windowsVirtualKeyCode: vk, ...(k.length === 1 ? { text: k } : {}) }); await S('Input.dispatchKeyEvent', { type: 'keyUp', key: k, code, windowsVirtualKeyCode: vk }); };
  const close = () => cdp.send('Target.closeTarget', { targetId });
  return { ev, shot, key, close, errs };
}

const INPAGE = `(() => {
  const r = {};
  r.overflow = document.documentElement.scrollWidth - innerWidth;
  r.h1 = [...document.querySelectorAll('h1')].map((h) => h.textContent.replace(/\\s+/g, ' ').trim());
  r.banner = !!document.querySelector('[data-preview-banner]');
  r.robots = document.querySelector('meta[name=robots]')?.content || null;
  r.canonical = !!document.querySelector('link[rel=canonical]');
  r.title = document.title;
  r.draft = !!document.querySelector('[data-legal-draft]');
  r.links = [...new Set([...document.querySelectorAll('a[href]')].map((a) => a.getAttribute('href')))];
  const parse = (c) => { const m = c.match(/rgba?\\(([^)]+)\\)/); if (!m) return null; const p = m[1].split(/[ ,\\/]+/).map(Number); return { r: p[0], g: p[1], b: p[2], a: p[3] ?? 1 }; };
  const lum = (c) => { const f = (v) => { v /= 255; return v <= .03928 ? v / 12.92 : ((v + .055) / 1.055) ** 2.4; }; return .2126 * f(c.r) + .7152 * f(c.g) + .0722 * f(c.b); };
  const blend = (f, b) => ({ r: f.r * f.a + b.r * (1 - f.a), g: f.g * f.a + b.g * (1 - f.a), b: f.b * f.a + b.b * (1 - f.a), a: 1 });
  const bgOf = (el) => { let stack = []; for (let e = el; e; e = e.parentElement) { const cs = getComputedStyle(e); if (cs.backgroundImage !== 'none') return null; const c = parse(cs.backgroundColor); if (c && c.a > 0) { stack.push(c); if (c.a >= 1) break; } } let base = { r: 255, g: 255, b: 255, a: 1 }; for (const c of stack.reverse()) base = blend(c, base); return base; };
  const bad = [], seen = new Set();
  const walker = document.createTreeWalker(document.body, NodeFilter.SHOW_TEXT);
  for (let n; (n = walker.nextNode());) {
    if (!n.textContent.trim()) continue; const el = n.parentElement; if (!el || seen.has(el)) continue; seen.add(el);
    const cs = getComputedStyle(el); if (cs.visibility === 'hidden' || cs.display === 'none' || el.closest('[hidden],dialog:not([open]),.sr-only,[aria-hidden=true]')) continue;
    const rect = el.getBoundingClientRect(); if (!rect.width || !rect.height) continue;
    const bg = bgOf(el); if (!bg) continue; const fg = parse(cs.color); if (!fg) continue;
    const f = blend({ ...fg, a: fg.a * (+cs.opacity || 1) }, bg); const L1 = lum(f), L2 = lum(bg); const ratio = (Math.max(L1, L2) + .05) / (Math.min(L1, L2) + .05);
    const large = parseFloat(cs.fontSize) >= 24 || (parseFloat(cs.fontSize) >= 18.66 && +cs.fontWeight >= 700);
    if (ratio < (large ? 3 : 4.5)) bad.push(el.tagName + '.' + el.className + ' "' + n.textContent.trim().slice(0, 30) + '" ' + ratio.toFixed(2));
  }
  r.contrast = bad.slice(0, 8); r.contrastN = bad.length;
  r.noAlt = [...document.querySelectorAll('img:not([alt])')].length;
  return r;
})()`;

for (const [w, h] of VP) {
  for (const pg of PAGES) {
    const tag = `${w}${pg === '/' ? '-start' : '-' + pg.replace(/[\/.]/g, '').replace('html', '')}`;
    const P = (m) => problems.push(`[${w}] ${pg}: ${m}`);
    const t = await open(w, h, base + pg);
    const r = await t.ev(INPAGE);
    if (r.overflow > 0) P(`horizontaler Überlauf ${r.overflow}px`);
    if (r.h1.length !== 1) P(`h1-Anzahl ${r.h1.length}`);
    if (r.noAlt) P(`${r.noAlt} Bilder ohne alt`);
    if (r.contrastN) P(`Kontrast < AA bei ${r.contrastN} Textknoten: ${r.contrast.join(' | ')}`);
    t.errs.forEach((e) => P(e));
    const prev = label.startsWith('vorschau');
    if (prev && !r.banner) P('Vorschau-Banner fehlt');
    if (!prev && r.banner) P('Vorschau-Banner im Produktionsbuild');
    if (prev && !/noindex,nofollow/.test(r.robots || '')) P(`robots-Meta: ${r.robots}`);
    if (prev && r.canonical) P('Canonical im Vorschau-Build');
    if (prev && !/\(Vorschau\)$/.test(r.title)) P(`Titel ohne Vorschau-Zusatz: ${r.title}`);
    if (pg !== '/' && pg !== '/einrichtung.html' && pg !== '/kontakt.html' && !r.draft) P('Statusblock „Entwurf“ fehlt');
    if (pg === '/kontakt.html' && !r.draft) P('Statusblock „Entwurf“ fehlt');
    if (pg === '/') notes.push(`${w}: h1="${r.h1[0]}"`);
    r.links.forEach((l) => allLinks.add(l));
    if (['/', '/kontakt.html', '/impressum.html'].includes(pg) || w === 390) await t.shot(`${label}-${tag}`);
    await t.close();
  }
}

// Hero-Player (Wiedergabe, Chips, Tastatur) – mobil und Desktop
for (const [w, h] of [[360, 640], [390, 844], [1280, 800]]) {
  const P = (m) => problems.push(`[${w}] Hero: ${m}`);
  const t = await open(w, h, base + '/');
  const q = (js) => t.ev(`(() => { ${js} })()`);
  const d = await q(`const p = document.querySelector('[data-phone]'); const cta = [...document.querySelectorAll('.hero__cta .btn')].map((b) => [b.innerText.trim(), Math.round(b.getBoundingClientRect().bottom)]); const checks = document.querySelectorAll('.hero__checks li').length; const crop = document.querySelector('.phone-crop').getBoundingClientRect(); const chips = document.querySelectorAll('[data-ph-pick]').length; const title = document.querySelector('.hero__title'); const em = getComputedStyle(title.querySelector('em')).color; return { cta, checks, crop: [Math.round(crop.top), Math.round(crop.height), Math.round(crop.width)], chips, em, hasSub: !!document.querySelector('.hero__sub'), badge: document.querySelector('.hero__badge').textContent };`);
  if (d.cta.length !== 2 || d.cta[0][0] !== 'Jetzt selbst einrichten' || d.cta[1][0] !== 'Jetzt Anruf erhalten') P('CTAs: ' + JSON.stringify(d.cta));
  if (d.checks !== 3) P('Nutzenpunkte: ' + d.checks);
  if (d.hasSub) P('Unterzeile vorhanden');
  if (d.badge !== 'Telvo KI-Telefonassistent') P('Kennzeichnung: ' + d.badge);
  notes.push(`${w}x${h}: CTAs enden bei y=${d.cta.map((c) => c[1]).join('/')}, Phone-Ausschnitt top=${d.crop[0]} h=${d.crop[1]}`);
  if (w < 768 && d.cta[1][1] > h) P(`mobil: CTAs nicht im ersten Bildschirm (${d.cta[1][1]} > ${h})`);
  // Wiedergabe per Klick
  await q(`document.querySelector('[data-ph-play]').scrollIntoView({block:'center'}); document.querySelector('[data-ph-play]').click();`);
  await sleep(3200);
  const s1 = await q(`return { playing: document.querySelector('[data-phone]').classList.contains('is-playing'), time: document.querySelector('[data-ph-time]').innerText, aria: document.querySelector('[data-ph-play]').getAttribute('aria-label'), chat: document.querySelectorAll('[data-ph-chat] li').length, note: document.querySelector('[data-ph-note]').innerText };`);
  if (!s1.playing || s1.time === '00:00') P('Wiedergabe läuft nicht: ' + JSON.stringify(s1));
  if (s1.aria !== 'Beispielgespräch pausieren') P('aria-label Pause: ' + s1.aria);
  if (s1.chat < 1) P('keine Transkript-Einträge im DOM');
  notes.push(`${w}: Player ok (Zeit ${s1.time}, Hinweis „${s1.note}“)`);
  await t.shot(`${label}-${w}-hero-playing`);
  // Mitlesen ausklappen
  await q(`document.querySelector('[data-ph-tx] summary').click();`); await sleep(400);
  const tx = await q(`const c = document.querySelector('[data-ph-chat]'); const r = c.getBoundingClientRect(); return { open: document.querySelector('[data-ph-tx]').open, h: Math.round(r.height), vis: r.height > 20 };`);
  if (!tx.open || !tx.vis) P('Mitlesen lässt sich nicht öffnen: ' + JSON.stringify(tx));
  await t.shot(`${label}-${w}-hero-transkript`);
  await q(`document.querySelector('[data-ph-tx] summary').click();`);
  // Pause per Klick
  await q(`document.querySelector('[data-ph-play]').click();`); await sleep(300);
  const t1 = await q(`return document.querySelector('[data-ph-time]').innerText;`); await sleep(1200);
  const t2 = await q(`return document.querySelector('[data-ph-time]').innerText;`);
  if (t1 !== t2) P('Pause hält nicht an');
  // Branchenwechsel
  const n = d.chips; for (let i = 0; i < n; i++) { await q(`document.querySelectorAll('[data-ph-pick]')[${i}].click();`); const v = await q(`return [document.querySelector('[data-ph-time]').innerText, document.querySelectorAll('[data-ph-pick][aria-pressed=true]').length];`); if (v[0] !== '00:00' || v[1] !== 1) P(`Branchenwechsel ${i}: ${v}`); }
  // Tastatur: Tab bis zum Play-Button, Space startet
  await q(`window.scrollTo(0,0); document.querySelector('.hero__cta .btn:last-child').focus();`);
  let reached = false;
  for (let i = 0; i < 40 && !reached; i++) { await t.key('Tab', 'Tab', 9); reached = await q(`return document.activeElement?.hasAttribute('data-ph-play');`); }
  if (!reached) P('Play-Button per Tab nicht erreichbar; Fokus: ' + await q(`const a = document.activeElement; return a.tagName + '.' + a.className + ' ' + (a.textContent||'').slice(0,20);`));
  else {
    const fo = await q(`const cs = getComputedStyle(document.activeElement); return cs.outlineStyle + ' ' + cs.outlineWidth;`);
    if (/none/.test(fo)) P('kein Fokusindikator am Play-Button: ' + fo);
    await t.key(' ', 'Space', 32); await sleep(1500);
    const pl = await q(`return document.querySelector('[data-phone]').classList.contains('is-playing');`);
    if (!pl) P('Leertaste startet Wiedergabe nicht');
  }
  // reduced motion wird per CSS-Regeln geprüft (statisch)
  t.errs.forEach((e) => P(e));
  await t.close();
}

// Interne Links/Anker
const seenUrl = new Map();
for (const l of allLinks) {
  if (/^(mailto:|tel:|javascript:|https?:\/\/(?!localhost))/.test(l)) continue;
  const [pth, hash] = l.split('#'); const u = pth || '/';
  const url = new URL(u, base + '/'); if (url.origin !== base) continue;
  let body = seenUrl.get(url.pathname);
  if (body === undefined) { const rr = await fetch(url).catch(() => null); body = rr && rr.status === 200 ? await rr.text() : `HTTP ${rr?.status}`; seenUrl.set(url.pathname, body); if (/^HTTP/.test(body)) problems.push(`Link ${l}: ${body}`); }
  if (hash && !/^HTTP/.test(body) && !new RegExp(`id="${hash}"`).test(body)) problems.push(`Anker #${hash} fehlt auf ${url.pathname}`);
}
notes.push(`Interne Links geprüft: ${allLinks.size} (davon ${seenUrl.size} verschiedene Seiten)`);
for (const f of ['/robots.txt', '/sitemap.xml']) { const rr = await fetch(base + f); notes.push(`${f}: HTTP ${rr.status}${rr.status === 200 ? ' → ' + (await rr.text()).replace(/\n/g, ' | ').slice(0, 160) : ''}`); }

console.log('\nHinweise:\n' + notes.map((x) => '  ' + x).join('\n'));
console.log(problems.length ? `\nPROBLEME (${problems.length}):\n` + problems.map((x) => '  ' + x).join('\n') : '\nKeine Probleme.');
kill(); await sleep(300); process.exit(problems.length ? 1 : 0);
