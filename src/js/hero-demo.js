/* Hero-Smartphone: Beispielgespräch abspielen.
   Mit Aufnahme (audioUrl): echte Audiowiedergabe, der Chatverlauf folgt den Zeitmarken (Manifest) und der tatsächlichen Audio-Position.
   Ohne Aufnahme: ausdrücklich gekennzeichneter Skript-Ablauf, KEIN Ton.
   Zustand: eine einzige Quelle der Wahrheit (t = aktuelle Position). Der Verlauf ist eine reine Funktion von t: „alle Beiträge, deren Start ≤ t“.
   Er wird inkrementell angehängt (kein Neuaufbau je Tick) und bei Seek zurück/vor passend gekürzt bzw. ergänzt. */
(() => {
  const phone = document.querySelector('[data-phone]');
  if (!phone) return;
  const $ = (s) => phone.querySelector(s);
  let examples = [];
  try { examples = JSON.parse(phone.dataset.examples || '[]'); } catch { /* leer */ }
  if (!examples.length) return;

  const el = { play: $('[data-ph-play]'), seek: $('[data-ph-seek]'), vol: $('[data-ph-vol]'), time: $('[data-ph-time]'), chat: $('[data-ph-chat]'),
    note: $('[data-ph-note]'), state: $('[data-ph-state-t]'), scn: $('[data-ph-scn]'), picks: [...phone.querySelectorAll('[data-ph-pick]')] };
  const fmt = (s) => { s = Math.max(0, s || 0); return `${String(Math.floor(s / 60)).padStart(2, '0')}:${String(Math.floor(s % 60)).padStart(2, '0')}`; };
  const reduce = matchMedia('(prefers-reduced-motion: reduce)').matches;

  let started = false, finished = false, idx = 0, audio = null, playing = false, loading = false, t = 0, dur = 0, raf = 0, last = 0, mode = 'script';
  let lastMark = -2, starts = [], timesOk = false, shown = 0, userScrollUntil = 0, smoothUntil = 0, lastTurn = -1;
  const ex = () => examples[idx];
  const turnsOf = () => (Array.isArray(ex().turns) ? ex().turns : []).map((x) => (Array.isArray(x) ? [x[0] === 'ki' ? 'ki' : 'an', String(x[1] ?? '')] : ['an', '']));
  const turnLen = (txt) => Math.max(2.4, txt.length * 0.055);
  const scriptDur = () => turnsOf().reduce((a, [, x]) => a + turnLen(x), 0);
  const src = () => phone.dataset.audio || ex().audioUrl || '';

  /* Startzeit je Beitrag. Bevorzugt die echten Zeitmarken der Aufnahme; fehlen sie (oder passt die Anzahl nicht),
     wird die Gesamtdauer nach Textlänge auf die Beiträge verteilt – nie nach fester Anzahl oder Dauer. */
  function computeStarts() {
    const turns = turnsOf(), times = ex().times;
    timesOk = mode === 'audio' && Array.isArray(times) && times.length === turns.length && times.every((p) => Array.isArray(p) && isFinite(p[0]) && isFinite(p[1]) && p[1] >= p[0]);
    if (timesOk) return times.map((p) => p[0]);
    const w = turns.map(([, x]) => (mode === 'audio' ? Math.max(1, x.length) : turnLen(x)));
    const sum = w.reduce((a, b) => a + b, 0) || 1, scale = mode === 'audio' && dur ? dur / sum : 1;
    let acc = 0; return w.map((x) => { const s = acc; acc += x * scale; return s; });
  }
  const endOf = (i) => (timesOk ? ex().times[i][1] : i + 1 < starts.length ? starts[i + 1] : dur);
  /** Anzahl der Beiträge, die zur Position tt bereits begonnen haben (zählt ALLE, nie „springt“ über Beiträge hinweg). */
  const countAt = (tt) => { let n = 0; while (n < starts.length && starts[n] <= tt + 0.02) n++; return n; };

  function append(turn, animate) {
    const [w, txt] = turn;
    const li = document.createElement('li'); li.className = w === 'ki' ? 'is-ki' : 'is-an';
    if (!animate) li.style.animation = 'none';
    const who = document.createElement('span'); who.className = 'who'; who.textContent = w === 'ki' ? 'Telvo-Assistent' : 'Anrufer';
    li.append(who, document.createTextNode(txt)); el.chat.append(li);
  }
  function resetChat() { el.chat.replaceChildren(); shown = 0; lastTurn = -1; lastMark = -2; userScrollUntil = 0; el.chat.scrollTop = 0; }

  /** Verlauf auf Position t bringen (inkrementell) und die aktuelle Stelle im Blick halten. */
  function sync(jump = false) {
    const turns = turnsOf();
    const want = finished ? turns.length : started || t > 0 ? Math.min(turns.length, countAt(t)) : 0;
    const before = shown;
    if (want < shown) { while (shown > want) { el.chat.lastElementChild?.remove(); shown--; } }
    else { const animate = !jump && !reduce && want - shown === 1; while (shown < want) { append(turns[shown], animate); shown++; } }
    const cur = shown - 1, mark = finished ? -1 : cur;   // Endzustand: keine „aktuelle“ Markierung
    if (mark !== lastMark) { el.chat.querySelector('.is-now')?.classList.remove('is-now'); el.chat.children[mark]?.classList.add('is-now'); lastMark = mark; }
    follow(cur, cur !== lastTurn || shown !== before, jump);
    lastTurn = cur;
  }
  /** Scrollen nur im Chatfeld. Kurze Beiträge: vollständig sichtbar am unteren Rand. Lange Beiträge (höher als das Feld): mitlaufend nach Sprechfortschritt. */
  function follow(cur, changed, jump) {
    const li = el.chat.children[cur]; if (!li || performance.now() < userScrollUntil) return;
    const H = el.chat.clientHeight; if (!H) return;
    const top = li.offsetTop, h = li.offsetHeight, pad = 6;
    let target;
    if (h <= H - pad) target = top + h - H + pad;
    else { const s = starts[cur] ?? 0, e = endOf(cur), p = e > s ? Math.min(1, Math.max(0, (t - s) / (e - s))) : 0; target = top - pad + p * (h - H + 2 * pad); }
    target = Math.max(0, Math.round(target));
    if (Math.abs(el.chat.scrollTop - target) < 2) return;
    const now = performance.now();
    if (changed) { el.chat.scrollTo({ top: target, behavior: reduce || jump ? 'auto' : 'smooth' }); smoothUntil = now + (reduce || jump ? 150 : 600); }
    else if (now > smoothUntil) { el.chat.scrollTop = target; smoothUntil = now + 150; }   // eigene Scrolls nicht als Nutzer-Scroll deuten
  }

  const lastUi = {};
  const put = (key, node, prop, val) => { if (lastUi[key] !== val) { lastUi[key] = val; node[prop] = val; } };
  function ui(jump = false) {
    phone.classList.toggle('is-playing', playing);
    if (playing) started = true;
    phone.classList.toggle('is-started', started);
    phone.classList.toggle('is-loading', loading);
    const pl = playing ? 'Beispielgespräch pausieren' : 'Beispielgespräch abspielen';
    if (lastUi.pl !== pl) { lastUi.pl = pl; el.play.setAttribute('aria-label', pl); }   // Label wechselt, daher kein aria-pressed
    put('tab', el.chat, 'tabIndex', started ? 0 : -1);   // unsichtbarer, leerer Verlauf nicht fokussierbar
    put('state', el.state, 'textContent', loading ? 'Lädt …' : playing ? 'Beispiel läuft' : finished ? 'Beendet' : t > 0 ? 'Pausiert' : 'Bereit');
    put('time', el.time, 'textContent', fmt(t));
    const sv = dur ? String(Math.round((Math.min(t, dur) / dur) * 1000)) : '0';
    if (lastUi.seek !== sv) { lastUi.seek = sv; el.seek.value = sv; el.seek.setAttribute('aria-valuetext', `${fmt(t)} von ${dur ? fmt(dur) : '--:--'}`); }
    sync(jump);
  }
  function noteText() {
    el.note.textContent = mode === 'audio' ? 'Beispielgespräch (Aufnahme)' : 'Beispiel-Skript · keine Aufnahme, kein Ton';
  }

  /* Eine einzige Aktualisierungsschleife. Bei Audio ist currentTime die maßgebliche Zeit; ohne Aufnahme läuft eine eigene Uhr. */
  function loop(now) {
    raf = 0; if (!playing) return;
    if (mode === 'audio') { if (audio) t = audio.currentTime; }
    else { t = Math.min(dur, Math.max(0, t + Math.max(0, now - last) / 1000)); last = now; if (t >= dur) { playing = false; finished = true; t = dur; ui(); return; } }
    ui(); raf = requestAnimationFrame(loop);
  }
  const startLoop = () => { if (!raf) { last = performance.now(); raf = requestAnimationFrame(loop); } };
  const stopLoop = () => { if (raf) cancelAnimationFrame(raf); raf = 0; };
  function stop() { playing = false; stopLoop(); if (audio) audio.pause(); }
  function dropAudio() { const a = audio; audio = null; if (a) { a.pause(); a.removeAttribute('src'); a.load(); } }

  function load() {
    stop(); dropAudio();
    t = 0; started = false; finished = false; loading = false; for (const k in lastUi) delete lastUi[k];
    resetChat();
    const u = src();
    mode = u ? 'audio' : 'script';
    el.vol.parentElement.hidden = mode !== 'audio';
    if (mode === 'audio') {
      dur = Number(ex().duration) || 0; el.seek.disabled = !dur;   // Dauer aus dem Manifest: Seek schon vor dem ersten Laden möglich
      const a = (audio = new Audio()); a.preload = 'none'; a.src = u; a.volume = Number(el.vol.value) / 100;
      const live = (fn) => (...args) => { if (audio === a) fn(...args); };   // Ereignisse einer verworfenen Instanz ignorieren
      a.addEventListener('loadedmetadata', live(() => { if (isFinite(a.duration) && a.duration) { dur = a.duration; starts = computeStarts(); } el.seek.disabled = !dur; ui(); }));
      a.addEventListener('timeupdate', live(() => { t = a.currentTime; ui(); }));
      a.addEventListener('seeked', live(() => { t = a.currentTime; if (finished && t < (dur || a.duration || 0) - 0.25) finished = false; ui(true); }));   // Springen aus dem Endzustand heraus
      a.addEventListener('waiting', live(() => { loading = true; ui(); }));
      a.addEventListener('canplay', live(() => { loading = false; ui(); }));
      a.addEventListener('play', live(() => {
        t = a.currentTime; playing = true; finished = false; startLoop();
        window.dispatchEvent(new CustomEvent('telvo:audio-start', { detail: phone }));   // andere Player pausieren (nie zwei Aufnahmen gleichzeitig)
        ui();
      }));
      a.addEventListener('playing', live(() => { loading = false; playing = true; startLoop(); ui(); }));
      a.addEventListener('pause', live(() => { if (a.ended) return; playing = false; loading = false; stopLoop(); t = a.currentTime; ui(); }));
      a.addEventListener('ended', live(() => { playing = false; loading = false; finished = true; stopLoop(); t = dur || a.duration || t; ui(); }));
      a.addEventListener('error', live(() => {
        playing = false; loading = false; stopLoop(); dropAudio();
        mode = 'script'; el.vol.parentElement.hidden = true; dur = scriptDur(); starts = computeStarts(); t = 0; finished = false; resetChat(); el.seek.disabled = false;
        el.note.textContent = 'Die Aufnahme konnte nicht geladen werden. Es läuft das Beispiel-Skript ohne Ton.'; ui();
      }));
    } else { dur = scriptDur(); el.seek.disabled = false; }
    starts = computeStarts();
    if (mode !== 'audio' || audio) noteText();
    ui();
  }
  async function toggle() {
    if (playing) { stop(); ui(); return; }
    if (mode === 'audio') {
      const a = audio; if (!a) return;
      loading = a.readyState < 3; ui();
      try { await a.play(); } catch (e) { if (audio === a && e?.name !== 'AbortError') { loading = false; ui(); el.note.textContent = 'Wiedergabe nicht möglich. Bitte erneut versuchen.'; } }
      return;
    }
    if (finished || t >= dur) { t = 0; finished = false; resetChat(); }
    playing = true; started = true; startLoop(); ui();
  }
  function pick(i) {
    idx = i; el.picks.forEach((b, k) => b.setAttribute('aria-pressed', String(k === i)));
    el.scn.textContent = ex().label; phone.dataset.scenario = ex().id; load();
  }
  function seekTo(v) {
    userScrollUntil = 0; finished = false; t = Math.min(Math.max(0, v), dur || 0);
    if (mode === 'audio' && audio) audio.currentTime = t; else last = performance.now();
    if (t > 0) started = true;
    ui(true);
  }

  el.play.addEventListener('click', toggle);
  el.picks.forEach((b, i) => b.addEventListener('click', () => pick(i)));
  el.seek.addEventListener('input', () => { if (dur) seekTo((Number(el.seek.value) / 1000) * dur); });
  el.vol.addEventListener('input', () => { if (audio) audio.volume = Number(el.vol.value) / 100; });
  /* Manuelles Scrollen im Verlauf hat Vorrang: Auto-Scroll pausiert kurz */
  const userScrolled = () => { userScrollUntil = performance.now() + 3500; };
  for (const ev of ['wheel', 'touchstart', 'pointerdown']) el.chat.addEventListener(ev, userScrolled, { passive: true });
  el.chat.addEventListener('scroll', () => { if (performance.now() > smoothUntil) userScrolled(); }, { passive: true });   // fortlaufend: auch Touch-Trägheit und gehaltener Scrollbalken
  el.chat.addEventListener('keydown', () => { userScrollUntil = performance.now() + 3500; });
  window.addEventListener('telvo:audio-start', (e) => { if (e.detail !== phone && playing) { stop(); ui(); } });
  document.addEventListener('visibilitychange', () => { if (document.hidden && playing) { stop(); ui(); } });
  phone.telvoScenario = () => ex().id;
  pick(0);
})();
