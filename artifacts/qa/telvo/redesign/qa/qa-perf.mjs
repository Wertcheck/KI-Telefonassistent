process.env.SHOTS = 'artifacts/qa/telvo/redesign/qa/shots/perf/';
const L = await import('../../../../../scripts/qa-cdp-lib.mjs'); const { start, sleep } = L;
const label = process.argv[2]; const pages = [['Start', 'http://localhost:4173/'], ['Einrichtung', 'http://localhost:4173/einrichtung.html'], ['Portal-Login', 'http://localhost:4173/portal/#/login']];
const b = await start(9620 + Math.floor(Math.random()*20));
const res = [];
await b.send('Network.setCacheDisabled', { cacheDisabled: true });
await b.send('Page.addScriptToEvaluateOnNewDocument', { source: `window.__p={lcp:0,cls:0};new PerformanceObserver(l=>{for(const e of l.getEntries())window.__p.lcp=e.startTime}).observe({type:'largest-contentful-paint',buffered:true});new PerformanceObserver(l=>{for(const e of l.getEntries())if(!e.hadRecentInput)window.__p.cls+=e.value}).observe({type:'layout-shift',buffered:true});` });
const sizes = {}; let reqs = [];
b.ws.addEventListener('message', (e) => { const m = JSON.parse(e.data); if (m.method === 'Network.responseReceived') reqs.push({ id: m.params.requestId, type: m.params.type, url: m.params.response.url }); if (m.method === 'Network.loadingFinished') sizes[m.params.requestId] = m.params.encodedDataLength; });
for (const [prof, net, cpu] of [['lokal', null, 1], ['Slow4G+CPU4x', { offline: false, latency: 150, downloadThroughput: 1.6e6 / 8, uploadThroughput: 0.75e6 / 8 }, 4]]) {
  await b.send('Network.emulateNetworkConditions', net || { offline: false, latency: 0, downloadThroughput: -1, uploadThroughput: -1 });
  await b.send('Emulation.setCPUThrottlingRate', { rate: cpu });
  for (const vw of [[390, 844], [1440, 900]]) { await b.vp(...vw);
    for (const [name, url] of pages) { const runs = [];
      for (let i = 0; i < 3; i++) { reqs = []; for (const k in sizes) delete sizes[k]; await b.send('Page.navigate', { url: 'about:blank' }); await sleep(300); await b.send('Page.navigate', { url }); await b.wait(`document.readyState==='complete'`, 30000); await sleep(prof === 'lokal' ? 1200 : 2500);
        const t = await b.ev(`(() => { const n = performance.getEntriesByType('navigation')[0]; return { load: Math.round(n.loadEventEnd), dcl: Math.round(n.domContentLoadedEventEnd), lcp: Math.round(__p.lcp), cls: +__p.cls.toFixed(4) }; })()`);
        const by = { js: 0, css: 0, img: 0, font: 0, html: 0, other: 0, audio: 0 }; for (const r of reqs) { const s = sizes[r.id] || 0; const k = r.type === 'Script' ? 'js' : r.type === 'Stylesheet' ? 'css' : r.type === 'Image' ? 'img' : r.type === 'Font' ? 'font' : r.type === 'Document' ? 'html' : r.type === 'Media' ? 'audio' : 'other'; by[k] += s; }
        runs.push({ ...t, req: reqs.length, kb: Math.round(Object.values(by).reduce((a, c) => a + c, 0) / 1024), ...Object.fromEntries(Object.entries(by).map(([k, v]) => [k, Math.round(v / 1024)])) }); }
      const med = (k) => runs.map((r) => r[k]).sort((a, c) => a - c)[1];
      const row = { label, prof, vp: vw.join('x'), page: name }; for (const k of ['load', 'lcp', 'cls', 'req', 'kb', 'js', 'css', 'img', 'font']) row[k] = med(k); console.log(JSON.stringify(row)); res.push(row); } } }
b.close(); process.exit(0);
