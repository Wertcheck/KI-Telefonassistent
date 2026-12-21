// Mobil-QA des Einrichtungs-Wizards (Chrome per DevTools-Protokoll, ohne Playwright).
// Aufruf: node scripts/qa-wizard-mobile.mjs [dist-Ordner] [vorher|nachher]
// Misst je Schritt (1-6) x Viewport: horizontaler Überlauf, Einleitungshöhe über dem Formular (mobil <= 56 px),
// Erreichbarkeit jedes Bedienelements (elementFromPoint nach Fokus/Scroll, nicht durch Header/Leiste/FAB/Banner verdeckt),
// Touch-Ziele >= 44 px (Touch-Viewports), Fehlermeldung nach leerem Weiter, Fokus/Scroll nach Schrittwechsel,
// Bildschirmtastatur-Simulation (verkleinerte Viewporthöhe), Combobox-Liste. Screenshots: artifacts/qa/telvo/wizard-mobil/<label>/.
import { spawn } from 'node:child_process';
import { mkdir, writeFile } from 'node:fs/promises';
import path from 'node:path';

const dist = path.resolve(process.argv[2] || 'dist');
const label = process.argv[3] || 'nachher';
process.env.SHOTS = `artifacts/qa/telvo/wizard-mobil/${label}/`;
const { start, sleep, SHOTS } = await import('./qa-cdp-lib.mjs');
const WEB = Number(process.env.WIZ_PORT) || 4181;
const VP_ALL = [[360, 800], [390, 844], [412, 915], [768, 1024], [1440, 900], [320, 568], [360, 640]];
const VP = process.env.WIZ_VP ? VP_ALL.filter(([w, h]) => process.env.WIZ_VP.split(',').includes(w + 'x' + h)) : VP_ALL;
const srv = spawn('node', ['scripts/serve.mjs'], { env: { ...process.env, PORT: WEB, DIST: dist }, stdio: 'ignore' });
const b = await start();
const done = () => { try { srv.kill(); } catch {} b.close(); };
process.on('exit', done);
const URL_ = `http://localhost:${WEB}/einrichtung.html`;
let checks = 0; const fails = []; const measures = [];
const ok = (c, m) => { checks++; if (!c) { fails.push(m); console.log('  FAIL:', m); } };

const shot = async (n) => { const r = await b.send('Page.captureScreenshot', { format: 'jpeg', quality: 72 }); await writeFile(SHOTS + n + '.jpg', Buffer.from(r.result.data, 'base64')); };
const setVp = (w, h) => b.send('Emulation.setDeviceMetricsOverride', { width: w, height: h, deviceScaleFactor: 1, mobile: w < 768, screenWidth: w, screenHeight: VPH.h });
let VPH = { h: 0 };

// In der Seite: Hilfsfunktionen (Verdeckung, Sichtbarkeit)
const LIB = `(() => { if (window.__w) return; const vis = (e) => { if (!e.getClientRects().length) return false; const s = getComputedStyle(e); return s.visibility !== 'hidden' && s.display !== 'none'; };
 const hit = (e) => { const r = e.getBoundingClientRect(); const pts = [[r.left + r.width / 2, r.top + r.height / 2], [r.left + r.width / 2, r.top + Math.min(4, r.height / 2)], [r.left + r.width / 2, r.bottom - Math.min(4, r.height / 2)]];
   return pts.every(([x, y]) => { if (x < 0 || y < 0 || x >= innerWidth || y >= innerHeight) return false; const t = document.elementFromPoint(x, y); return !!t && (t === e || e.contains(t) || t.contains(e) || (e.labels && [...e.labels].some((l) => l === t || l.contains(t)))); }); };
 const cover = (e) => { const r = e.getBoundingClientRect(); const ys = [r.top + r.height / 2, r.top + Math.min(4, r.height / 2), r.bottom - Math.min(4, r.height / 2)]; for (const y of ys) { const x = r.left + r.width / 2; const t = document.elementFromPoint(x, y); if (!t || !(t === e || e.contains(t) || t.contains(e))) return (t ? t.tagName + '.' + String(t.className && t.className.baseVal !== undefined ? t.className.baseVal : t.className).slice(0, 30) : 'außerhalb') + '@y' + Math.round(y) + ' scrollY' + Math.round(scrollY); } return 'ok'; };
 const ctl = () => [...document.querySelectorAll('.step:not([hidden]) :is(input,select,textarea,button,summary,a[href]),.wiz__nav button,.wiz__draft button')].filter((e) => vis(e) && !e.closest('[hidden]') && !e.disabled && !e.matches('.sr-only,[type=hidden]') && !(e.closest('.sr-only')) && !(e.matches('a:not(.btn)') && e.closest('p,label')));   // Fließtext-Links sind von der 44-px-Regel ausgenommen (WCAG 2.5.8)
 const target = (e) => (e.matches('input[type=checkbox],input[type=radio]') ? (e.closest('label') || e) : e);
 window.__w = { vis, hit, cover, ctl, target }; })()`;

