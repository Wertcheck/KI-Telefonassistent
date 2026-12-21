'use strict';
const $ = (s, r = document) => r.querySelector(s);
const $$ = (s, r = document) => [...r.querySelectorAll(s)];

/* Toast */
const toastEl = $('[data-toast]');
let toastTimer;
const toast = (msg) => {
  if (!toastEl) return;
  toastEl.textContent = msg; toastEl.hidden = false;
  clearTimeout(toastTimer); toastTimer = setTimeout(() => (toastEl.hidden = true), 5000);
};

/* Sticky Header */
const header = $('[data-header]');
const onScroll = () => header && header.classList.toggle('is-scrolled', window.scrollY > 8);
onScroll(); addEventListener('scroll', onScroll, { passive: true });

/* Mobile-Navigation */
const toggle = $('[data-menu-toggle]'), mnav = $('[data-mobile-nav]');
const setMenu = (open) => {
  if (!toggle) return;
  toggle.setAttribute('aria-expanded', String(open));
  toggle.querySelector('.sr-only').textContent = open ? 'Menü schließen' : 'Menü öffnen';
  mnav.hidden = !open;
  /* Offenes Menü überdeckt die Seite: Inhalt dahinter ist nicht erreichbar (Tab/Screenreader) – kein Fokus auf verdeckten Elementen (WCAG 2.4.11) */
  document.querySelectorAll('main, footer, .tva, .totop').forEach((el) => { el.inert = open; });
};
toggle?.addEventListener('click', () => setMenu(toggle.getAttribute('aria-expanded') !== 'true'));
mnav?.addEventListener('click', (e) => e.target.closest('a') && setMenu(false));
addEventListener('keydown', (e) => { if (e.key === 'Escape' && toggle?.getAttribute('aria-expanded') === 'true') { setMenu(false); toggle.focus(); } });
matchMedia('(min-width:901px)').addEventListener('change', (m) => m.matches && setMenu(false));

/* Accordion (WAI-ARIA: Buttons, aria-expanded, Pfeiltasten/Home/End) */
$$('[data-accordion]').forEach((acc) => {
  const btns = $$('.acc__btn', acc);
  btns.forEach((b, i) => {
    b.addEventListener('click', () => {
      const open = b.getAttribute('aria-expanded') === 'true';
      b.setAttribute('aria-expanded', String(!open));
      document.getElementById(b.getAttribute('aria-controls')).hidden = open;
    });
    b.addEventListener('keydown', (e) => {
      const k = { ArrowDown: i + 1, ArrowUp: i - 1, Home: 0, End: btns.length - 1 }[e.key];
      if (k === undefined) return;
      e.preventDefault(); btns[(k + btns.length) % btns.length].focus();
    });
  });
});

/* Dialoge */
const contact = $('#contact-dialog'), cookies = $('#cookie-dialog');
const backdropClose = (d) => d?.addEventListener('click', (e) => { if (e.target === d) d.close(); });
backdropClose(contact); backdropClose(cookies);
const openers = new Map();
document.addEventListener('click', (e) => {
  const o = e.target.closest('[data-open-contact]');
  if (o) {
    e.preventDefault();
    if (o.hasAttribute('data-unavailable')) return;
    const topic = o.dataset.openContact;
    const sel = $('select[name=topic]', contact);
    const known = $$('option', sel).some((x) => x.value === topic);
    sel.value = known ? topic : (['handwerk','praxen','kanzleien','immobilien','onlineshops','dienstleister'].includes(topic) ? 'beratung' : 'kontakt');
    if (['handwerk','praxen','kanzleien','immobilien','onlineshops','dienstleister'].includes(topic)) {
      const ta = $('textarea', contact); if (!ta.value) ta.value = `Ich interessiere mich für Telvo im Bereich: ${o.getAttribute('aria-label')?.split(':')[0] || topic}.`;
    }
    $('[data-contact-msg]', contact).hidden = true;
    contact.showModal();
  }
  if (e.target.closest('[data-open-cookies]')) cookies.showModal();
});

