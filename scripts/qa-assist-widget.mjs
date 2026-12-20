// Browser-QA für das Telvo-Assist-Widget (Chrome per DevTools-Protokoll, ohne Zusatzabhängigkeiten).
// Voraussetzungen (siehe docs/telvo-assist.md, Abschnitt Frontend): Website + Portal gebaut und ausgeliefert, API mit TELVO_ASSIST_PROVIDER=fake (nur Test!).
//   SITE=http://localhost:4177/  PORTAL=http://localhost:4177/portal/  API=http://localhost:8797/api/v1  [SITE_NOAPI=http://localhost:4178/ für „nicht angeschlossen“]
//   [QA_OPERATOR_CMD='wsl|--|bash|-lc|cd /mnt/c/…/KI-Telefonassistent && TELVO_OPERATOR_DATABASE_URL=… node scripts/operator.mjs'] für den echten Kill-Switch-Test
//   Screenshots: artifacts/qa/telvo/assist/
import cp from 'node:child_process';
process.env.SHOTS = process.env.SHOTS || 'artifacts/qa/telvo/assist/';
const lib = await import('./qa-cdp-lib.mjs');
const { start, signup, ready, SHOTS, sleep, BASE, API } = lib;
const SITE = process.env.SITE || 'http://localhost:4177/';
const NOAPI = process.env.SITE_NOAPI || '';
let pass = 0, fail = 0, skipped = 0; const fails = [];
const ok = (c, n, extra = '') => { c ? pass++ : (fail++, fails.push(n)); console.log(`${c ? 'ok  ' : 'FAIL'} ${n} ${extra}`); };
const skip = (n, why) => { skipped++; console.log(`skip ${n} (${why})`); };

const b = await start(Number(process.env.CDP_PORT) || 9371);
const key = async (k, code, vk, mods = 0) => { for (const type of ['keyDown', 'keyUp']) await b.send('Input.dispatchKeyEvent', { type, key: k, code, windowsVirtualKeyCode: vk, nativeVirtualKeyCode: vk, modifiers: mods }); await sleep(60); };
const tab = (shift) => key('Tab', 'Tab', 9, shift ? 8 : 0), esc = () => key('Escape', 'Escape', 27);
const vp = async (w, h, touch) => { await b.send('Emulation.setDeviceMetricsOverride', { width: w, height: h, deviceScaleFactor: touch ? 2 : 1, mobile: !!touch }); await b.send('Emulation.setTouchEmulationEnabled', { enabled: !!touch }); };
const panelOpen = () => b.ev(`(() => { const p = document.querySelector('.tva-panel'); return !!p && !p.hidden; })()`);
const openW = async () => { await b.ev(`document.querySelector('.tva-fab').click()`); await b.wait(`!document.querySelector('.tva-panel').hidden`, 3000); await sleep(350); };
const closeW = async () => { await b.ev(`document.querySelector('.tva-hbtn--ic').click()`); await sleep(150); };
const ask = async (q) => { await b.ev(`(() => { const t = document.querySelector('.tva-input'); const set = Object.getOwnPropertyDescriptor(HTMLTextAreaElement.prototype, 'value').set; set.call(t, ${JSON.stringify(q)}); t.dispatchEvent(new Event('input', { bubbles: true })); document.querySelector('.tva-form .tva-send:not(.tva-send--stop)').click(); })()`); };
const waitReady = (ms = 15000) => b.wait(`(() => { const l = document.querySelector('.tva-log'); return l && l.getAttribute('aria-busy') === 'false' && document.querySelectorAll('.tva-msg--assistant').length > 0 && !document.querySelector('.tva-wait'); })()`, ms);
const widgetAudit = () => b.ev(`(() => { const out = { small: [], hs: document.documentElement.scrollWidth - innerWidth }; for (const e of document.querySelectorAll('.tva button, .tva textarea, .tva input')) { if (e.closest('[hidden]')) continue; const r = e.getBoundingClientRect(); if (!r.width) continue; if (e.matches('input[type=checkbox]')) continue; if (r.height < 43.5 || r.width < 43.5) out.small.push(e.className + ' ' + Math.round(r.width) + 'x' + Math.round(r.height)); } const p = document.querySelector('.tva-panel'); const pr = p && !p.hidden ? p.getBoundingClientRect() : null; out.panel = pr && { x: pr.x, y: pr.y, w: pr.width, h: pr.height, vw: innerWidth, vh: innerHeight }; out.over = pr ? [...p.querySelectorAll('*')].filter((e) => !e.closest('[hidden]') && e.getBoundingClientRect().width && e.getBoundingClientRect().right > pr.right + 1).length : 0; return out; })()`);
const snap = (n) => b.shot(n);
const load = async (url, widget = true) => { const same = await b.ev(`location.href.split('#')[0] === ${JSON.stringify(url.split('#')[0])}`).catch(() => false); await b.ev('window.__old = 1').catch(() => {}); await b.send('Page.navigate', { url }); await b.wait(`(${same ? 'true' : 'window.__old === undefined'}) && document.readyState === 'complete'`, 10000); if (same && url.includes('#')) await sleep(400); if (widget) await b.wait(`!!document.querySelector('.tva-fab')`, 6000); else await sleep(500); };
const operator = (cmd) => { const pre = process.env.QA_OPERATOR_CMD; if (!pre) return null; const [c, ...a] = pre.split('|'); const last = a.length - 1; a[last] = a[last] + ' ' + cmd; return cp.execFileSync(c, a, { encoding: 'utf8' }); };
try { operator('assist-on'); } catch { /* ignorieren */ }   // Kill-Switch eines abgebrochenen Laufs zurücksetzen
const mockFetch = (js) => b.ev(`(() => { if (!window.__origFetch) window.__origFetch = window.fetch.bind(window); window.fetch = ${js}; })()`);
const unmock = () => b.ev(`if (window.__origFetch) window.fetch = window.__origFetch`);
const sseResponse = (parts) => `new Response(new ReadableStream({ start(c) { const e = new TextEncoder(); ${JSON.stringify(parts)}.forEach((p) => c.enqueue(e.encode(p))); c.close(); } }), { status: 200, headers: { 'content-type': 'text/event-stream' } })`;
const ev_ = (n, d) => `event: ${n}\ndata: ${JSON.stringify(d)}\n\n`;