const step = () => b.ev(`(()=>{const s=[...document.querySelectorAll('.step')].find(n=>!n.hidden);return s?+s.dataset.step:0})()`);
const val = (id, v) => b.ev(`(()=>{const e=document.getElementById(${JSON.stringify(id)});if(!e)return;__q.set(e,${JSON.stringify(v)})})()`);
const next = async () => { await b.ev(`document.querySelector('[data-next]').click()`); await sleep(900); };
const instant = () => b.ev(`document.documentElement.style.scrollBehavior='auto'`);

const FILL = {
  1: async () => { await val('firma', 'UX Heizung GmbH'); await val('kontakt_name', 'Uta Test'); await val('kontakt_email', 'uta@example.test'); await b.ev(`(()=>{const i=document.getElementById('branche_q');i.focus();i.click();document.querySelector('#branche_lb [data-value="handwerk"]').click();i.blur()})()`); },
  2: async () => { await val('leistungen', 'Heizungsbau, Wartung, Notdienst'); },
  3: async () => {},
  4: async () => { await b.ev(`(()=>{const s=document.getElementById('eskal');s.value='mail';s.dispatchEvent(new Event('change',{bubbles:true}))})()`); await val('eskal_ziel', 'uta@example.test'); },
  5: async () => { if (await b.ev(`!document.querySelector('[data-nummer-wert]').hidden`)) await val('nummer_wert', '+49 40 1234567'); },
};
const REQ_EMPTY = { 1: 'firma-e', 2: 'leistungen-e', 5: 'nummer_wert-e', 6: 'consent-e' };
// Textfeld im unteren Bereich je Schritt (für Tastatur-Test)
const KB_FIELD = { 1: 'einzugsgebiet', 2: 'leistungen', 3: 'begruessung', 4: 'eskal_ziel', 5: 'integr_sonst' };

