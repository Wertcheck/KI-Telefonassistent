/* Hero-Smartphone: Beispielgespräch abspielen.
   Mit Aufnahme (audioUrl): echte Audiowiedergabe. Ohne Aufnahme: ausdrücklich gekennzeichneter Skript-Ablauf, KEIN Ton. */
(() => {
  const phone = document.querySelector('[data-phone]');
  if (!phone) return;
  const $ = (s) => phone.querySelector(s);
  let examples = [];
  try { examples = JSON.parse(phone.dataset.examples || '[]'); } catch { /* leer */ }
  if (!examples.length) return;

  const el = { play: $('[data-ph-play]'), seek: $('[data-ph-seek]'), vol: $('[data-ph-vol]'), time: $('[data-ph-time]'), chat: $('[data-ph-chat]'),
    note: $('[data-ph-note]'), state: $('[data-ph-state-t]'), scn: $('[data-ph-scn]'), picks: [...phone.querySelectorAll('[data-ph-pick]')] };
  const fmt = (s) => `${String(Math.floor(s / 60)).padStart(2, '0')}:${String(Math.floor(s % 60)).padStart(2, '0')}`;
  const reduce = matchMedia('(prefers-reduced-motion: reduce)').matches;

  let idx = 0, audio = null, playing = false, t = 0, dur = 0, raf = 0, last = 0, mode = 'script';
  const ex = () => examples[idx];
  const turnLen = (txt) => Math.max(2.4, txt.length * 0.055);
  const scriptDur = () => ex().turns.reduce((a, [, x]) => a + turnLen(x), 0);
  const src = () => phone.dataset.audio || ex().audioUrl || '';

  function renderChat() {
    const turns = ex().turns, n = turns.length;
    let upto = 0;
    if (mode === 'script') { let acc = 0; turns.forEach(([, x], i) => { if (t >= acc) upto = i + 1; acc += turnLen(x); }); if (!playing && t === 0) upto = 0; }
    else if (dur) upto = t > 0 || playing ? Math.min(n, Math.floor((t / dur) * n) + 1) : 0;
    const shown = turns.slice(0, upto).slice(-3);
    el.chat.innerHTML = '';
    if (!shown.length) { const li = document.createElement('li'); li.className = 'is-empty'; li.textContent = 'Tippen Sie auf Play, um ein Beispielgespräch zu starten.'; el.chat.append(li); return; }
    for (const [w, txt] of shown) {
      const li = document.createElement('li'); li.className = w === 'ki' ? 'is-ki' : 'is-an';
      const who = document.createElement('span'); who.className = 'who'; who.textContent = w === 'ki' ? 'Telvo-Assistent' : 'Anrufer';
      li.append(who, document.createTextNode(txt)); el.chat.append(li);
    }
  }
  function ui() {
    phone.classList.toggle('is-playing', playing);
    el.play.setAttribute('aria-pressed', String(playing));
    el.play.setAttribute('aria-label', playing ? 'Beispielgespräch pausieren' : 'Beispielgespräch abspielen');
    el.state.textContent = playing ? 'Beispiel läuft' : t > 0 && t < dur ? 'Pausiert' : 'Bereit';
    el.time.textContent = fmt(t);
    el.seek.value = dur ? String(Math.round((t / dur) * 1000)) : '0';
    el.seek.setAttribute('aria-valuetext', `${fmt(t)} von ${dur ? fmt(dur) : '--:--'}`);
    renderChat();
  }
  function noteText() {
    el.note.textContent = mode === 'audio' ? 'Beispielgespräch (Aufnahme)' : 'Beispiel-Skript · keine Aufnahme, kein Ton';
  }
  function stop() { playing = false; cancelAnimationFrame(raf); if (audio) audio.pause(); }
  function tick(now) {
    if (!playing || mode !== 'script') return;
    t = Math.min(dur, t + (now - last) / 1000); last = now;
    if (t >= dur) { playing = false; t = dur; ui(); return; }
    ui(); raf = requestAnimationFrame(tick);
  }
  function load() {
    stop(); t = 0;
    const u = src();
    mode = u ? 'audio' : 'script';
    if (audio) { audio.removeAttribute('src'); audio.load(); audio = null; }
    el.vol.parentElement.hidden = mode !== 'audio';
    if (mode === 'audio') {
      dur = 0; el.seek.disabled = true;
      audio = new Audio(); audio.preload = 'none'; audio.src = u;
      audio.addEventListener('loadedmetadata', () => { dur = audio.duration || 0; el.seek.disabled = !dur; ui(); });
      audio.addEventListener('timeupdate', () => { t = audio.currentTime; ui(); });
      audio.addEventListener('play', () => { playing = true; ui(); });
      audio.addEventListener('pause', () => { playing = false; ui(); });
      audio.addEventListener('ended', () => { playing = false; t = 0; ui(); });
      audio.addEventListener('error', () => { playing = false; mode = 'script'; dur = scriptDur(); el.note.textContent = 'Die Aufnahme konnte nicht geladen werden. Es läuft das Beispiel-Skript ohne Ton.'; ui(); });
      audio.volume = Number(el.vol.value) / 100;
    } else { dur = scriptDur(); el.seek.disabled = false; }
    noteText(); ui();
  }
  async function toggle() {
    if (playing) { stop(); ui(); return; }
    if (mode === 'audio') {
      try { await audio.play(); } catch { el.note.textContent = 'Wiedergabe nicht möglich. Bitte erneut versuchen.'; }
      return;
    }
    if (t >= dur) t = 0;
    playing = true; last = performance.now(); ui();
    if (reduce) { /* ohne Animation: Position springt, Text bleibt sichtbar */ }
    raf = requestAnimationFrame(tick);
  }
  function pick(i) {
    idx = i; el.picks.forEach((b, k) => b.setAttribute('aria-pressed', String(k === i)));
    el.scn.textContent = ex().label; phone.dataset.scenario = ex().id; load();
  }

  el.play.addEventListener('click', toggle);
  el.picks.forEach((b, i) => b.addEventListener('click', () => pick(i)));
  el.seek.addEventListener('input', () => {
    const v = Number(el.seek.value) / 1000 * dur;
    t = v; if (mode === 'audio' && audio) audio.currentTime = v; else { last = performance.now(); } ui();
  });
  el.vol.addEventListener('input', () => { if (audio) audio.volume = Number(el.vol.value) / 100; });
  document.addEventListener('visibilitychange', () => { if (document.hidden && playing) { stop(); ui(); } });
  document.querySelectorAll('[data-phone-listen]').forEach((b) => b.addEventListener('click', () => {
    if (innerWidth <= 900) phone.scrollIntoView({ behavior: reduce ? 'auto' : 'smooth', block: 'center' });
    if (!playing) toggle();
  }));
  phone.telvoScenario = () => ex().id;
  pick(0);
})();
