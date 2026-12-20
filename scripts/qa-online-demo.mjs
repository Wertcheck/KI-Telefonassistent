// Browser-QA der ONLINE-DEMO (Chrome/CDP) im Render-Zuschnitt: Website + Portal statisch unter /KI-Telefonassistent/ (Origin A), API im Demo-Profil auf einer ANDEREN Site (Origin B).
// Lokal: Website http://localhost:4173, API http://127.0.0.1:8787 (localhost und 127.0.0.1 sind cross-site) → Bearer-Geräte-Sitzung, keine Cookies.
// Aufruf: SITE=http://localhost:4173/KI-Telefonassistent/ API=http://127.0.0.1:8787/api/v1 node scripts/qa-online-demo.mjs
import { start, sleep, SHOTS } from './qa-cdp-lib.mjs';
import { totpAt } from '../server/core/security.mjs';
const SITE = process.env.SITE || 'http://localhost:4173/KI-Telefonassistent/';
process.env.PORTAL = SITE + 'portal/';
const PW = 'Telvo-Demo-Passwort-9!';
let pass = 0, fail = 0; const fails = [];
const ok = (c, n, x = '') => { c ? pass++ : (fail++, fails.push(n)); console.log(`${c ? 'ok  ' : 'FAIL'} ${n} ${x}`); };
const b = await start();
const set = (id, v) => b.ev(`(() => { const e = document.getElementById(${JSON.stringify(id)}); const p = e.tagName === 'TEXTAREA' ? HTMLTextAreaElement.prototype : HTMLInputElement.prototype; Object.getOwnPropertyDescriptor(p, 'value').set.call(e, ${JSON.stringify(v)}); e.dispatchEvent(new Event('input', { bubbles: true })); e.dispatchEvent(new Event('change', { bubbles: true })); })()`);
const next = async () => { await b.ev(`document.querySelector('[data-next]').click()`); await sleep(300); };
const step = () => b.ev(`(() => { const s = document.querySelector('[data-step]:not([hidden])'); return s ? Number(s.dataset.step) : -1; })()`);
const t0 = Date.now();
try {
  await b.send('Page.navigate', { url: SITE }); await sleep(2500);
  ok(await b.ev(`document.body.classList.contains('is-preview')`), 'Website: Vorschau-Banner');
  const nav = await b.ev(`[...document.querySelectorAll('a')].filter((a) => /portal/.test(a.href)).map((a) => a.textContent.trim() + '→' + a.getAttribute('href')).slice(0, 4)`);
  ok(nav.length > 0, 'Website: Link zum Kundenportal/Anmelden sichtbar', JSON.stringify(nav));
  ok(await b.ev(`!!document.querySelector('.tva-fab')`), 'Website: Assist-Widget gemountet');
  await b.ev(`document.querySelector('.tva-fab').click()`); await sleep(1500);
  await b.ev(`[...document.querySelectorAll('.tva-chip')].find((c) => c.textContent === 'Was kostet Telvo?').click()`);
  ok(await b.wait(`document.querySelectorAll('.tva-msg--assistant').length > 0 && document.querySelector('.tva-log').getAttribute('aria-busy') === 'false'`, 20000), 'Website: Widget beantwortet Frage (Cross-Origin, credentials omit)');
  ok(await b.ev(`!!document.querySelector('.tva-tag--sim') && !document.querySelector('.tva-tag--sim').hidden`), 'Website: Simulation im Widget gekennzeichnet');
  await b.shot('online-website-widget');

  // ---- Wizard (echtes Backend) ----
  await b.send('Page.navigate', { url: SITE + 'einrichtung.html' }); await sleep(1500); await b.ev('localStorage.clear()'); await b.send('Page.navigate', { url: SITE + 'einrichtung.html' }); await sleep(1500);
  const email = `demo-${Date.now()}@example.test`;
  await set('firma', 'Praxis Demo GmbH'); await set('kontakt_name', 'Dana Demo'); await set('kontakt_email', email);
  await b.ev(`(()=>{const i=document.getElementById('branche_q');i.focus();i.click();})()`); await sleep(150); await b.ev(`document.querySelector('#branche_lb [data-value="praxis"]')?.click()`); await sleep(150);
  await next(); await set('leistungen', 'Terminvergabe, Rezeptanfragen'); for (let i = 0; i < 3; i++) await next();
  let s = await step(); for (let g = 0; g < 4 && s < 6; g++) { const e = await b.ev(`!!document.getElementById('nummer_wert') && !document.getElementById('nummer_wert').closest('[hidden]')`); if (e) await set('nummer_wert', '+49 40 1234567'); await next(); s = await step(); }
  ok(s === 6, 'Wizard: Abschluss erreicht', 'Schritt ' + s);
  await b.ev(`(()=>{const c=document.querySelector('[name=consent]');c.checked=true;c.dispatchEvent(new Event('change',{bubbles:true}))})()`);
  await b.ev(`document.querySelector('[data-handover]').click()`);
  ok(await b.wait(`location.href.includes('/portal/') && location.hash.includes('handover=')`, 30000), 'Wizard: Übergabe an das Portal (Cross-Origin) → Portal-Registrierung', await b.ev('location.href'));

  // ---- Portal: Registrierung (Demo: sofort aktiv) → Login → MFA ----
  await b.has('Konto anlegen', 8000);
  ok(await b.ev(`!!document.querySelector('.demo-banner')`), 'Portal: Demo-Hinweis sichtbar');
  await b.fill('E-Mail-Adresse', email); await b.fill('Passwort', PW); await b.fill('Ihr Name', 'Dana Demo'); await b.fill('Firma', 'Praxis Demo GmbH'); await b.ev(`document.getElementById('terms').click()`);
  await sleep(2300); await b.ev(`__q.B('Konto anlegen').click()`);
  ok(await b.wait(`location.hash==='#/login'`, 15000), 'Portal: Registrierung → Anmeldung ohne Mailbestätigung (Demo)');
  await b.fill('E-Mail-Adresse', email); await b.fill('Passwort', PW); await b.ev(`__q.B('Anmelden').click()`);
  ok(await b.wait(`location.hash==='#/mfa'`, 15000), 'Portal: Login (Bearer-Gerätesitzung) → MFA-Einrichtung');
  ok(await b.ev(`(() => { try { return !!JSON.parse(sessionStorage.getItem('telvo-bearer')).at; } catch { return false; } })()`), 'Bearer-Token in sessionStorage');
  const ck = (await b.send('Network.getAllCookies')).result.cookies.filter((c) => /telvo/.test(c.name));
  ok(ck.length === 0, 'Kein Sitzungs-Cookie gesetzt (kein Drittanbieter-Cookie nötig)', JSON.stringify(ck.map((c) => c.name)));
  await b.wait(`document.querySelector('.secret')`);
  const secret = (await b.ev(`document.querySelector('.secret').textContent`)).replace(/\s/g, '');
  await b.fill('6-stelliger Code', totpAt(secret, Math.floor(Date.now() / 30000))); await b.ev(`__q.B('Code bestätigen und aktivieren').click()`); await b.has('Recovery-Codes');
  await b.ev(`__q.L('Ich habe die Recovery-Codes gesichert').click()`); await b.ev(`[...document.querySelectorAll('button')].find((x) => x.textContent === 'Weiter').click()`);
  ok(await b.wait(`location.hash==='#/'`, 10000), 'Portal: Dashboard erreicht');
  await sleep(800); await b.shot('online-portal-dashboard');
  const me = await b.api('GET', '/me'); ok(me.status === 200, 'API /me mit Bearer', String(me.status));

  // ---- Assistent + Telvo Assist ----
  await b.go('#/assistant?abschnitt=konflikt'); await b.wait(`document.getElementById('sec-konflikt')`, 10000); await sleep(800);
  ok(await b.ev(`!!document.querySelector('.tva-fab')`), 'Portal: Assist-Widget gemountet');
  await b.ev(`document.querySelector('.tva-fab').click()`); await sleep(600);
  await b.ev(`[...document.querySelectorAll('.tva-chip')].find((c) => c.textContent === 'Welche Konfliktregeln sollte ich hinterlegen?').click()`);
  ok(await b.wait(`document.querySelector('.tva-card')`, 25000), 'Assist: Frage → strukturierter Vorschlag (Bearer, fake)');
  await b.ev(`[...document.querySelectorAll('.tva-card button')].find((x) => x.textContent === 'Übernehmen').click()`); await sleep(400);
  const crit = await b.ev(`!!document.querySelector('.tva-confirm .tva-check input')`); if (crit) { await b.ev(`document.querySelector('.tva-confirm .tva-check input').click()`); await sleep(100); }
  await b.ev(`[...document.querySelectorAll('.tva-confirm button')].find((x) => x.textContent.startsWith('Ja')).click()`);
  ok(await b.wait(`/übernommen/i.test(document.querySelector('.tva-card')?.textContent || '')`, 15000), 'Assist: Vorschlag übernommen (nach Bestätigung)');
  await b.shot('online-assist-applied');
  await b.ev(`document.querySelector('.tva-hbtn--ic').click()`); await sleep(200);

  // ---- weitere Bereiche ----
  await b.go('#/calls'); ok(await b.has('Anrufe', 8000), 'Portal: Anrufe-Seite lädt (leer)'); await b.shot('online-portal-calls');
  await b.go('#/plan'); ok(await b.has('Tarif', 8000), 'Portal: Tarif-Seite');
  const sub = await b.api('POST', '/billing/subscription', { planId: 'starter', interval: 'monthly' }); ok([200, 201].includes(sub.status), 'Tarifwahl (Sandbox)', String(sub.status));
  await b.go('#/telephony'); ok(await b.has('Rufnummer', 8000) || await b.has('Telefon', 2000), 'Portal: Telefonie-Seite'); await b.go('#/team'); ok(await b.has('Team', 8000), 'Portal: Team-Seite');
  await b.go('#/einrichtung'); ok(await b.has('Einrichtung', 8000), 'Portal: Einrichtung');

  // ---- Neuladen (Sitzung bleibt), Token-Erneuerung, Logout ----
  await b.send('Page.reload'); await sleep(2500); ok(await b.ev(`location.hash !== '#/login'`) && await b.has('Einrichtung', 8000), 'Neuladen: Sitzung bleibt (sessionStorage)');
  await b.ev(`(() => { const t = JSON.parse(sessionStorage.getItem('telvo-bearer')); t.at = 'tvo_at_ungueltig'; sessionStorage.setItem('telvo-bearer', JSON.stringify(t)); })()`);
  const rf = await b.api('GET', '/me'); ok(rf.status === 200, 'Abgelaufenes Zugriffs-Token → automatische Erneuerung per Refresh-Token', String(rf.status));
  await b.go('#/account'); await sleep(600);
  await b.ev(`__q.B('Abmelden')?.click()`); ok(await b.wait(`location.hash==='#/login'`, 8000), 'Logout → Anmeldeseite'); ok(await b.ev(`sessionStorage.getItem('telvo-bearer') === null`), 'Logout: Token entfernt');
  const after = await b.api('GET', '/me'); ok(after.status === 401, 'Nach Logout: API 401', String(after.status));
  await b.shot('online-portal-logout');
  const errs = b.errors.filter((e) => !/401|Failed to load resource/.test(e)); ok(errs.length === 0, 'Keine Konsolenfehler', JSON.stringify(errs.slice(0, 3)));
} catch (e) { fail++; fails.push('Abbruch: ' + e.message); console.log('FEHLER', e.stack); }
b.close();
console.log(`\n${pass} ok, ${fail} fail in ${Math.round((Date.now() - t0) / 1000)} s`); if (fail) console.log('Fehlgeschlagen:\n- ' + fails.join('\n- '));
process.exit(fail ? 1 : 0);
