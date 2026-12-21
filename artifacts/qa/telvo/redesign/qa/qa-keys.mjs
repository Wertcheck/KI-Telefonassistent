process.env.SHOTS = 'artifacts/qa/telvo/redesign/qa/shots/keys/';
const L = await import('../../../../../scripts/qa-cdp-lib.mjs');
const { start, signup, sleep } = L;
const SITE = 'http://localhost:4173/';
const b = await start(9540 + Math.floor(Math.random()*20));
const key = async (k, mods = 0) => { const code = { Tab: 9, Escape: 27, Enter: 13 }[k]; for (const t of ['rawKeyDown', 'keyUp']) await b.send('Input.dispatchKeyEvent', { type: t, key: k, code: k, windowsVirtualKeyCode: code, modifiers: mods }); await sleep(Number(process.env.SETTLE||40)); };
const info = `(() => { const e = document.activeElement; if (!e || e === document.body) return null; const cs = getComputedStyle(e); const r = e.getBoundingClientRect(); const ring = (cs.outlineStyle !== 'none' && parseFloat(cs.outlineWidth) > 0) || (cs.boxShadow && cs.boxShadow !== 'none');
  const ring2 = ring || !!e.closest('label,.tv-field,.choice,.field,.card')?.matches(':focus-within');
  let cov = false; if (r.width) { const t = document.elementFromPoint(Math.min(Math.max(r.left + r.width/2,1),innerWidth-1), Math.min(Math.max(r.top + r.height/2,1),innerHeight-1)); cov = !!t && t !== e && !e.contains(t) && !t.contains(e); }
  return { t: e.tagName + (e.id ? '#' + e.id : '') + ':' + (e.textContent || e.getAttribute('aria-label') || e.name || '').trim().slice(0, 22), ring: ring2, ow: cs.outlineWidth + ' ' + cs.outlineStyle, cov, inview: r.top >= 0 && r.bottom <= innerHeight }; })()`;
const walk = async (name, n = 40) => { const seq = []; const bad = []; for (let i = 0; i < n; i++) { await key('Tab'); const x = await b.ev(info); if (!x) { bad.push('Fokus verloren @' + i); continue; } seq.push(x.t); if (!x.ring) bad.push('kein Fokusring: ' + x.t); if (x.cov) bad.push('verdeckt: ' + x.t); if (!x.inview) bad.push('ausserhalb Viewport: ' + x.t); } console.log(`## ${name}: ${seq.length} Stops; erste: ${seq.slice(0, 5).join(' | ')}`); console.log(`   Mängel (${bad.length}): ${[...new Set(bad)].slice(0, 12).join(' ; ')}`); };
const trap = async (name, closeSel, n = 25) => { const inside = []; for (let i = 0; i < n; i++) { await key('Tab'); inside.push(await b.ev(`!!document.activeElement.closest('dialog[open],[role=dialog],[class*=tva-panel],.tva-panel,.tva-dialog,.tva-root,.tva-head,.tva-body')`)); } const esc = await (async () => { await key('Escape'); await sleep(300); return b.ev(`!document.querySelector('dialog[open]') `); })(); console.log(`## ${name}: Fokus blieb im Dialog bei ${inside.filter(Boolean).length}/${n} Tabs; Escape schliesst: ${esc}`); };
try {
  await b.vp(1440, 900);
  await b.send('Page.navigate', { url: SITE }); await sleep(2000);
  await key('Tab'); console.log('Skip-Link erster Stop:', await b.ev(info));
  await walk('Website Startseite desktop', 45);
  await b.send('Page.navigate', { url: SITE + 'einrichtung.html' }); await sleep(1500); await key('Tab'); console.log('Wizard erster Stop:', JSON.stringify(await b.ev(info))); await walk('Wizard Schritt 1', 25);
  await b.fresh(); await b.go('#/login'); await sleep(500); await walk('Portal Login', 10);
  const u = await signup(b, 'keys'); await L.ready(b, u).catch(() => {});
  await b.go('#/'); await sleep(600); await walk('Dashboard desktop', 30);
  await b.go('#/assistant'); await sleep(900); await walk('Assistent-Editor desktop', 60);
  await b.vp(390, 844); await b.go('#/assistant'); await sleep(900); await walk('Assistent-Editor mobil 390', 50);
  await b.go('#/'); await sleep(500);
  await b.ev(`[...document.querySelectorAll('button')].find(x=>x.textContent.trim()==='Mehr').focus()`); await b.ev(`[...document.querySelectorAll('button')].find(x=>x.textContent.trim()==='Mehr').click()`); await sleep(400); console.log('Mehr-Sheet offen:', await b.ev(`!!document.querySelector('dialog[open]')`), 'Fokus im Sheet:', await b.ev(`!!document.activeElement.closest('dialog')`)); await trap('Mehr-Sheet', '', 12);
  console.log('Fokus nach Escape zurück auf Mehr:', await b.ev(`document.activeElement.textContent.trim().slice(0,10)`));
  await b.vp(1440, 900); await b.go('#/account'); await sleep(700);
  const opened = await b.ev(`(() => { const x = [...document.querySelectorAll('button')].find(x=>/Löschung beantragen|Konto löschen/i.test(x.textContent)); if (!x) return false; x.focus(); x.click(); return true; })()`); await sleep(500); console.log('Löschen-Dialog geöffnet:', opened); await trap('Konto-löschen-Dialog', '', 12);
  console.log('Fokus nach Escape:', await b.ev(`document.activeElement.textContent.trim().slice(0,20)`));
  await b.send('Page.navigate', { url: SITE }); await sleep(1500);
  await b.ev(`document.querySelector('.tva-fab').focus()`); await key('Enter'); await sleep(1200); await trap('Assist-Widget (Website)', '', 15);
  console.log('Fokus nach Escape (Widget):', await b.ev(`document.activeElement.className.slice(0,20)`));
  await b.send('Page.navigate', { url: SITE }); await sleep(1500); await b.vp(390, 844); await sleep(500);
  const menu = await b.ev(`(() => { const x = document.querySelector('[aria-controls][aria-expanded],.menu-toggle,.nav-toggle'); if(!x) return null; x.focus(); x.click(); return x.className; })()`); await sleep(500); console.log('Mobilmenü:', menu); if (menu) { await walk('Mobilmenü offen', 14); }
  console.log('Konsole:', JSON.stringify(b.errors.slice(0, 6)));
} catch (e) { console.log('ABBRUCH', e.stack.slice(0, 400)); }
b.close(); process.exit(0);
