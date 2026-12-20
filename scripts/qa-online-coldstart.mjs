// Kaltstart-Simulation (Render Free schläft): API ist beim Laden AUS und kommt nach START_AFTER_MS wieder. Prüft: verständlicher Wartehinweis in Portal und Widget, danach automatisch bedienbar.
// Ablauf: Skript starten, API-Prozess ist vorher beendet; das Skript gibt „API-START“ aus, sobald die API laufen soll (Aufrufer startet sie dann).
import { start, sleep } from './qa-cdp-lib.mjs';
const SITE = process.env.SITE || 'http://localhost:4173/KI-Telefonassistent/';
const b = await start(); let ok = 0, bad = 0; const t = (c, n) => { c ? ok++ : bad++; console.log(`${c ? 'ok  ' : 'FAIL'} ${n}`); };
await b.send('Page.navigate', { url: SITE + 'portal/' });
t(await b.wait(`!!document.querySelector('.demo-wake')`, 20000), 'Portal: Wartehinweis „Demo-Backend wird gestartet“ bei nicht erreichbarer API');
await b.shot('coldstart-portal-wait');
console.log('API-START'); 
t(await b.wait(`location.hash === '#/login' && !document.querySelector('.demo-wake') && /Anmelden/.test(document.body.innerText)`, 120000), 'Portal: nach Start der API automatisch Anmeldeseite, Hinweis weg');
await b.send('Page.navigate', { url: SITE }); await sleep(2500);
await b.ev(`document.querySelector('.tva-fab').click()`); await sleep(500);
t(await b.wait(`!document.querySelector('.tva-input').disabled`, 60000), 'Widget: nach Start bedienbar');
b.close(); console.log(`${ok} ok, ${bad} fail`); process.exit(bad ? 1 : 0);