const form = $('[data-contact-form]');
form?.addEventListener('submit', async (e) => {
  e.preventDefault();
  const msg = $('[data-contact-msg]', contact);
  const show = (t, kind) => { msg.textContent = t; msg.className = 'form__msg is-' + kind; msg.hidden = false; };
  /* Feldfehler direkt am Feld (deutsche Texte, unabhängig von der Browsersprache), Fokus auf das erste fehlerhafte Feld */
  const FERR = { name: 'Bitte geben Sie Ihren Namen an.', email: 'Bitte geben Sie eine gültige E-Mail-Adresse an.', consent: 'Bitte stimmen Sie der Verwendung Ihrer Angaben zu.' };
  let firstBad = null;
  for (const el of form.querySelectorAll('input,select,textarea')) {
    const label = el.closest('label'); if (!label) continue;
    let err = label.nextElementSibling?.classList.contains('form__err') ? label.nextElementSibling : null;
    if (!el.checkValidity()) {
      if (!err) { err = document.createElement('p'); err.className = 'form__err'; err.id = 'err-' + el.name; label.after(err); el.addEventListener('input', () => { el.removeAttribute('aria-invalid'); el.removeAttribute('aria-describedby'); err.remove(); }, { once: true }); }
      err.textContent = FERR[el.name] || 'Bitte prüfen Sie diese Angabe.'; el.setAttribute('aria-invalid', 'true'); el.setAttribute('aria-describedby', err.id); firstBad ||= el;
    } else { err?.remove(); el.removeAttribute('aria-invalid'); el.removeAttribute('aria-describedby'); }
  }
  if (firstBad) { firstBad.focus(); return; }
  const data = Object.fromEntries(new FormData(form));
  delete data.consent;
  const { endpoint, email } = contact.dataset;
  const btn = $('[data-submit]', form); btn.disabled = true;
  try {
    if (endpoint) {
      const r = await fetch(endpoint, { method: 'POST', headers: { 'Content-Type': 'application/json', Accept: 'application/json' }, body: JSON.stringify(data) });
      if (!r.ok) throw new Error('HTTP ' + r.status);
      show('Vielen Dank! Ihre Anfrage ist eingegangen – wir melden uns bei Ihnen.', 'ok'); form.reset();
    } else if (email) {
      const body = Object.entries(data).filter(([, v]) => v).map(([k, v]) => `${k}: ${v}`).join('\n');
      location.href = `mailto:${email}?subject=${encodeURIComponent('Telvo-Anfrage: ' + data.topic)}&body=${encodeURIComponent(body)}`;
      show('Ihr E-Mail-Programm wurde geöffnet. Bitte senden Sie die vorbereitete Nachricht dort ab.', 'ok');
    } else {
      show('Das Kontaktformular ist noch nicht an einen Empfänger angebunden. Bitte versuchen Sie es später erneut.', 'error');
    }
  } catch (err) {
    show('Ihre Anfrage konnte nicht gesendet werden. Bitte versuchen Sie es später erneut.', 'error');
  } finally { btn.disabled = false; }
});

