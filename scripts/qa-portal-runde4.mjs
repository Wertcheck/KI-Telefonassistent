// Kundensicht-Audit (Runde 4) für das Kundenportal: Chrome per DevTools-Protokoll gegen die echte Dev-API (ohne Playwright).
// Voraussetzung (nur lokal!): Dev-API mit TELVO_TELEPHONY_DRIVER=test-live (scripts/dev-api.sh), Portal statisch gebaut und ausgeliefert.
//   PORTAL=http://localhost:4173/portal/ API=http://localhost:8787/api/v1 node scripts/qa-portal-runde4.mjs
// Optional QA_PSQL (siehe scripts/qa-cdp-lib.mjs): erzwingt zusätzlich den Zustand „fehlgeschlagen“ in der Dev-DB (sonst übersprungen und so ausgewiesen).
// Prüft: Netzwerkausfall/API aus (Start, Login, Aktion, Seite, Wiederholen), Texte ohne Rohtechnik (24 Zustände), alle Portal-Links, Dashboard-Karten,
//        Konto löschen/widerrufen, Aktivitätsprotokoll ohne Rohcodes, Einrichtung: blockiert/abgebrochen/Wiederholung, Rollen Leser/Bearbeiter (403 verständlich),
//        Dialog (ESC, Fokus zurück), Doppelklick, abgelaufene Sitzung, Audits (Überlauf, Touch ≥ 44 px, Kontrast) bei 360/390/768/1280.
import * as L from './qa-cdp-lib.mjs';
const b = await L.start(); const { ev, go, has, txt, send, sleep } = b;
let pass = 0, fail = 0; const fails = []; const ok = (c, n, x = '') => { c ? pass++ : (fail++, fails.push(n)); console.log(`${c ? 'ok  ' : 'FAIL'} ${n} ${x}`); };
const block = (on) => send('Network.setBlockedURLs', { urls: on ? [`*${new URL(L.API).host}*`] : [] });
const key = async (k, code, vk) => { await send('Input.dispatchKeyEvent', { type: 'rawKeyDown', key: k, code, windowsVirtualKeyCode: vk }); await send('Input.dispatchKeyEvent', { type: 'keyUp', key: k, code, windowsVirtualKeyCode: vk }); };
const VP = [[360, 740], [390, 844], [768, 1024], [1280, 800]];
const auditAll = async (name) => { for (const [w, h] of VP) { await b.vp(w, h); await sleep(250); const a = await b.audit(); ok(a.hs <= 0 && !a.small.length && !a.contrast.length, `[${w}] ${name}: kein Überlauf, Touch ≥ 44 px, Kontrast AA`, `(Überstand ${a.hs}, klein ${a.small.slice(0, 3).join('; ')}, Kontrast ${a.contrast.slice(0, 2).join('; ')})`); } await b.vp(390, 844); };
const RX = /\b(undefined|NaN|null|\[object|exception|stack ?trace|HTTP ?\d{3}|failed|success|internal|ECONN|fetch failed|TypeError|SyntaxError|JSON|Fehlercode)\b|\{"|":"/i;
const lint = async (tag) => { const t = await txt(); const m = t.match(RX); ok(!m, `Text ohne Rohtechnik: ${tag}`, m ? '…' + t.slice(Math.max(0, m.index - 40), m.index + 60).replace(/\n/g, ' ') : ''); };
try {
  await b.vp(390, 844);
  /* A. Netzwerkausfall */
  await b.fresh(); await block(true); await send('Page.navigate', { url: L.BASE }); await sleep(1500);
  ok(await has('Das Portal ist gerade nicht erreichbar') && await has('Der Server ist nicht erreichbar'), 'Start bei API-Ausfall: verständliche Meldung statt stiller Anmeldeseite');
  ok(await ev(`!!__q.B('Erneut versuchen')`), 'Start bei API-Ausfall: „Erneut versuchen“ vorhanden');
  await block(false); await b.click('Erneut versuchen'); ok(await b.wait(`location.hash === '#/login'`) && await has('Anmelden'), 'Erneut versuchen nach Rückkehr der API → Anmeldeseite');
  await block(true); await b.fill('E-Mail-Adresse', 'a@example.test'); await b.fill('Passwort', 'irgendwas12345'); await ev(`__q.B('Anmelden').click()`); await sleep(1200);
  ok((await txt()).includes('Der Server ist nicht erreichbar. Bitte prüfen Sie Ihre Verbindung'), 'Login bei API-Ausfall: Meldung am Formular'); await block(false);

  /* B. Registrierung + Texte */
  const u = await L.signup(b, 'r4'); ok(true, 'Owner angelegt (Übergabe-Token, E-Mail-Bestätigung, MFA)', u.email);
  await go('#/'); await sleep(900); const dash = await txt();
  ok(await ev(`!!document.querySelector('a[href="#/telephony"]') && !!document.querySelector('a[href="#/team"]') && !!document.querySelector('a[href="#/calls"]')`), 'Übersicht verlinkt Telefonie, Anrufe und Team (auf dem Handy nicht in der Tab-Leiste)');
  ok(!/Aktiv: starter|: starter/.test(dash), 'Übersicht: Tarifname statt roher ID');
  const pages = ['#/', '#/einrichtung', '#/assistant', '#/plan', '#/telephony', '#/calls', '#/team', '#/account', '#/nix'];
  for (const st of ['neu', 'bereit']) { if (st === 'bereit') { const r = await L.ready(b, u); ok(r.sub === 200 && r.pub === 200, 'Tarif gewählt, Konfiguration veröffentlicht, Pool-Nummer (Dev)', JSON.stringify(r)); } for (const r of pages) { await go(r); await sleep(1100); await lint(`${st} ${r}`); } }
  /* C. Links */
  const known = new Set(['', 'login', 'register', 'check-email', 'verify', 'forgot', 'reset', 'newsletter/confirm', 'newsletter/unsubscribe', 'mfa', 'invite', 'einrichtung', 'assistant', 'telephony', 'plan', 'account', 'team', 'calls']);
  const hrefs = new Set(); for (const r of pages.slice(0, -1)) { await go(r); await sleep(900); for (const h of await ev(`[...document.querySelectorAll('a[href]')].map(a=>a.getAttribute('href'))`)) hrefs.add(h); }
  const dead = []; for (const h of hrefs) { if (h.startsWith('#/')) { if (!known.has(h.slice(2).split('?')[0].replace(/\/$/, ''))) dead.push(h); } else if (!h.startsWith('#') && !/^https?:/.test(h)) { const r = await fetch(new URL(h, L.BASE)); if (!r.ok) dead.push(`${h} (${r.status})`); else if (h.includes('#')) { const id = h.split('#')[1]; const html = await r.text(); if (!html.includes(`id="${id}"`)) dead.push(`${h} (Anker fehlt)`); } } }
  ok(dead.length === 0, `Alle Portal-Links (${hrefs.size}) führen zu Routen/Dateien/Ankern`, dead.join(' '));
  /* D. Konto löschen */
  await go('#/account'); await has('Konto löschen'); await sleep(1000);
  await b.click('Löschung beantragen'); ok((await txt()).includes('Bitte geben Sie Ihr Passwort zur Bestätigung ein.') && await ev(`document.activeElement.name === 'delete-password'`), 'Löschung: leeres Passwort → Feldfehler, Fokus im Feld');
  await b.fill('Passwort zur Bestätigung', 'falsches-pw-123456'); await b.click('Löschung beantragen'); await has('Konto wirklich löschen lassen?');
  await key('Escape', 'Escape', 27); await sleep(300); ok(await ev(`!document.querySelector('dialog')`), 'Dialog schließt mit Escape');
  await b.click('Löschung beantragen'); await has('Konto wirklich löschen lassen?'); await b.click('Ja, Löschung beantragen', 'dialog'); await sleep(900); ok((await txt()).includes('Das Passwort ist nicht korrekt.'), 'Löschung: falsches Passwort → Meldung am Feld');
  await b.fill('Passwort zur Bestätigung', L.PW); await b.click('Löschung beantragen'); await has('Konto wirklich löschen lassen?'); await b.click('Ja, Löschung beantragen', 'dialog'); await sleep(1300);
  ok((await txt()).includes('Die Löschung Ihres Kontos ist beantragt') && /Frühestens am \d\d\.\d\d\.\d{4}/.test(await txt()), 'Löschung beantragt: Datum der frühestmöglichen Löschung sichtbar');
  const aud = await ev(`[...([...document.querySelectorAll('section.card')].find((c) => c.querySelector('h2')?.textContent === 'Aktivitätsprotokoll')?.querySelectorAll('.vlist strong') || [])].map(x=>x.textContent)`); ok(aud.includes('Löschung des Kontos beantragt') && !aud.some((x) => /^[a-z]+\.[a-z_.]+$/.test(x)), 'Aktivitätsprotokoll: lesbare Bezeichnungen, keine Rohcodes', aud.slice(0, 4).join(' / '));
  await auditAll('Konto (Löschung beantragt)');
  await b.click('Löschung widerrufen'); await sleep(1100); ok((await txt()).includes('Löschung beantragen') && !(await txt()).includes('Löschung Ihres Kontos ist beantragt'), 'Löschung widerrufen → wieder beantragbar');
  /* E. Dialog: Fokus zurück, Doppelklick */
  await go('#/plan'); await has('Vormerkung zurückziehen'); await ev(`__q.B('Vormerkung zurückziehen').focus()`); await ev(`__q.B('Vormerkung zurückziehen').click()`); await sleep(300); await key('Escape', 'Escape', 27); await sleep(300);
  ok(await ev(`document.activeElement.textContent.trim() === 'Vormerkung zurückziehen'`), 'Dialog: Fokus kehrt nach Escape zum auslösenden Button zurück');
  await b.api('POST', '/billing/subscription/cancel'); await go('#/account'); await go('#/plan'); await has('Abrechnungsintervall'); await sleep(500);
  await ev(`(() => { window.__n = 0; const f = window.fetch; window.fetch = (u, o) => { if (String(u).endsWith('/billing/subscription') && o && o.method === 'POST') window.__n++; return f(u, o); }; const bt = [...document.querySelectorAll('article')].find((a) => a.querySelector('h2').textContent === 'Business').querySelector('button'); bt.click(); bt.click(); })()`); await sleep(1400);
  ok((await ev('window.__n')) === 1, 'Doppelklick auf Tarifwahl sendet genau eine Anfrage');
  /* F. Einrichtung: blockiert → abbrechen → Wiederholung; Fehlerseite */
  await b.api('POST', '/dev/telephony/sandbox-mode', { mode: 'number_busy' });
  await go('#/einrichtung'); await has('Aktueller Stand'); await sleep(500); await b.click('Einrichtung starten');
  ok(await b.wait(`__q.txt().includes('Wir warten auf eine Voraussetzung')`, 40000), 'Blockiert: „Wir warten auf eine Voraussetzung“ (Nummer belegt)');
  const bt = await txt(); ok(bt.includes('Telvo wurde informiert') && !/Fehlercode|nummer_belegt|validiert|gestartet\b.*·/.test(bt.split('Verlauf')[1] || ''), 'Blockiert: verständlicher Text, keine Fehlercodes im Verlauf');
  ok(!/Gewählt: (starter|business)/.test(bt), 'Schritt „Tarif“: Tarifname statt roher ID');
  await auditAll('Einrichtung (blockiert)');
  await b.click('Einrichtung abbrechen'); await has('Einrichtung abbrechen?'); await b.click('Ja, abbrechen', 'dialog'); ok(await b.wait(`__q.txt().includes('Die Einrichtung wurde abgebrochen')`, 8000) && await ev(`!!__q.B('Einrichtung starten')`), 'Abbrechen: Zustand „Abgebrochen“, Neustart möglich');
  await b.api('POST', '/dev/telephony/sandbox-mode', { mode: 'provider_timeout' }); await b.click('Einrichtung starten');
  ok(await b.wait(`__q.txt().includes('Ein technischer Fehler ist aufgetreten')`, 40000) && !(await txt()).includes('Fehlercode'), 'Wiederholbarer Anbieterfehler: verständlicher Hinweis, kein Fehlercode');
  const forced = L.psql(`update provisioning_jobs set stage='failed', attempts=5, next_run_at=now()+interval '1 day' where tenant_id in (select m.tenant_id from memberships m join users u on u.id=m.user_id where u.email='${u.email}') and stage not in ('canceled','active') returning stage`);
  if (forced === null) console.log('SKIP „fehlgeschlagen“ (QA_PSQL nicht gesetzt)'); else {
    ok(await b.wait(`__q.txt().includes('Einrichtung fehlgeschlagen')`, 15000) && (await txt()).includes('Ein Schritt der Einrichtung konnte auch nach mehreren automatischen Versuchen nicht abgeschlossen werden') && !(await txt()).includes('wird automatisch wiederholt'), 'Fehlgeschlagen: eindeutiger Text (kein „wird automatisch wiederholt“), Wiederholen/Angaben anpassen');
    await auditAll('Einrichtung (fehlgeschlagen)');
    await b.api('POST', '/dev/telephony/sandbox-mode', { mode: 'ok' }); await b.click('Einrichtung wiederholen'); ok(await b.wait(`__q.txt().includes('Bereit zur Prüfung und Freigabe')`, 90000), 'Wiederholen → automatisch bis „Bereit zur Prüfung und Freigabe“');
  }
  await b.api('POST', '/dev/telephony/sandbox-mode', { mode: 'ok' });
  /* G. Abgelaufene Sitzung bei Aktion */
  await send('Network.deleteCookies', { name: 'telvo_session', domain: new URL(L.BASE).hostname }); await go('#/plan'); ok(await b.wait(`location.hash === '#/login'`) && await has('Ihre Sitzung ist abgelaufen'), 'Sitzung abgelaufen → Anmeldung mit Hinweis');
  /* H. Rollen */
  await b.fresh(); await b.go('#/login'); await b.has('Anmelden'); await b.fill('E-Mail-Adresse', u.email); await b.fill('Passwort', L.PW); await b.ev(`__q.B('Anmelden').click()`); await b.has('Code aus der Authenticator-App');
  await b.fill('Code aus der Authenticator-App', L.totpAt(u.secret, Math.floor(Date.now() / 30000) + 1)); await b.ev(`__q.B('Bestätigen').click()`); await b.wait(`location.hash === '#/'`);
  const invs = { viewer: await L.invite(b, 'viewer'), editor: await L.invite(b, 'editor') };
  for (const role of ['viewer', 'editor']) {
    await L.joinAs(b, invs[role], role); const label = role === 'viewer' ? 'Leser' : 'Bearbeiter';
    const aid = u.aid; const hdr = await ev(`sessionStorage.getItem('telvo-mandant')`);
    ok(!!hdr, `${label}: Mandant der Einladung aktiv`);
    ok(await ev(`!__q.B('Team') && ![...document.querySelectorAll('nav a')].some(a => a.textContent === 'Team')`), `${label}: kein Team-Eintrag in der Navigation`);
    await go('#/team'); await sleep(900); ok((await txt()).includes('Das Team verwalten können nur Inhaber und Administratoren'), `${label}: #/team zeigt verständlichen Hinweis`);
    await go('#/einrichtung'); await has('Aktueller Stand'); await sleep(700); ok(/(können|erteilen) nur Inhaber und Administratoren/.test(await txt()) && await ev(`[...document.querySelectorAll('button')].filter(__q.vis).filter(x => ['Einrichtung starten', 'Prüfen und freigeben …', 'Einrichtung wiederholen', 'Einrichtung abbrechen'].includes(x.textContent)).every(x => x.disabled)`), `${label}: Start/Freigabe/Wiederholen gesperrt, Erklärung sichtbar`);
    await go('#/plan'); await sleep(900); ok(!(await ev(`!![...document.querySelectorAll('button')].find(x=>x.textContent==='Diesen Tarif wählen' && !x.disabled)`)), `${label}: Tarifwahl gesperrt`);
    for (const [m, p, body] of [['POST', `/assistants/${aid}/publish`, { note: 'x' }], ['POST', '/billing/subscription', { planId: 'starter', interval: 'monthly' }], ['POST', `/assistants/${aid}/onboarding/submit`, {}], ['GET', '/team/members'], ['POST', '/account/deletion', { password: 'x' }]]) { const r = await b.api(m, p, body); ok(r.status === 403 && r.body?.message === 'Dafür fehlt Ihnen die Berechtigung.', `${label}: ${m} ${p.replace(aid, ':id')} → 403 mit deutscher Meldung`, `${r.status} ${r.body?.message}`); }
    await go('#/assistant'); await has('Name des Assistenten'); await sleep(500); ok(role === 'viewer' ? (await txt()).includes('Mit Ihrer Rolle können Sie die Konfiguration nur ansehen') : (await txt()).includes('Sie können Entwürfe speichern'), `${label}: Editor-Hinweis zur Rolle`);
  }
  const own = b.errors.filter((e) => !/Failed to load resource/.test(e)); ok(own.length === 0, 'Keine Konsolenfehler/Exceptions', own.slice(0, 3).join(' | '));
} catch (e) { fail++; fails.push('ABBRUCH: ' + e.message); console.log('ABBRUCH', e.stack || e.message); await b.shot('abbruch').catch(() => {}); }
finally { console.log(`\nErgebnis: ${pass} ok, ${fail} Fehler`); fails.forEach((f) => console.log(' -', f)); b.close(); process.exit(fail ? 1 : 0); }
