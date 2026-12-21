/* QA: Zielgrößen (WCAG 2.5.8 Target Size Minimum 24 px = Pflicht; Telvo-Ziel 44 px) aller sichtbaren Textlinks und Link-Schaltflächen.
   „Fließtext-Link“ = steht zwischen eigenem Fließtext im selben Elternelement (WCAG-Ausnahme „Inline“) und wird nur gezählt, nicht bewertet.
   Alle übrigen Links (allein in Zeile/Block, Listen, Fußzeile, Menü) müssen ≥ 44 px hoch sein (Touch, < 1024 px; Desktop: ≥ 32 px) und dürfen nie < 24 px sein (Pflicht).
   Umfang: Website (Start, Einrichtung, Rechtsseiten, Kontakt) und Portal (Dashboard, Einrichtung, Assistent, Tarif, Telefonie, Anrufe, Team, Konto, Anmeldung)
   bei 390 (Touch) und 1440 px. Voraussetzung wie qa-focus-visible (dist gebaut, serve 4173, Dev-API 8787). Exit 1 bei Verstößen gegen das 44-px-Ziel. */
process.env.SHOTS = process.env.SHOTS || 'artifacts/qa/telvo/redesign/nachher2/links/';
const L = await import('./qa-cdp-lib.mjs'); const { start, signup, ready, sleep } = L;
const SITE = process.env.SITE || 'http://localhost:4173/';
const b = await start(9540 + Math.floor(Math.random() * 40));
const probe = `(() => {
  const vis = (e) => { const r = e.getBoundingClientRect(); const cs = getComputedStyle(e); return r.width > 0 && r.height > 0 && cs.visibility !== 'hidden' && !e.closest('[hidden],dialog:not([open]),[inert]'); };
  const out = { n: 0, inline: 0, bad: [], hard: [] };
  for (const e of document.querySelectorAll('a[href],button.linkbtn,.linkbtn')) {
    if (!vis(e) || e.classList.contains('skip') || e.matches('.tv-btn,.btn,.chip,.tab,.tv-tabbar__item,.tv-sidenav__item,.brand')) continue;
    const r = e.getBoundingClientRect(); out.n++;
    const own = [...e.parentNode.childNodes].reduce((a, n) => a + (n !== e && n.nodeType === 3 ? n.textContent.trim().replace(/^[·|–-]+$/, '').length : 0), 0) >= 12;   // Satz im Elternelement
    if (own) { out.inline++; continue; }
    const lbl = (e.textContent || e.getAttribute('aria-label') || e.getAttribute('href') || '').trim().replace(/\\s+/g, ' ').slice(0, 30);
    const item = lbl + ' ' + Math.round(r.width) + 'x' + Math.round(r.height);
    if (r.height < 23.5 || r.width < 23.5) out.hard.push(item); else if (r.height < (innerWidth < 1024 ? 43.5 : 31.5)) out.bad.push(item);
  } return out; })()`;
let bad = 0, hard = 0, n = 0, inl = 0; const lines = [];
const check = async (name, vw) => { const x = await b.ev(probe); n += x.n; inl += x.inline; bad += x.bad.length; hard += x.hard.length; lines.push(`${vw} ${name}: ${x.n} Links (${x.inline} im Fließtext), < 44 px: ${x.bad.length}, < 24 px: ${x.hard.length}${x.bad.length ? '  → ' + [...new Set(x.bad)].slice(0, 6).join(' | ') : ''}${x.hard.length ? '  !! ' + x.hard.join(' | ') : ''}`); };
try {
  for (const [w, h] of [[390, 844], [1440, 900]]) { await b.vp(w, h); await b.fresh(); await b.go('#/login'); await sleep(600); await check('Portal Anmeldung', w); }
  const u = await signup(b, 'links'); await ready(b, u).catch(() => {});
  for (const [w, h] of [[390, 844], [1440, 900]]) {
    await b.vp(w, h);
    for (const p of ['', 'einrichtung.html', 'kontakt.html', 'impressum.html', 'datenschutz.html', 'agb.html']) { await b.send('Page.navigate', { url: SITE + p }); await sleep(1100); await check('Website /' + p, w); }
    await b.send('Page.navigate', { url: L.BASE }); await sleep(1500);
    for (const [name, hash] of [['Dashboard', '#/'], ['Einrichtung', '#/einrichtung'], ['Assistent', '#/assistant'], ['Tarif', '#/plan'], ['Telefonie', '#/telephony'], ['Anrufe', '#/calls'], ['Team', '#/team'], ['Konto', '#/account']]) { await b.go(hash); await sleep(800); await check('Portal ' + name, w); }
  }
} catch (e) { console.log('ABBRUCH', e.stack.slice(0, 400)); bad += 1000; }
for (const l of lines) console.log(l);
console.log(`\nLinks gesamt ${n} (davon ${inl} im Fließtext, nicht bewertet); Standalone-Links < 44 px: ${bad}; < 24 px (WCAG 2.5.8): ${hard}`);
b.close(); process.exit(bad || hard ? 1 : 0);