/* Demo: fünf Beispielgespräche (Auswahl, Wiedergabe, Fortschritt). Kein Autoplay, nichts wird vor dem ersten Abspielen geladen. */
const demo = $('[data-demo]');
if (demo) {
  const meta = JSON.parse(demo.dataset.examplesMeta || '[]');
  const status = $('[data-demo-status]', demo), state = $('[data-demo-state]', demo), time = $('[data-demo-time]', demo);
  const dur = $('[data-demo-dur]', demo), seek = $('[data-demo-seek]', demo), wave = $('[data-demo-wave]', demo);
  const btns = $$('[data-demo-play]');
  const tabs = $$('[data-ex-tab]', demo);
  let cur = 0, audio = null, bars = [], lastBar = -1, lastLine = -1;
  const fmt = (s) => `${Math.floor(s / 60)}:${String(Math.floor(s % 60)).padStart(2, '0')}`;
  const total = () => (audio && isFinite(audio.duration) ? audio.duration : meta[cur]?.duration || 0);
  const PLAY_ICON = '<path d="M8 5.5v13l11-6.5z" fill="currentColor"/>', PAUSE_ICON = '<path d="M8 5h3v14H8zM14 5h3v14h-3z" fill="currentColor"/>';   // wie icon('play') / icon('pause')
  const label = (p) => (p ? 'Beispielgespräch pausieren' : 'Beispielgespräch anhören');
  const setPlaying = (p) => {
    demo.classList.toggle('is-playing', p);
    state.textContent = p ? `${meta[cur]?.label || ''} läuft` : 'Bereit';
    btns.forEach((b) => { const l = b.querySelector('.btn__label'); if (l) { l.textContent = label(p); const g = b.querySelector('svg'); if (g) g.innerHTML = p ? PAUSE_ICON : PLAY_ICON; } else b.setAttribute('aria-label', label(p)); });
  };
  /* Wellenform aus den Spitzenwerten des Manifests; Klick springt (zusätzlich zum Schieberegler, der das barrierearme Bedienelement bleibt). */
  const drawWave = () => {
    if (!wave) return;
    const p = meta[cur]?.peaks; wave.hidden = !p; wave.replaceChildren(); bars = []; lastBar = -1;
    if (!p) return;
    for (const v of p) { const i = document.createElement('i'); i.style.setProperty('--h', String(Math.max(0.06, v))); wave.append(i); bars.push(i); }
  };
  wave?.addEventListener('click', (e) => { const a = load(); const d = total(); if (!a || !d) return; const r = wave.getBoundingClientRect(); a.currentTime = Math.min(1, Math.max(0, (e.clientX - r.left) / r.width)) * d; paint(); });
  /* Mitlesen: aktuelle Gesprächszeile hervorheben und im Verlauf sichtbar halten (nur im Verlaufsfeld, die Seite scrollt nicht). */
  const follow = (t) => {
    const times = meta[cur]?.times, ol = document.querySelector(`#ex-p-${cur} .examples__chat`); if (!times || !ol) return;
    let k = times.findIndex(([s, e], i) => t >= s && (t < e || i === times.length - 1 || t < times[i + 1][0])); if (t < times[0][0]) k = -1;
    if (k === lastLine) return; lastLine = k;
    [...ol.children].forEach((li, i) => li.classList.toggle('is-now', i === k));
    const li = ol.children[k]; if (li && audio && !audio.paused) ol.scrollTo({ top: Math.max(0, li.getBoundingClientRect().top - ol.getBoundingClientRect().top + ol.scrollTop - ol.clientHeight / 3), behavior: matchMedia('(prefers-reduced-motion: reduce)').matches ? 'auto' : 'smooth' });
  };
  const paint = () => {
    const t = audio ? audio.currentTime : 0, d = total();
    if (bars.length) { const n = d ? Math.floor((t / d) * bars.length) : 0; if (n !== lastBar) { lastBar = n; bars.forEach((b, i) => b.classList.toggle('on', i < n)); } }
    if (audio) follow(t);
    time.textContent = fmt(t); dur.textContent = fmt(d);
    if (seek) { seek.value = d ? (t / d) * 100 : 0; seek.style.setProperty('--p', `${seek.value}%`); seek.setAttribute('aria-valuetext', `${fmt(t)} von ${fmt(d)}`); }
  };
  const busy = (on) => { demo.classList.toggle('is-loading', on); demo.setAttribute('aria-busy', String(on)); if (on) state.textContent = 'Lädt …'; else if (!demo.classList.contains('is-playing')) state.textContent = 'Bereit'; };
  const stop = () => { const a = audio; audio = null; if (a) { a.pause(); a.removeAttribute('src'); a.load(); } busy(false); setPlaying(false); };
  const load = () => {
    const src = meta[cur]?.audioUrl; if (!src) return null;
    if (audio) return audio;
    const a = (audio = new Audio()); a.preload = 'none'; a.src = src;
    const live = (fn) => (...args) => { if (audio === a) fn(...args); };   // Ereignisse einer bereits verworfenen Instanz ignorieren
    a.addEventListener('timeupdate', live(paint));
    a.addEventListener('loadedmetadata', live(paint));
    a.addEventListener('waiting', live(() => busy(true)));
    a.addEventListener('canplay', live(() => busy(false)));
    a.addEventListener('ended', live(() => { setPlaying(false); a.currentTime = 0; paint(); status.textContent = 'Gespräch beendet.'; }));
    a.addEventListener('pause', live(() => { busy(false); setPlaying(false); }));
    a.addEventListener('playing', live(() => { busy(false); setPlaying(true); window.dispatchEvent(new CustomEvent('telvo:audio-start', { detail: demo })); }));   // Hero-Smartphone pausiert dann
    a.addEventListener('error', live(() => { audio = null; a.pause(); a.removeAttribute('src'); a.load(); busy(false); setPlaying(false); state.textContent = 'Fehler'; status.textContent = 'Die Aufnahme konnte nicht geladen werden. Bitte erneut versuchen.'; }));
    return a;
  };
  window.addEventListener('telvo:audio-start', (e) => { if (e.detail !== demo && audio && !audio.paused) audio.pause(); });   // Hero-Smartphone startet: Demo-Sektion pausiert
  btns.forEach((b) => b.addEventListener('click', async () => {
    const a = load();
    if (!a) { status.textContent = 'Das Beispielgespräch wird noch bereitgestellt. Gern zeigen wir Telvo in einer persönlichen Demo.'; toast('Das Beispielgespräch ist noch nicht verfügbar.'); return; }
    if (a.paused) { busy(a.readyState < 3); try { await a.play(); if (audio === a) status.textContent = ''; } catch (e) { if (audio === a && e?.name !== 'AbortError') { busy(false); status.textContent = 'Wiedergabe nicht möglich. Bitte erneut versuchen.'; } } } else a.pause();
  }));
  /* Gesprächszeile anklicken: zur Zeitmarke springen und abspielen (Maus/Touch; per Tastatur bleibt der Positionsregler) */
  demo.addEventListener('click', (e) => {
    const li = e.target.closest?.('.examples__chat > li'); if (!li) return;
    const t = meta[cur]?.times?.[[...li.parentNode.children].indexOf(li)]; if (!t) return;
    const a = load(); if (!a) return; a.currentTime = t[0]; paint(); if (a.paused) btns[0]?.click();
  });
  seek?.addEventListener('input', () => { const a = load(); if (!a) return; const d = total(); if (d) { a.currentTime = (seek.value / 100) * d; paint(); } });
  /* Auswahl: vorherige Wiedergabe stoppen, zum gewählten Gespräch wechseln; Klick startet es (Nutzeraktion, kein Autoplay) */
  const select = (i, focus, play) => {
    if (i !== cur) { stop(); status.textContent = ''; }
    cur = i; lastLine = -1; drawWave();
    if ('mediaSession' in navigator && window.MediaMetadata) navigator.mediaSession.metadata = new MediaMetadata({ title: `Beispielgespräch ${meta[i]?.label || ''}`, artist: 'Telvo', album: 'Inszeniertes Beispielgespräch mit KI-Stimmen' });
    document.querySelectorAll('.examples__chat .is-now').forEach((n) => n.classList.remove('is-now'));
    tabs.forEach((t, k) => {
      const on = k === i; t.setAttribute('aria-selected', String(on)); t.tabIndex = on ? 0 : -1;
      const pn = document.getElementById(`ex-p-${k}`); if (pn) pn.hidden = !on;
      if (on && focus) t.focus();
    });
    paint();
    if (play && meta[i]?.audioUrl) btns[0]?.click();
  };
  tabs.forEach((t, i) => {
    t.addEventListener('click', () => { if (i === cur && audio && !audio.paused) return; select(i, false, true); });   // aktiver Tab läuft bereits: kein ungewolltes Pausieren
    t.addEventListener('keydown', (e) => {
      if (e.key === 'ArrowRight') { e.preventDefault(); select((i + 1) % tabs.length, true, false); }
      if (e.key === 'ArrowLeft') { e.preventDefault(); select((i - 1 + tabs.length) % tabs.length, true, false); }
      if (e.key === 'Home') { e.preventDefault(); select(0, true, false); }
      if (e.key === 'End') { e.preventDefault(); select(tabs.length - 1, true, false); }
    });
  });
  select(0, false, false);
}

/* Abrechnungs-Umschalter (nur gerendert, wenn Jahrespreise konfiguriert sind) */
$$('[data-billing]').forEach((b) => b.addEventListener('click', () => {
  const annual = b.dataset.billing === 'annual';
  $$('[data-billing]').forEach((x) => { const on = x === b; x.classList.toggle('is-on', on); x.setAttribute('aria-pressed', String(on)); });
  $$('[data-price-monthly]').forEach((p) => (p.textContent = annual && p.dataset.priceAnnual ? p.dataset.priceAnnual : p.dataset.priceMonthly));
}));



/* Vorschau-Banner: Höhe als CSS-Variable (sticky Header sitzt darunter) */
{
  const pb = document.querySelector('[data-preview-banner]');
  if (pb) { const set = () => document.documentElement.style.setProperty('--banner-h', pb.offsetHeight + 'px'); set(); addEventListener('resize', set); document.fonts?.ready.then(set); }
}
