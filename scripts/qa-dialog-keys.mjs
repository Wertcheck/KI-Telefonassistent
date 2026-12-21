/* QA: Tastaturbedienung des Dialogs „Konto wirklich löschen lassen?“ (Konto → Konto löschen) und des „Mehr“-Sheets (mobil):
   Öffnen per Enter am Auslöser, Fokus landet im Dialog, Tab/Shift+Tab verlassen den Dialog nicht (Fokusfalle), Escape schließt,
   Fokus kehrt zum Auslöser zurück, es wird nichts beantragt. Voraussetzung wie qa-focus-visible (dist, serve 4173, Dev-API 8787). */
process.env.SHOTS = process.env.SHOTS || 'artifacts/qa/telvo/redesign/nachher2/dialog/';
const L = await import('./qa-cdp-lib.mjs'); const { start, signup, ready, sleep } = L;
const b = await start(9540 + Math.floor(Math.random() * 40));
let pass = 0, fail = 0; const ok = (c, n, x = '') => { c ? pass++ : fail++; console.log(`${c ? 'ok  ' : 'FAIL'} ${n} ${x}`); };
const KEYS = { Tab: [9, 'Tab'], Escape: [27, 'Escape'], Enter: [13, 'Enter'] };
const key = async (k, shift = false) => { const [code] = KEYS[k]; const mods = shift ? 8 : 0; await b.send('Input.dispatchKeyEvent', { type: k === 'Enter' ? 'keyDown' : 'rawKeyDown', key: k, code: k, windowsVirtualKeyCode: code, modifiers: mods, ...(k === 'Enter' ? { text: '\r' } : {}) }); await b.send('Input.dispatchKeyEvent', { type: 'keyUp', key: k, code: k, windowsVirtualKeyCode: code, modifiers: mods }); await sleep(150); };
const inDlg = `!!document.activeElement.closest('dialog[open]')`;
/* Natives Modal-<dialog>: Tab verlässt den Dialog nur in die Browseroberfläche (activeElement = body) – nie auf Seitenelemente dahinter (inert). */
const trapped = `(() => { const a = document.activeElement; return !!a.closest('dialog[open]') || a === document.body; })()`;
try {
  const u = await signup(b, 'dlg'); await ready(b, u).catch(() => {});
  /* ---- Konto löschen (Desktop) ---- */
  await b.vp(1440, 900); await b.go('#/account'); await sleep(900);
  await b.ev(`(() => { const s = document.querySelector('[aria-labelledby=del-h]'); const i = s.querySelector('input'); __q.set(i, ${JSON.stringify(L.PW)}); })()`);
  await b.ev(`(() => { const s = document.querySelector('[aria-labelledby=del-h]'); [...s.querySelectorAll('button')].find((x) => /Löschung beantragen/.test(x.textContent)).focus(); })()`);
  await key('Enter'); await sleep(300);
  ok(await b.ev(`!!document.querySelector('dialog[open]')`), 'Konto-löschen: Enter am Auslöser öffnet den Dialog');
  ok(await b.ev(inDlg), 'Konto-löschen: Fokus liegt im Dialog', await b.ev(`document.activeElement.textContent`));
  let inside = 0; for (let i = 0; i < 12; i++) { await key('Tab'); if (await b.ev(trapped)) inside++; }
  ok(inside === 12, 'Konto-löschen: Fokusfalle (Tab ×12: nie ein Element hinter dem Dialog)', `${inside}/12`);
  inside = 0; for (let i = 0; i < 6; i++) { await key('Tab', true); if (await b.ev(trapped)) inside++; }
  ok(inside === 6, 'Konto-löschen: Fokusfalle (Shift+Tab ×6: nie ein Element hinter dem Dialog)', `${inside}/6`);
  await b.shot('konto-loeschen-dialog');
  await key('Escape'); await sleep(300);
  ok(await b.ev(`!document.querySelector('dialog[open]')`), 'Konto-löschen: Escape schließt den Dialog');
  const back = await b.ev(`document.activeElement.textContent.trim()`);
  ok(/Löschung beantragen/.test(back), 'Konto-löschen: Fokus kehrt zum Auslöser zurück', back);
  const st = await b.api('GET', '/account/deletion'); ok(st.status === 200 && !st.body.requestedAt && !st.body.status?.requested, 'Konto-löschen: Escape beantragt nichts', JSON.stringify(st.body).slice(0, 80));
  /* ---- Mehr-Sheet (mobil) ---- */
  await b.vp(390, 844); await b.go('#/'); await sleep(700);
  await b.ev(`[...document.querySelectorAll('button')].find((x) => x.textContent.trim() === 'Mehr').focus()`); await key('Enter'); await sleep(400);
  ok(await b.ev(`!!document.querySelector('dialog[open]')`), 'Mehr-Sheet: Enter öffnet');
  ok(await b.ev(inDlg), 'Mehr-Sheet: Fokus im Sheet');
  inside = 0; for (let i = 0; i < 12; i++) { await key('Tab'); if (await b.ev(trapped)) inside++; }
  ok(inside === 12, 'Mehr-Sheet: Fokusfalle (Tab ×12: nie ein Element hinter dem Sheet)', `${inside}/12`);
  await key('Escape'); await sleep(300);
  ok(await b.ev(`!document.querySelector('dialog[open]')`), 'Mehr-Sheet: Escape schließt');
  ok(await b.ev(`document.activeElement.textContent.trim()`) === 'Mehr', 'Mehr-Sheet: Fokus zurück auf „Mehr“');
} catch (e) { ok(false, 'ABBRUCH', e.stack.slice(0, 300)); }
console.log(`\n${pass} ok, ${fail} fehlgeschlagen`);
b.close(); process.exit(fail ? 1 : 0);
