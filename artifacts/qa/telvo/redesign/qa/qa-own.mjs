// Unabhängige QA (Prüfer): Überlauf, Touch-Ziele, Verdeckung (elementFromPoint beim Durchscrollen), Kontrast, Konsole, Tastatur. Nur lesend gegen lokale Dev-Instanz.
process.env.SHOTS = 'artifacts/qa/telvo/redesign/qa/shots/own/';
const L = await import('../../../../../scripts/qa-cdp-lib.mjs');
const { start, signup, sleep, BASE } = L;
const b = await start(9500 + Math.floor(Math.random()*30));
const out = { issues: [], rows: [] }; const P = (k, v) => { out.rows.push(k + ': ' + JSON.stringify(v)); console.log(k, JSON.stringify(v)); };
const probe = `(async () => {
  const vis = (e) => { const r = e.getBoundingClientRect(); const cs = getComputedStyle(e); return r.width > 0 && r.height > 0 && cs.visibility !== 'hidden' && !e.closest('[hidden],dialog:not([open])'); };
  const sel = 'a[href],button,input:not([type=hidden]),select,textarea,summary';
  const res = { hs: document.documentElement.scrollWidth - innerWidth, small: [], covered: [], fixed: [], n: 0, cover: 0 };
  for (const e of document.querySelectorAll('*')) { const cs = getComputedStyle(e); if ((cs.position === 'fixed' || cs.position === 'sticky') && vis(e)) { const r = e.getBoundingClientRect(); res.fixed.push(e.tagName + '.' + String(e.className.baseVal ?? e.className).slice(0,24) + ' h' + Math.round(r.height)); } }
  const seen = new Set();
  for (const e of document.querySelectorAll(sel)) {
    if (!vis(e)) continue; const r0 = e.getBoundingClientRect(); const lbl = e.tagName + ':' + (e.textContent || e.getAttribute('aria-label') || e.name || e.id || '').trim().slice(0, 25);
    res.n++;
    if (e.type !== 'checkbox' && e.type !== 'radio' && !(e.tagName === 'A' && e.closest('p,li,footer,.tv-footer')) && (r0.height < 43.5 || r0.width < 43.5) && !seen.has('s' + lbl)) { seen.add('s' + lbl); res.small.push(lbl + ' ' + Math.round(r0.width) + 'x' + Math.round(r0.height)); }
    e.focus(); await new Promise(r => setTimeout(r, 15));
    const r = e.getBoundingClientRect(); const cx = Math.min(Math.max(r.left + r.width / 2, 1), innerWidth - 1), cy = Math.min(Math.max(r.top + r.height / 2, 1), innerHeight - 1);
    const t = document.elementFromPoint(cx, cy);
    if (t && t !== e && !e.contains(t) && !t.contains(e)) { res.cover++; if (!seen.has('c' + lbl)) { seen.add('c' + lbl); res.covered.push(lbl + ' (fokussiert) verdeckt von ' + t.tagName + '.' + String(t.className.baseVal ?? t.className).slice(0, 24)); } }
  }
  scrollTo(0, 0); return res; })()`;
const routes = ['#/', '#/einrichtung', '#/assistant', '#/plan', '#/telephony', '#/calls', '#/team', '#/account'];
const vps = [[320,640],[360,740],[390,844],[768,1024],[1024,768],[1440,900]];
try {
  const u = await signup(b, 'own'); await L.ready(b, u).catch(()=>{});
  await b.go('#/'); 
  for (const [w, h] of vps) {
    await b.vp(w, h);
    for (const r of routes) {
      await b.go(r); await sleep(700);
      if (r === '#/assistant') await b.ev(`document.querySelectorAll('details').forEach(d=>d.open=true)`);
      const x = await b.ev(probe);
      const con = x.hs > 0 || x.covered.length || x.small.length;
      P(`${w}x${h} ${r}`, { hs: x.hs, n: x.n, cover: x.cover, small: x.small.slice(0, 8), covered: x.covered.slice(0, 6), fixed: x.fixed.slice(0,6) });
      if (w === 390 || w === 1440) { const c = await b.ev(`(${(await import('../../../../../scripts/qa-contrast-fn.mjs')).contrastFn})()`); if (c.length) P(`  KONTRAST ${w} ${r}`, c.slice(0, 8)); }
    }
  }
  P('console', b.errors.slice(0, 10));
} catch (e) { console.log('ABBRUCH', e.message); }
b.close(); process.exit(0);