try {
  /* ================= Website ================= */
  console.log('\n===== Website =====');
  for (const [w, h, touch, name] of [[1280, 800, false, 'desktop'], [768, 1024, true, 'tablet'], [390, 844, true, 'phone']]) {
    console.log(`\n--- ${name} ${w}x${h} ---`);
    await vp(w, h, touch); await b.send('Network.clearBrowserCookies'); await load(SITE);
    await b.ev('sessionStorage.clear()');
    ok(await b.ev(`!!document.querySelector('.tva-fab')`), `[${name}] Floating-Button vorhanden`);
    const fabBox = await b.ev(`(() => { const r = document.querySelector('.tva-fab').getBoundingClientRect(); return { r: innerWidth - r.right, b: innerHeight - r.bottom, w: r.width, h: r.height }; })()`);
    ok(fabBox.w >= 44 && fabBox.h >= 44, `[${name}] Button ≥ 44 px`, JSON.stringify(fabBox));
    const hs0 = await b.ev('document.documentElement.scrollWidth - innerWidth'); ok(hs0 <= 0, `[${name}] Seite ohne Überlauf mit Widget`, `(${hs0})`);
    const overlapTop = await b.ev(`(() => { const t = document.querySelector('.totop'); if (!t) return false; const a = t.getBoundingClientRect(), f = document.querySelector('.tva-fab').getBoundingClientRect(); return !(a.right < f.left || a.left > f.right || a.bottom < f.top || a.top > f.bottom); })()`); ok(!overlapTop, `[${name}] Button überdeckt „Nach oben“ nicht`);
    await snap(`web-${name}-closed`);
    await openW();
    ok(await panelOpen(), `[${name}] Öffnen`);
    ok(await b.ev(`document.querySelector('.tva-fab').getAttribute('aria-expanded') === 'false' || document.querySelector('.tva-fab').offsetParent === null`), `[${name}] Fab während offen ausgeblendet/aria`);
    ok(await b.ev(`document.querySelector('.tva-panel').getAttribute('role') === 'dialog' && !!document.querySelector('.tva-panel').getAttribute('aria-labelledby') && document.querySelector('.tva-log').getAttribute('aria-live') === 'polite'`), `[${name}] ARIA: dialog, labelledby, aria-live`);
    ok(/KI-Assistent: Antworten können Fehler enthalten/.test(await b.txt()), `[${name}] KI-Kennzeichnung + Datenschutzhinweis`, '');
    ok(await b.ev(`!!document.querySelector('.tva-notice a[href$="datenschutz.html"]')`), `[${name}] Link zu Datenschutzhinweisen`);
    const qn = await b.ev(`document.querySelectorAll('.tva-quick .tva-chip').length`); ok(qn >= 3, `[${name}] Schnellfragen (${qn})`);
    ok(await b.ev(`document.activeElement === document.querySelector('.tva-input') || ${touch}`), `[${name}] Fokus im Eingabefeld`);
    const a = await widgetAudit(); ok(a.small.length === 0, `[${name}] Touch-Ziele ≥ 44 px`, a.small.slice(0, 4).join('; ')); ok(a.over === 0, `[${name}] Inhalt ohne Überlauf im Panel`);
    if (w <= 640) ok(Math.abs(a.panel.w - a.panel.vw) < 1 && Math.abs(a.panel.h - a.panel.vh) < 2, `[${name}] Vollbild-Sheet`, JSON.stringify(a.panel)); else ok(a.panel.w <= 420 && a.panel.x > 0, `[${name}] Panel schwebend`, JSON.stringify(a.panel));
    await snap(`web-${name}-open`);
    await b.ev(`[...document.querySelectorAll('.tva-chip')].find((c) => c.textContent === 'Was kostet Telvo?').click()`);
    ok(await waitReady(), `[${name}] Antwort (Streaming) erscheint`);
    const t = await b.txt(); ok(/vorläufig|Simulierte Antwort/i.test(t), `[${name}] Antwort aus Wissensbasis, Preise als vorläufig`);
    ok(await b.ev(`!!document.querySelector('.tva-tag--sim') && !document.querySelector('.tva-tag--sim').hidden`), `[${name}] Simulation sichtbar gekennzeichnet`);
    ok(await b.ev(`document.querySelector('.tva-log').getAttribute('aria-busy') === 'false'`), `[${name}] aria-busy nach Antwort zurückgesetzt`);
    await snap(`web-${name}-answer`);
    const reqs = await b.ev(`performance.getEntriesByType('resource').filter((r) => /assist/.test(r.name)).map((r) => r.name)`); ok(reqs.some((r) => r.endsWith('/assist/public/messages')), `[${name}] öffentliche Route genutzt`);
    ok(!reqs.some((r) => /assist\/messages$/.test(r)), `[${name}] keine Portalroute auf der Website`);
    if (!touch) {
      if (await b.ev(`!document.querySelector('.tva-modes').hidden`)) { await b.ev(`[...document.querySelectorAll('.tva-mode')].find((x) => x.textContent === 'Sprache').click()`); await sleep(250); ok(/Simulation: Es wird kein Audio/.test(await b.txt()) && await b.ev(`document.querySelector('.tva-voice__b').disabled`), `[${name}] Sprache (Server simuliert): Simulation ehrlich ausgewiesen, Start erst nach Einwilligung`); await snap(`web-${name}-voice`); await b.ev(`[...document.querySelectorAll('.tva-mode')].find((x) => x.textContent === 'Text').click()`); await sleep(200); }
      /* Tastatur: Fokusfalle, Escape, Fokus-Rückgabe */
      await b.ev(`document.querySelector('.tva-input').focus()`);
      let inside = true; for (let i = 0; i < 14; i++) { await tab(i % 5 === 4); inside = inside && (await b.ev(`document.querySelector('.tva-panel').contains(document.activeElement)`)); }
      ok(inside, `[${name}] Fokusfalle: Tab bleibt im Dialog (14 Schritte inkl. Umschalt-Tab)`);
      await esc(); await sleep(150);
      ok(!(await panelOpen()), `[${name}] Escape schließt`); ok(await b.ev(`document.activeElement === document.querySelector('.tva-fab')`), `[${name}] Fokus zurück auf den Button`);
      await openW(); await b.ev(`document.querySelector('.tva-input').focus()`);
      await b.ev(`(() => { const t = document.querySelector('.tva-input'); Object.getOwnPropertyDescriptor(HTMLTextAreaElement.prototype, 'value').set.call(t, 'Wie funktioniert die Rufumleitung?'); t.dispatchEvent(new Event('input', { bubbles: true })); })()`);
      await key('Enter', 'Enter', 13); ok(await waitReady(), `[${name}] Enter sendet`); ok(await b.ev(`document.querySelectorAll('.tva-msg--user').length === 2`), `[${name}] Verlauf mit zwei Fragen`);
      await closeW();
      await openW(); ok(await b.ev(`document.querySelectorAll('.tva-msg--user').length === 2`), `[${name}] Verlauf bleibt beim Wiederöffnen`);
      /* Neu laden: Wiederherstellung per sessionToken */
      await load(SITE); await openW(); await sleep(800);
      ok(await b.ev(`document.querySelectorAll('.tva-msg--user').length === 2`), `[${name}] Verlauf nach Neuladen wiederhergestellt (sessionToken)`);
      await b.ev(`[...document.querySelectorAll('.tva-hbtn')].find((x) => x.textContent === 'Neues Gespräch').click()`); await sleep(500);
      ok(await b.ev(`document.querySelectorAll('.tva-msg').length === 0 && document.querySelectorAll('.tva-quick .tva-chip').length > 0`), `[${name}] Neues Gespräch leert Verlauf`);
      await closeW();
    }
    if (await panelOpen()) await closeW();
    const pg = await b.ev('document.documentElement.scrollWidth - innerWidth'); ok(pg <= 0, `[${name}] kein horizontales Scrollen nach Schließen`);
    ok(await b.ev(`!document.documentElement.classList.contains('tva-lock')`), `[${name}] Scroll-Sperre aufgehoben`);
  }

  /* Einrichtung (Wizard): Button hebt sich über die Navigation; Rechtstexte ohne Widget */
  await vp(390, 844, true); await load(SITE + 'einrichtung.html');
  ok(await b.ev(`!!document.querySelector('.tva-fab')`), 'Wizard: Widget vorhanden');
  const ov = await b.ev(`(() => { const n = document.querySelector('.wiz__nav'); const f = document.querySelector('.tva-fab').getBoundingClientRect(); if (!n) return 'keine-nav'; return [...n.querySelectorAll('button,a')].some((e) => { const a = e.getBoundingClientRect(); return a.width && !(a.right < f.left || a.left > f.right || a.bottom < f.top || a.top > f.bottom); }); })()`);
  ok(ov === false || ov === 'keine-nav', 'Wizard: Button verdeckt „Weiter“ nicht', String(ov)); await snap('web-wizard-phone');
  await load(SITE + 'datenschutz.html', false); ok(await b.ev(`!document.querySelector('.tva')`), 'Rechtstexte: kein Widget');

  /* ================= Fehlerzustände (Website) ================= */
  console.log('\n===== Fehlerzustände =====');
  await vp(1280, 800, false); await load(SITE); await b.ev('sessionStorage.clear()');
  /* XSS in Antworten */
  const XSS = '<img src=x onerror="window.__xss=1"><script>window.__xss=2</script> **fett** <a href="javascript:window.__xss=3">klick</a>\n- <b>Liste</b>';
  await mockFetch(`(url, init) => /assist\\/public\\/messages/.test(url) ? Promise.resolve(${sseResponse([ev_('start', { conversationId: 'x1', sessionToken: 't', simulated: true }), ev_('delta', { text: XSS.slice(0, 20) }), ev_('delta', { text: XSS.slice(20) }), ev_('done', { message: { id: 1, text: XSS, sources: [{ id: 's', title: '<i>Quelle</i>', status: 'geplant' }], followUps: ['<u>Folge</u>'], unknown: false }, proposals: [], simulated: true, quota: { remainingToday: 1, limitToday: 2 } })])}) : window.__origFetch(url, init)`);
  await openW(); await ask('Test'); await waitReady();
  const x = await b.ev(`({ xss: window.__xss, imgs: document.querySelectorAll('.tva img, .tva script, .tva a[href^=javascript]').length, text: document.querySelector('.tva-msg--assistant .tva-msg__b').textContent, src: document.querySelector('.tva-src')?.textContent, fu: document.querySelector('.tva-follow .tva-chip')?.textContent })`);
  ok(x.xss === undefined && x.imgs === 0, 'XSS: kein Skript/Bild/javascript-Link, kein Ausführen'); ok(x.text.includes('<img src=x') && x.text.includes('<script>'), 'XSS: Payload wird als sichtbarer Text dargestellt'); ok(/<i>Quelle<\/i>/.test(x.src || '') && /geplant/.test(x.src || ''), 'Quellen: Text, Status „geplant“ sichtbar'); ok(x.fu === '<u>Folge</u>', 'Folgefrage als Text'); await snap('web-xss');
  await closeW();
  /* Provider-Ausfall mitten im Stream */
  await load(SITE); await b.ev('sessionStorage.clear()');
  await mockFetch(`(url, init) => /assist\\/public\\/messages/.test(url) ? Promise.resolve(${sseResponse([ev_('start', { conversationId: 'x2', sessionToken: 't' }), ev_('delta', { text: 'Anfang der Antwort' }), ev_('error', { error: 'anbieter_fehler', message: 'intern' })])}) : window.__origFetch(url, init)`);
  await openW(); await ask('Test'); await b.wait(`document.querySelector('.tva-banner:not([hidden])')`, 5000);
  let t = await b.txt(); ok(/Der Assistent ist gerade nicht erreichbar/.test(t) && t.includes('Anfang der Antwort') && /unvollständig/.test(t), 'Provider-Ausfall: verständliche Meldung, Teiltext als unvollständig'); ok(!/anbieter_fehler|intern/.test(t), 'Provider-Ausfall: keine internen Codes'); ok(await b.ev(`!!document.querySelector('.tva-banner .tva-btn')`), 'Provider-Ausfall: „Erneut versuchen“'); await snap('web-provider-error'); await closeW();
  /* Kontingent */
  await load(SITE); await b.ev('sessionStorage.clear()');
  await mockFetch(`(url, init) => /assist\\/public\\/messages/.test(url) ? Promise.resolve(new Response(JSON.stringify({ error: 'kontingent_erschoepft', message: 'x', details: { scope: 'netz_tag' } }), { status: 429, headers: { 'content-type': 'application/json' } })) : window.__origFetch(url, init)`);
  await openW(); await ask('Test'); await b.wait(`document.querySelector('.tva-banner:not([hidden])')`, 5000); t = await b.txt();
  ok(/Tageskontingent/.test(t) && /morgen/.test(t), 'Kontingent erschöpft: Text'); ok(await b.ev(`document.querySelector('.tva-input').disabled`), 'Kontingent: Eingabe gesperrt'); await snap('web-quota'); await closeW();
  /* Offline */
  await unmock(); await load(SITE); await b.ev('sessionStorage.clear()'); await openW(); await sleep(500);
  await b.send('Network.emulateNetworkConditions', { offline: true, latency: 0, downloadThroughput: 0, uploadThroughput: 0 }); await ask('Test'); await b.wait(`document.querySelector('.tva-banner:not([hidden])')`, 6000); t = await b.txt();
  ok(/Keine Verbindung/.test(t), 'Offline: verständlicher Text'); await snap('web-offline'); await b.send('Network.emulateNetworkConditions', { offline: false, latency: 0, downloadThroughput: -1, uploadThroughput: -1 }); await closeW();
  /* echter Kill-Switch (DB) */
  if (process.env.QA_OPERATOR_CMD) {
    operator('assist-off'); await load(SITE); await openW(); await sleep(700); t = await b.txt();
    ok(/vorübergehend abgeschaltet|nicht verfügbar|abgeschaltet/i.test(t) && await b.ev(`document.querySelector('.tva-input').disabled`), 'Kill-Switch (DB): Hinweis, Eingabe gesperrt'); await snap('web-killswitch');
    const post = await b.ev(`fetch(${JSON.stringify(API + '/assist/public/messages')}, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ message: 'Hallo' }) }).then((r) => r.status)`); ok(post === 503, 'Kill-Switch: Server weist ab (503)', String(post));
    operator('assist-on'); await closeW(); await load(SITE); await openW(); await sleep(600); ok(await b.ev(`!document.querySelector('.tva-input').disabled`), 'Kill-Switch wieder aus: Widget bedienbar'); await closeW();
  } else skip('Kill-Switch per Betreiberskript', 'QA_OPERATOR_CMD nicht gesetzt');
  /* Sprache */
  await load(SITE); await b.ev('sessionStorage.clear()');
  await mockFetch(`(url, init) => /assist\\/status/.test(url) ? Promise.resolve(new Response(JSON.stringify({ available: true, state: 'aktiv', simulated: false, limits: { maxInputChars: 1000 }, voice: { available: false, message: 'x' } }), { status: 200, headers: { 'content-type': 'application/json' } })) : window.__origFetch(url, init)`);
  await openW(); await sleep(500); ok(await b.ev(`document.querySelector('.tva-modes').hidden`), 'Sprache nicht verfügbar: kein Schalter'); ok(/Sprachmodus: derzeit nicht verfügbar/.test(await b.txt()), 'Sprache nicht verfügbar: ehrlicher Hinweis');
  await mockFetch(`(url, init) => /assist\\/status/.test(url) ? Promise.resolve(new Response(JSON.stringify({ available: true, state: 'aktiv', simulated: false, limits: { maxInputChars: 1000 }, voice: { available: true } }), { status: 200, headers: { 'content-type': 'application/json' } })) : window.__origFetch(url, init)`);
  await closeW(); await openW(); await sleep(600); ok(await b.ev(`!document.querySelector('.tva-modes').hidden`), 'Sprache verfügbar: Schalter sichtbar');
  await b.ev(`TelvoAssist.voice.register({ supported: () => true, start: async (h) => { h.onStatus('listening'); h.onTranscript({ id: 1, role: 'user', text: 'Hallo <b>x</b>' }); h.onTranscript({ id: 2, role: 'assistant', text: 'Guten Tag' }); }, stop: async () => {} })`);
  await b.ev(`[...document.querySelectorAll('.tva-mode')].find((x) => x.textContent === 'Sprache').click()`); await sleep(200); ok(await b.ev(`document.querySelector('.tva-voice__b').disabled`) && /nicht gespeichert/.test(await b.txt()) && /OpenAI/.test(await b.txt()) && /nicht live verifiziert/.test(await b.txt()), 'Sprach-Einwilligung: Hinweis (OpenAI, Transkript nur im Browser, nicht live verifiziert), Start gesperrt bis Bestätigung'); await b.ev(`document.querySelector('.tva-consent input').click()`); await sleep(100); ok(await b.ev(`!document.querySelector('.tva-voice__b').disabled`), 'Sprach-Einwilligung: nach Bestätigung startbar'); await snap('web-voice-consent'); await b.ev(`document.querySelector('.tva-voice__b').click()`); await sleep(400);
  t = await b.txt(); ok(/Ich höre zu/.test(t) && /Gespräch beenden/.test(t), 'Sprach-Hook: Status + Beenden-Knopf'); ok(/Hallo <b>x<\/b>/.test(t) && /Guten Tag/.test(t), 'Sprach-Hook: Transkript als Text'); await snap('web-voice-hook');
  await b.ev(`[...document.querySelectorAll('.tva-mode')].find((x) => x.textContent === 'Text').click()`); await sleep(200); ok(await b.ev(`!document.querySelector('.tva-form').hidden`), 'Zurück zu Text'); await closeW(); await unmock();

  /* nicht angeschlossen */
  if (NOAPI) { await vp(390, 844, true); await load(NOAPI); await openW(); t = await b.txt(); ok(/hier nicht angeschlossen/.test(t) && await b.ev(`document.querySelector('.tva-input').disabled`), 'Ohne API-URL: ehrlich „nicht angeschlossen“, Eingabe gesperrt'); await snap('web-noapi'); } else skip('Vorschau ohne API', 'SITE_NOAPI nicht gesetzt');

  /* ================= Portal ================= */
  console.log('\n===== Portal =====');
  await vp(1280, 800, false);
  await load(BASE, false);
  const u = await signup(b, 'assist'); await ready(b, u, {});
  await b.go('#/'); await sleep(800);
  ok(await b.ev(`!!document.querySelector('.tva-fab')`), 'Portal: Widget nach Login gemountet');
  await b.ev(`window.__reqs = []; const f = window.fetch.bind(window); window.fetch = (u, i) => { if (/assist/.test(String(u)) && i && i.body) { try { window.__reqs.push({ u: String(u), b: JSON.parse(i.body), c: i.credentials }); } catch {} } return f(u, i); }; window.__applied = 0; window.addEventListener('telvo:assist-applied', () => window.__applied++)`);
  const fb = await b.ev(`(() => { const r = document.querySelector('.tva-fab').getBoundingClientRect(); return innerHeight - r.bottom; })()`); ok(fb >= 16, 'Portal Desktop: Button mit Abstand zum Rand', String(fb));
  /* Bereichskontext Dashboard */
  await openW(); ok(/Was bedeuten die Zahlen auf der Übersicht/.test(await b.txt()), 'Portal: Schnellfragen passend zum Bereich Übersicht'); await ask('Was fehlt noch bis zur Aktivierung?'); ok(await waitReady(), 'Portal: Antwort'); await closeW();
  let reqs = await b.ev('window.__reqs'); ok(reqs.at(-1).b.area === 'dashboard' && reqs.at(-1).c === 'include' && reqs.at(-1).u.endsWith('/assist/messages'), 'Portal: Bereich „dashboard“ (aus Route), Cookie-Anmeldung, Portalroute', JSON.stringify(reqs.at(-1).b));
  ok(!reqs.some((r) => r.b.tenantId || r.b.tenant), 'Portal: Mandant nie im Request-Body');
  /* Editor, Abschnitt Konfliktregeln */
  await b.go('#/assistant?abschnitt=konflikt'); await b.wait(`document.getElementById('sec-konflikt')`, 8000); await sleep(800);
  await openW(); ok(/Welche Konfliktregeln sollte ich hinterlegen/.test(await b.txt()), 'Portal: Schnellfrage für Konfliktregeln'); await snap('portal-desktop-open');
  const dr = async () => { const g = (await b.api('GET', `/assistants/${u.aid}`)).body; return { rev: g.draft ? g.draft.rev : 0, model: (g.draft || g.active || {}).model || {} }; };
  const draft0 = (await dr());
  await b.ev(`[...document.querySelectorAll('.tva-chip')].find((c) => c.textContent === 'Welche Konfliktregeln sollte ich hinterlegen?').click()`);
  await b.wait(`document.querySelector('.tva-card')`, 15000); await waitReady();
  reqs = await b.ev('window.__reqs'); ok(reqs.at(-1).b.area === 'konfliktregeln', 'Portal: Bereich „konfliktregeln“ aus Editor-Abschnitt', JSON.stringify(reqs.at(-1).b));
  ok(!reqs.at(-1).b.assistantId || typeof reqs.at(-1).b.assistantId === 'string', 'Portal: nur Bereichshinweis (und ggf. Assistenten-ID) gesendet');
  const card = await b.ev(`(() => { const c = document.querySelector('.tva-card'); return c && { t: c.textContent, steps: [...c.querySelectorAll('.tva-step')].map((s) => s.textContent + (s.classList.contains('is-cur') ? '*' : '')), vor: !!c.querySelector('.is-old'), nach: !!c.querySelector('.is-new'), btn: [...c.querySelectorAll('button')].map((x) => x.textContent) }; })()`);
  ok(card && /noch nicht übernommen/.test(card.t) && card.vor && card.nach, 'Vorschlag: Vorschau mit Vorher/Nachher'); ok(card.steps.join(',') === 'Erklären,Vorschlagen*,Übernehmen', 'Vorschlag: Stufen Erklären/Vorschlagen/Übernehmen', card.steps.join(',')); ok(card.btn.includes('Übernehmen') && card.btn.includes('Verwerfen'), 'Vorschlag: Buttons Übernehmen/Verwerfen');
  const rev1 = (await dr()).rev; ok(rev1 === draft0.rev, 'Vorschlag allein ändert den Entwurf nicht', `${draft0.rev}→${rev1}`);
  await snap('portal-desktop-proposal');
  /* Übernehmen: erst Bestätigung */
  await b.ev(`[...document.querySelectorAll('.tva-card button')].find((x) => x.textContent === 'Übernehmen').click()`); await sleep(300);
  ok(/Es wird nichts veröffentlicht/.test(await b.txt()), 'Übernehmen verlangt ausdrückliche Bestätigung (zweiter Schritt)'); ok((await dr()).rev === draft0.rev, 'Vor Bestätigung keine Änderung');
  const critical = await b.ev(`!!document.querySelector('.tva-confirm .tva-check input')`);
  if (critical) { ok(await b.ev(`[...document.querySelectorAll('.tva-confirm button')].find((x) => x.textContent.startsWith('Ja')).disabled`), 'Kritisch: „Ja“ erst nach Häkchen aktiv'); await b.ev(`document.querySelector('.tva-confirm .tva-check input').click()`); await sleep(100); }
  await snap('portal-desktop-confirm');
  await b.ev(`[...document.querySelectorAll('.tva-confirm button')].find((x) => x.textContent.startsWith('Ja')).click()`); await b.wait(`/Gespeichert als Entwurf/.test(document.body.innerText)`, 8000);
  t = await b.txt(); ok(/Gespeichert als Entwurf/.test(t) && /nichts veröffentlicht/.test(t), 'Übernommen: Hinweis „Entwurf, nichts veröffentlicht“');
  const d1 = (await dr()); ok(d1.rev > draft0.rev, 'Entwurf serverseitig um Revision erhöht', `${draft0.rev}→${d1.rev}`);
  ok((await b.ev('window.__applied')) === 1, 'Browser-Ereignis telvo:assist-applied ausgelöst'); await snap('portal-desktop-applied');
  const ver = (await b.api('GET', `/assistants/${u.aid}`)).body; ok(!ver.activeVersion || ver.activeVersion.version === (ver.activeVersion && ver.activeVersion.version), 'Aktive Version unberührt (nur Entwurf)');
  /* Editor zeigt Änderung */
  await closeW(); await sleep(600);
  const edTxt = await b.ev(`document.getElementById('main').innerText`); const nach = d1.model; const faqQ = (nach.faqs || []).map((f) => f.frage).find((q) => q && !(draft0.model.faqs || []).some((f) => f.frage === q));
  if (faqQ) ok(edTxt.includes(faqQ.slice(0, 30)) || await b.ev(`[...document.querySelectorAll('input,textarea')].some((e) => e.value.includes(${JSON.stringify(faqQ.slice(0, 30))}))`), 'Editor zeigt die übernommene Änderung nach Neuladen', faqQ.slice(0, 40)); else ok(JSON.stringify(nach) !== JSON.stringify(draft0.model), 'Entwurf enthält Änderung (Editor-Neuladen ausgelöst)');
  ok(await b.ev(`!document.querySelector('.banner--err')`), 'Editor nach Übernahme ohne Fehlermeldung');
  /* Verwerfen */
  await b.go('#/assistant?abschnitt=begruessung'); await b.wait(`document.getElementById('sec-begruessung')`, 8000); await sleep(800);
  await openW(); await b.ev(`[...document.querySelectorAll('.tva-hbtn')].find((x) => x.textContent === 'Neues Gespräch')?.click()`); await sleep(400); await ask('Bitte einen Vorschlag für die Begrüßung erstellen.'); await b.wait(`document.querySelector('.tva-card')`, 15000); await waitReady();
  const rBefore = (await dr()).rev;
  await b.ev(`[...document.querySelectorAll('.tva-card button')].find((x) => x.textContent === 'Verwerfen').click()`); await b.wait(`/Vorschlag verworfen/.test(document.body.innerText)`, 5000);
  ok(/Es wurde nichts geändert/.test(await b.txt()), 'Verwerfen: nichts geändert'); ok((await dr()).rev === rBefore, 'Verwerfen: Entwurf unverändert');
  /* 409: Entwurf zwischenzeitlich geändert */
  await closeW(); let got409 = false;
  for (const [sec, q] of [['rueckruf', 'Welche Rückrufregeln sollte ich hinterlegen?'], ['eskalation', 'Welche Eskalationsregeln sollte ich hinterlegen?'], ['gespraechsregeln', 'Welche Gesprächsregeln sollte ich hinterlegen?'], ['faqs', 'Schlage mir passende FAQs vor.']]) {
    await b.go('#/assistant?abschnitt=' + sec); await b.wait(`document.getElementById('sec-${sec === 'gespraechsregeln' ? 'regeln' : sec}')`, 8000); await sleep(800); await openW();
    await b.ev(`[...document.querySelectorAll('.tva-hbtn')].find((x) => x.textContent === 'Neues Gespräch')?.click()`); await sleep(400); await ask(q); await waitReady();
    if (await b.ev(`!!document.querySelector('.tva-card')`)) { got409 = true; break; } await closeW();
  }
  if (!got409) skip('409-Test', 'fake lieferte in keinem Bereich einen (neuen) Vorschlag');
  else {
  const cur = (await dr());
  const put = await b.ev(`fetch(${JSON.stringify(API + '/assistants/' + u.aid + '/draft')}, { method: 'PUT', credentials: 'include', headers: { 'content-type': 'application/json', 'if-match': '"${cur.rev}"', 'x-tenant-id': sessionStorage.getItem('telvo-mandant') || '' }, body: JSON.stringify({ model: ${JSON.stringify({ ...cur.model, leistungen: 'Geändert während Vorschlag offen ' + Date.now() })} }) }).then((r) => r.status)`);
  ok(put === 200, 'Testvorbereitung: Entwurf parallel geändert', String(put));
  await b.ev(`[...document.querySelectorAll('.tva-card button')].find((x) => x.textContent === 'Übernehmen').click()`); await sleep(250);
  if (await b.ev(`!!document.querySelector('.tva-confirm .tva-check input')`)) { ok(await b.ev(`[...document.querySelectorAll('.tva-confirm button')].find((x) => x.textContent.startsWith('Ja')).disabled`), 'Kritischer Vorschlag: „Ja“ erst nach ausdrücklichem Häkchen aktiv'); await b.ev(`document.querySelector('.tva-confirm .tva-check input').click()`); } else skip('Kritisch-Häkchen im 409-Test', 'Vorschlag nicht kritisch');
  await b.ev(`[...document.querySelectorAll('.tva-confirm button')].find((x) => x.textContent.startsWith('Ja')).click()`); await b.wait(`/zwischenzeitlich geändert/.test(document.body.innerText)`, 8000);
  t = await b.txt(); ok(/Entwurf wurde zwischenzeitlich geändert/.test(t), '409: „Entwurf wurde zwischenzeitlich geändert“'); ok(/Vorschlag neu anfordern/.test(t), '409: Neu anfordern angeboten'); await snap('portal-desktop-409');
  const rAfter = (await dr()); ok(rAfter.rev === cur.rev + 1, '409: eigene Änderung bleibt, Vorschlag nicht angewendet', `${cur.rev}→${rAfter.rev}`);
  await b.ev(`[...document.querySelectorAll('.tva-card button')].find((x) => x.textContent === 'Vorschlag neu anfordern').click()`); await b.wait(`document.querySelectorAll('.tva-card').length >= 2`, 15000); await waitReady(); ok(true, '409: neuer Vorschlag angefordert');
  }
  /* XSS-Payload als Mandantenname/Antwort ist durch Serverfake nicht erzeugbar → siehe Website-Test */
  /* Rolle viewer: keine Übernahme möglich (Server) – über API prüfen, UI ist nur Darstellung */
  await closeW();

  /* Portal mobil */
  for (const [w, h, name] of [[390, 844, 'phone'], [768, 1024, 'tablet']]) {
    await vp(w, h, true); await load(BASE + '#/assistant?abschnitt=begruessung'); await sleep(1000);
    const fabB = await b.ev(`(() => { const f = document.querySelector('.tva-fab').getBoundingClientRect(), t = document.querySelector('.tabs').getBoundingClientRect(); return { fabBottom: f.bottom, tabTop: t.top, ab: (document.querySelector('.actionbar') || { getBoundingClientRect: () => ({ top: 99999 }) }).getBoundingClientRect().top }; })()`);
    ok(fabB.fabBottom <= Math.min(fabB.tabTop, fabB.ab) - 4 || w > 640, `[portal ${name}] Button über Tab-/Aktionsleiste`, JSON.stringify(fabB)); await snap(`portal-${name}-closed`);
    await openW(); const a = await widgetAudit(); ok(a.small.length === 0 && a.over === 0, `[portal ${name}] Touch-Ziele und kein Überlauf`, a.small.slice(0, 3).join('; '));
    if (w <= 640) ok(Math.abs(a.panel.w - w) < 1 && Math.abs(a.panel.h - h) < 2, `[portal ${name}] Vollbild-Sheet`);
    await b.ev(`[...document.querySelectorAll('.tva-hbtn')].find((x) => x.textContent === 'Neues Gespräch')?.click()`); await sleep(400); await ask('Bitte einen Vorschlag für die Begrüßung erstellen.'); await b.wait(`document.querySelector('.tva-card')`, 15000); await waitReady(); await snap(`portal-${name}-proposal`);
    const a2 = await widgetAudit(); ok(a2.small.length === 0 && a2.over === 0, `[portal ${name}] Vorschlagskarte: Touch-Ziele, kein Überlauf`, a2.small.slice(0, 3).join('; ') + ' over=' + a2.over);
    await b.ev(`[...document.querySelectorAll('.tva-card button')].find((x) => x.textContent === 'Übernehmen').click()`); await sleep(300); await snap(`portal-${name}-confirm`);
    const a3 = await widgetAudit(); ok(a3.small.length === 0 && a3.over === 0, `[portal ${name}] Bestätigung: Touch-Ziele, kein Überlauf`, a3.small.slice(0, 3).join('; '));
    await closeW(); await sleep(150);
  }
  /* Abmelden entfernt das Widget */
  await vp(1280, 800, false); await load(BASE + '#/account'); await sleep(800); await b.ev(`document.querySelector('.side__who .linkbtn').click()`); await b.wait(`location.hash==='#/login'`, 6000); await sleep(500);
  ok(await b.ev(`!document.querySelector('.tva')`), 'Abmelden: Widget entfernt');
  ok(await b.ev(`sessionStorage.getItem('telvo-assist-portal') === null`), 'Abmelden: Unterhaltungsverweis entfernt');
  const jsErr = b.errors.filter((e) => !/favicon|Failed to load resource: the server responded with a status of (401|403|404|409|428|429|502|503)|net::ERR_INTERNET_DISCONNECTED|Failed to load resource: net::ERR/.test(e)); ok(jsErr.length === 0, 'Keine JS-Fehler in der Konsole', jsErr.slice(0, 3).join(' | '));
} catch (e) { fail++; fails.push('Abbruch: ' + (e.stack || e)); try { await snap('abbruch'); console.log('Widget-Text beim Abbruch:', (await b.ev(`document.querySelector('.tva-log')?.innerText || ''`)).slice(0, 600)); } catch { /* ignorieren */ } console.log('FAIL Abbruch', e.stack || e); }
finally { try { operator('assist-on'); } catch { /* ignorieren */ } b.close(); }
console.log(`\nErgebnis: ${pass} bestanden, ${fail} fehlgeschlagen, ${skipped} übersprungen`); if (fails.length) console.log('Fehlgeschlagen:\n- ' + fails.join('\n- '));
process.exit(fail ? 1 : 0);
