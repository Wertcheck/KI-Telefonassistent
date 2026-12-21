/* QA: Fokus nie verdeckt (WCAG 2.4.11 Focus Not Obscured). Läuft per Tab durch ALLE fokussierbaren Elemente der Portalansichten
   (Dashboard, Einrichtung, Assistent-Editor mit geöffneten Abschnitten, Tarif, Telefonie, Anrufe, Team, Konto) bei 320/390/768/1440 px und prüft nach
   dem automatischen Scrollen, dass das fokussierte Element vollständig im Sichtfenster liegt und – an fünf Messpunkten (Mitte und vier Ecken, leicht nach
   innen) – nicht von einem position:fixed/sticky-Element (Tab-/Aktionsleiste, Seitenleiste, Kopfzeile, Telvo-Assist-Knopf) überdeckt wird.
   Voraussetzung wie qa-portal-regression: dist gebaut (build + build-portal), serve (4173) und Dev-API (8787) laufen.
   Aufruf: node scripts/qa-focus-visible.mjs   (Exit 1 bei Mängeln; SHOTS=… für Screenshots bei Mängeln) */
process.env.SHOTS = process.env.SHOTS || 'artifacts/qa/telvo/redesign/nachher2/focus/';
const L = await import('./qa-cdp-lib.mjs'); const { start, signup, ready, sleep } = L;
const b = await start(9500 + Math.floor(Math.random() * 40));
const key = async (k) => { const code = { Tab: 9 }[k]; for (const t of ['rawKeyDown', 'keyUp']) await b.send('Input.dispatchKeyEvent', { type: t, key: k, code: k, windowsVirtualKeyCode: code }); await sleep(Number(process.env.SETTLE || 90)); };
const info = `(() => { const e = document.activeElement; if (!e || e === document.body) return null;
  const r = e.getBoundingClientRect(); const fixedOf = (n) => { for (; n && n !== document.documentElement; n = n.parentElement) { const p = getComputedStyle(n).position; if (p === 'fixed' || p === 'sticky') return n; } return null; };
  const lbl = e.tagName + (e.id ? '#' + e.id : '') + ':' + (e.textContent || e.getAttribute('aria-label') || e.name || '').trim().replace(/\\s+/g, ' ').slice(0, 26);
  const vw = document.documentElement.clientWidth, vh = innerHeight;
  const inview = r.width > 0 && r.top >= -0.5 && r.bottom <= vh + 0.5 && r.left >= -0.5 && r.right <= vw + 0.5;
  const pts = [[.5, .5], [.1, .1], [.9, .1], [.1, .9], [.9, .9]]; const cov = [];
  for (const [fx, fy] of pts) { const x = Math.min(Math.max(r.left + r.width * fx, 0), vw - 1), y = Math.min(Math.max(r.top + r.height * fy, 0), vh - 1); const t = document.elementFromPoint(x, y);
    if (t && t !== e && !e.contains(t) && !t.contains(e)) { const f = fixedOf(t); if (f && !f.contains(e)) cov.push(f.tagName + '.' + String(f.className.baseVal ?? f.className).split(' ')[0]); } }
  return { lbl, inview, cov, r: [Math.round(r.top), Math.round(r.bottom)] }; })()`;
const VPS = [[320, 640], [390, 844], [768, 1024], [1440, 900]];
const PAGES = [['Dashboard', '#/'], ['Einrichtung', '#/einrichtung'], ['Assistent-Editor', '#/assistant'], ['Tarif', '#/plan'], ['Telefonie', '#/telephony'], ['Anrufe', '#/calls'], ['Team', '#/team'], ['Konto', '#/account']];
let total = 0, bad = 0; const report = [];
try {
  const u = await signup(b, 'focus'); await ready(b, u).catch(() => {});
  for (const [w, h] of VPS) {
    await b.vp(w, h);
    for (const [name, hash] of PAGES) {
      await b.go(hash); await sleep(900);
      if (name === 'Assistent-Editor') { await b.ev(`(() => { const x = [...document.querySelectorAll('button')].find((y) => y.textContent.trim() === 'Alle öffnen'); if (x) x.click(); document.querySelectorAll('details.sect').forEach((d) => { d.open = true; }); })()`); await sleep(300); }
      await b.ev(`window.scrollTo(0, 0); document.activeElement.blur && document.activeElement.blur()`); await sleep(150);
      const stops = []; let lost = 0;
      for (let i = 0; i < 260; i++) {
        await key('Tab'); const x = await b.ev(info);
        if (!x) { if (++lost > 2) break; continue; }
        if (stops.length > 3 && x.lbl === stops[0].lbl) break;   // einmal herum
        stops.push(x);
        total++;
        if (!x.inview || x.cov.length) { bad++; const m = `${w}x${h} ${name}: ${x.lbl} ${!x.inview ? '[ausserhalb Sichtfenster ' + x.r + ']' : ''} ${x.cov.length ? '[verdeckt von ' + [...new Set(x.cov)].join(',') + ']' : ''}`; report.push(m); if (report.length <= 6) await b.shot(`mangel-${w}-${report.length}`); }
      }
      console.log(`${w}x${h} ${name}: ${stops.length} Stops`);
    }
  }
} catch (e) { console.log('ABBRUCH', e.stack.slice(0, 500)); bad += 1000; }
console.log(`\nFokus-Stops gesamt: ${total}, verdeckt/ausserhalb: ${bad}`);
for (const m of report.slice(0, 40)) console.log('  ' + m);
b.close(); process.exit(bad ? 1 : 0);
