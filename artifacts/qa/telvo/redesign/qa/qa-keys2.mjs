process.env.SHOTS = 'artifacts/qa/telvo/redesign/qa/shots/keys/';
const L = await import('../../../../../scripts/qa-cdp-lib.mjs'); const { start, signup, sleep } = L;
const b = await start(9580 + Math.floor(Math.random()*20));
const key = async (k) => { const code = { Tab: 9, Escape: 27, Enter: 13 }[k]; for (const t of ['rawKeyDown', 'keyUp']) await b.send('Input.dispatchKeyEvent', { type: t, key: k, code: k, windowsVirtualKeyCode: code }); await sleep(120); };
const act = `(() => { const e = document.activeElement; return e.tagName + ':' + (e.textContent||e.getAttribute('aria-label')||'').trim().slice(0,24) + ' in-dialog=' + !!e.closest('dialog[open]') })()`;
try {
  const u = await signup(b, 'k2'); await b.vp(1440, 900); await b.go('#/account'); await sleep(800);
  console.log('Buttons Konto:', await b.ev(`[...document.querySelectorAll('button')].map(x=>x.textContent.trim()).join(' | ')`));
  const t = await b.ev(`(() => { const x = [...document.querySelectorAll('button')].find(x=>/lösch/i.test(x.textContent)); x.focus(); x.click(); return x.textContent.trim(); })()`); await sleep(500);
  console.log('trigger', t, 'dialog offen', await b.ev(`!!document.querySelector('dialog[open]')`), 'Fokus', await b.ev(act));
  for (let i = 0; i < 8; i++) { await key('Tab'); console.log(' tab', i, await b.ev(act)); }
  await key('Escape'); console.log('nach Esc offen:', await b.ev(`!!document.querySelector('dialog[open]')`), 'Fokus', await b.ev(act));
  // Widget Portal
  await b.go('#/'); await sleep(500); await b.ev(`document.querySelector('.tva-fab').click()`); await sleep(1500); console.log('Widget Fokus', await b.ev(`document.activeElement.className + '|' + document.activeElement.tagName`));
  for (let i = 0; i < 6; i++) { await key('Tab'); console.log(' wtab', i, await b.ev(`document.activeElement.className.toString().slice(0,30)+' in-panel='+!!document.activeElement.closest('.tva-panel')`)); }
  await key('Escape'); console.log('Widget nach Esc: panel hidden', await b.ev(`document.querySelector('.tva-panel').hidden`), 'Fokus', await b.ev(`document.activeElement.className.toString().slice(0,30)`));
  // Website Mobilmenü Screenshot
  await b.send('Page.navigate', { url: 'http://localhost:4173/' }); await b.vp(390, 844); await sleep(1500);
  await b.ev(`document.querySelector('.menu-toggle').click()`); await sleep(600); await b.shot('mobilmenue-offen');
  console.log('Menü Elemente:', await b.ev(`[...document.querySelectorAll('.nav a, nav a, header a, header button')].filter(a=>a.getBoundingClientRect().width).map(a=>{const r=a.getBoundingClientRect(); return a.textContent.trim().slice(0,18)+'@'+Math.round(r.top)+'-'+Math.round(r.bottom)}).join(', ')`));
} catch (e) { console.log('ABBRUCH', e.stack.slice(0,300)); }
b.close(); process.exit(0);