for (const [w, h] of VP) {
  VPH.h = h; const tag = `${w}x${h}`; const touch = w <= 768, phone = w <= 640;
  console.log(`\n== ${tag} ==`);
  await b.send('Emulation.setTouchEmulationEnabled', { enabled: touch });
  await setVp(w, h);
  await b.send('Page.navigate', { url: URL_ }); await sleep(1200); await b.ev('localStorage.clear()');
  await b.send('Page.navigate', { url: URL_ }); await sleep(1500); await b.ev(LIB); await instant();
  const m = { vp: tag };
  for (let s = 1; s <= 6; s++) {
    const t = `${tag} S${s}`;
    ok(await step() === s, `${t}: Schritt ${s} nicht erreicht`);
    await b.ev(`scrollTo(0,0)`); await sleep(150);
    // Fehlermeldung nach leerem Weiter
    if (REQ_EMPTY[s]) {
      await b.ev(s === 6 ? `document.querySelector('[data-handover]').click()` : `document.querySelector('[data-next]').click()`); await sleep(700);
      const e = await b.ev(`(()=>{const el=[...document.querySelectorAll('.step:not([hidden]) .err:not([hidden])')][0];if(!el)return null;const r=el.getBoundingClientRect();const a=document.activeElement;const ar=a.getBoundingClientRect();return{top:Math.round(r.top),bottom:Math.round(r.bottom),hit:__w.hit(el),ah:__w.hit(a),at:Math.round(ar.top),ab:Math.round(ar.bottom),vh:innerHeight}})()`);
      ok(!!e && e.top >= 0 && e.bottom <= e.vh && e.hit, `${t}: Fehlermeldung nach leerem Weiter nicht sichtbar/verdeckt ${JSON.stringify(e)}`);
      ok(!!e && e.ah, `${t}: fokussiertes Feld nach Validierungsfehler verdeckt ${JSON.stringify(e)}`);
      await b.ev(`scrollTo(0,0)`); await sleep(150);
    }
    if (s < 6) await (FILL[s] || (async () => {}))();
    await b.ev(`scrollTo(0,0)`); await sleep(250);
    // Layout-Messwerte am Seitenanfang
    const L = await b.ev(`(()=>{const q=(x)=>document.querySelector(x);const hd=q('.site-header').getBoundingClientRect();const sp=getComputedStyle(q('.site-header')).position;const hb=(sp==='sticky'||sp==='fixed')?hd.bottom:hd.bottom+scrollY;
      const st=q('.stepper').getBoundingClientRect().top+scrollY;const ti=q('.step:not([hidden]) h2').getBoundingClientRect().top+scrollY;const nv=q('.wiz__nav').getBoundingClientRect();
      const bn=q('[data-preview-banner]');const bp=bn?getComputedStyle(bn).position:'-';const nvp=getComputedStyle(q('.wiz__nav')).position;
      const v=(x)=>{const e=q(x);return !!e&&__w.vis(e)&&e.getBoundingClientRect().height>2};
      return{ox:document.documentElement.scrollWidth-innerWidth,hb:Math.round(hb),intro:Math.round(st-hb),title:Math.round(ti-hb),headerPos:sp,bannerPos:bp,navPos:nvp,navH:Math.round(nv.height),subVis:v('.wiz__sub'),portVis:v('.wiz__portrait'),h1H:Math.round(q('.wiz__title').getBoundingClientRect().height),h1:!!q('h1')}})()`);
    m['s' + s] = L;
    ok(L.ox <= 0, `${t}: horizontaler Überlauf ${L.ox}px`);
    ok(L.h1, `${t}: h1 fehlt`);
    if (phone) { ok(L.intro <= 56, `${t}: Einleitungshöhe ${L.intro}px > 56px (Titel ${L.title}px unter Header, h1 ${L.h1H}px, Text sichtbar ${L.subVis}, Bild sichtbar ${L.portVis})`); ok(!L.subVis && !L.portVis, `${t}: Einleitungstext/Bild mobil sichtbar`); }
    if (phone && s === 1) ok(['relative', 'static'].includes(L.headerPos) && ['relative', 'static', '-'].includes(L.bannerPos), `${t}: Header (${L.headerPos}) / Vorschau-Banner (${L.bannerPos}) mobil fixiert`);
    await shot(`s${s}-${tag}`);
    // Alles aufklappen, dann jedes Bedienelement per Tastatur-Fokus erreichen
    await b.ev(`document.querySelectorAll('.step:not([hidden]) details').forEach((d)=>{d.open=true}); ${s === 2 ? `document.querySelector('[data-faq-add]').click();` : ''} 0`); await sleep(200);
    if (s === 2 || s === 6) await shot(`s${s}-offen-${tag}`);
    const R = await b.ev(`(()=>{const bad=[],small=[];let n=0;for(const e of __w.ctl()){n++;e.focus();const sc=e.closest('.sr-only');const r=e.getBoundingClientRect();
      if(!__w.hit(e))bad.push((e.id||e.name||e.className||e.tagName)+' '+Math.round(r.top)+'-'+Math.round(r.bottom)+' verdeckt von '+__w.cover(e)+' [Header '+Math.round(document.querySelector('.site-header').getBoundingClientRect().top)+'/'+Math.round(document.querySelector('.site-header').getBoundingClientRect().bottom)+' '+getComputedStyle(document.querySelector('.site-header')).position+']');
      const tr=__w.target(e).getBoundingClientRect();if(tr.height<43.5||(tr.width<43.5&&!e.matches('input')))small.push((e.id||e.name||e.className||e.tagName)+' '+Math.round(tr.width)+'x'+Math.round(tr.height));}
      document.activeElement.blur();return{n,bad,small}})()`);
    ok(R.bad.length === 0, `${t}: ${R.bad.length} Bedienelemente nicht erreichbar: ${R.bad.slice(0, 4).join(' | ')}`);
    if (touch) ok(R.small.length === 0, `${t}: ${R.small.length} Touch-Ziele < 44 px: ${R.small.slice(0, 4).join(' | ')}`);
    m['s' + s].controls = R.n;
    // Combobox-Liste (Schritt 1, 5): Liste liegt nach Fokus vollständig über der Leiste
    if (s === 1 || s === 5) {
      const id = s === 1 ? 'branche_q' : 'integr_q';
      const C = await b.ev(`(()=>{const i=document.getElementById(${JSON.stringify(id)});i.focus();i.click();const l=document.getElementById(${JSON.stringify(id.replace('_q', '_lb'))});const r=l.getBoundingClientRect();const nv=document.querySelector('.wiz__nav').getBoundingClientRect();const nvp=getComputedStyle(document.querySelector('.wiz__nav')).position;
        const first=l.querySelector('[role=option]');const c=__w.hit(first);const res={lb:Math.round(r.bottom),navTop:Math.round(nv.top),vh:innerHeight,pos:nvp,first:c,listH:Math.round(r.height)};i.blur();return res})()`);
      ok(C.first && C.lb <= C.vh, `${t}: Auswahlliste durch Leiste/Rand verdeckt ${JSON.stringify(C)}`);
      await b.ev(`(()=>{const i=document.getElementById(${JSON.stringify(id)});i.focus();i.click()})()`); await sleep(200); if (phone) await shot(`s${s}-liste-${tag}`); await b.ev(`document.activeElement.blur()`);
    }
    // Bildschirmtastatur
    if (s === 1) { await b.ev(`scrollTo(0,0)`); await sleep(700); const H = await b.ev(`[...document.querySelectorAll('.site-header a,.site-header button')].filter(__w.vis).map((e)=>({n:e.className||e.textContent.trim(),ok:__w.hit(e),h:Math.round(e.getBoundingClientRect().height)}))`);
      ok(H.length > 0 && H.every((x) => x.ok), `${t}: Header-Bedienelemente am Seitenanfang nicht erreichbar ${JSON.stringify(H.filter((x) => !x.ok))}`); }
    if (touch && KB_FIELD[s]) {
      const kh = Math.round(h * 0.52); await b.ev(`document.getElementById(${JSON.stringify(KB_FIELD[s])})?.focus()`); await setVp(w, kh); await sleep(300);   // wie real: erst Fokus, dann schrumpft der Sichtbereich
      const K = await b.ev(`(()=>{const e=document.getElementById(${JSON.stringify(KB_FIELD[s])});if(!e)return{skip:true};e.focus();return new Promise((res)=>setTimeout(()=>{
        const hd=document.querySelector('.site-header');const hp=getComputedStyle(hd).position;const top=(hp==='sticky'||hp==='fixed')?hd.getBoundingClientRect().bottom:0;const nvp=getComputedStyle(document.querySelector('.wiz__nav')).position;
        const nx=document.querySelector('[data-next]');nx.scrollIntoView({block:'end'});const nok=__w.hit(nx);e.blur();e.focus();
        setTimeout(()=>{const r=e.getBoundingClientRect();res({top:Math.round(r.top),bottom:Math.round(r.bottom),vh:innerHeight,vv:Math.round(visualViewport.height),hit:__w.hit(e),cover:__w.cover(e),navPos:nvp,hdr:top,nextOk:nok,cls:!!document.querySelector('.wiz--kb')})},150)},400))})()`);
      if (!K.skip) {
        ok(K.hit && K.top >= 0 && K.bottom <= K.vh, `${t}: Tastatur: Feld ${KB_FIELD[s]} nicht sichtbar/verdeckt ${JSON.stringify(K)}`);
        ok(['static', 'relative'].includes(K.navPos), `${t}: Tastatur: Navigationsleiste bleibt fixiert (${K.navPos})`);
        ok(K.nextOk, `${t}: Tastatur: Weiter nicht erreichbar`);
        if (w === 390 || (w === 360 && h === 640)) { await b.ev(`document.getElementById(${JSON.stringify(KB_FIELD[s])}).focus()`); await sleep(300); await shot(`s${s}-tastatur-${tag}`); }
      }
      await b.ev(`document.activeElement.blur()`); await setVp(w, h); await sleep(300);
    }
    // Weiter: Fokus und Scroll nach Schrittwechsel
    if (s < 6) {
      await b.ev(`scrollTo(0,0)`); await sleep(100);
      await b.ev(`(()=>{const n=document.querySelector('[data-next]');n.scrollIntoView({block:'center'});n.click()})()`); await sleep(1000);
      const F = await b.ev(`(()=>{const a=document.activeElement;const h=document.querySelector('.step:not([hidden]) h2');const r=h.getBoundingClientRect();const hd=document.querySelector('.site-header');const hp=getComputedStyle(hd).position;const top=(hp==='sticky'||hp==='fixed')?hd.getBoundingClientRect().bottom:0;
        return{focus:a===h,top:Math.round(r.top),hdr:Math.round(top),vh:innerHeight,ring:getComputedStyle(h).outlineStyle,hit:__w.hit(h)}})()`);
      ok(F.focus, `${t}: Fokus nach Schrittwechsel nicht auf der Schrittüberschrift`);
      ok(F.top >= F.hdr - 1 && F.top < F.vh * 0.5 && F.hit, `${t}: Schrittüberschrift nach Wechsel nicht sinnvoll sichtbar ${JSON.stringify(F)}`);
      ok(F.ring === 'none', `${t}: Fokusring auf Schrittüberschrift (${F.ring})`);
    }
  }
  measures.push(m);
  ok(b.errors.length === 0, `${tag}: Konsolenfehler ${b.errors.slice(0, 2).join(' | ')}`);
}
await writeFile(SHOTS + 'messwerte.json', JSON.stringify(measures, null, 1));
const summary = measures.map((m) => `${m.vp}: Einleitung ${m.s1.intro}px, Titel ${m.s1.title}px unter Header ${m.s1.hb}px (${m.s1.headerPos}), Leiste ${m.s1.navH}px ${m.s1.navPos}`);
console.log('\nMesswerte:\n  ' + summary.join('\n  '));
console.log(`\n${label}: ${checks - fails.length}/${checks} Prüfungen bestanden, ${fails.length} Befunde`);
done(); process.exit(fails.length ? 1 : 0);
