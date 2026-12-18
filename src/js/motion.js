'use strict';
/* Bewegung: Scroll-Fortschritt, Header, Scrollspy, Reveal, Parallax, Spotlight, Nach-oben.
   Ein gemeinsamer rAF-Takt, passive Listener, nur transform/opacity. Ohne JavaScript oder mit
   prefers-reduced-motion bleibt alles sichtbar und statisch (siehe docs/motion.md). */
(() => {
  const $ = (s, r = document) => r.querySelector(s);
  const $$ = (s, r = document) => [...r.querySelectorAll(s)];
  const reduce = matchMedia('(prefers-reduced-motion: reduce)');
  const small = matchMedia('(max-width: 900px)');
  const fine = matchMedia('(hover: hover) and (pointer: fine)');
  const root = document.documentElement;
  const header = $('[data-header]'), bar = $('[data-scrollbar]'), totop = $('[data-totop]'), menuBtn = $('[data-menu-toggle]');
  let vh = innerHeight, docH = 0, lastY = scrollY, lastScale = -1, ticking = false, spyLockUntil = 0, topOn = false, lastTopY = scrollY;

  const schedule = () => { if (!ticking) { ticking = true; requestAnimationFrame(frame); } };
  const measure = () => { vh = innerHeight; docH = Math.max(0, root.scrollHeight - vh); schedule(); };

  /* ---- Scrollspy: aktueller Abschnitt in der Navigation (aria-current) ---- */
  const links = $$('.nav a, .mobile-nav a:not(.btn)');
  const linked = new Set();
  links.forEach((a) => {
    if (a.origin !== location.origin || a.pathname !== location.pathname) return; // externe Links (z. B. Anmelden) nie als aktuell markieren
    if (a.hash.length > 1) linked.add(a.hash.slice(1)); else a.setAttribute('aria-current', 'page');
  });
  const setActive = (id) => links.forEach((a) => {
    if (a.getAttribute('aria-current') === 'page') return;
    if (id && a.origin === location.origin && a.pathname === location.pathname && a.hash === `#${id}`) a.setAttribute('aria-current', 'location'); else a.removeAttribute('aria-current');
  });
  const sections = $$('main > section');
  const spyNow = () => { // einmalige Neuberechnung nach programmatischem Scrollen
    const line = vh * 0.4; let hit = null;
    sections.forEach((s) => { const r = s.getBoundingClientRect(); if (r.top <= line && r.bottom > line) hit = s.id; });
    setActive(hit && linked.has(hit) ? hit : null);
  };
  if (linked.size && 'IntersectionObserver' in window) {
    const spy = new IntersectionObserver((es) => {
      if (performance.now() < spyLockUntil) return;
      es.forEach((e) => { if (e.isIntersecting) setActive(linked.has(e.target.id) ? e.target.id : null); });
    }, { rootMargin: '-40% 0px -55% 0px', threshold: 0 });
    sections.forEach((s) => spy.observe(s));
    // Beim Klick auf einen Link keine Zwischenstationen hervorheben, danach einmal neu bestimmen
    links.forEach((a) => a.addEventListener('click', () => {
      if (a.origin !== location.origin || a.pathname !== location.pathname || a.hash.length < 2) return;
      // Gesperrt, bis das (auch lange, weiche) Scrollen zur Ruhe kommt; danach einmal neu bestimmen
      const id = a.hash.slice(1), t0 = performance.now(); setActive(id);
      spyLockUntil = t0 + 6000; let idle;
      const settle = () => { clearTimeout(idle); idle = setTimeout(() => { removeEventListener('scroll', settle); spyLockUntil = 0; spyNow(); }, 140); };
      addEventListener('scroll', settle, { passive: true }); settle();
    }));
  }

  /* ---- Reveal: erst nach dem ersten Layout, nur unterhalb des ersten Bildschirms ---- */
  const initReveal = () => {
    if (reduce.matches || !('IntersectionObserver' in window)) return;
    const pending = new Set();
    $$('.shead, .feature, .card, .steps li, .plan, .route, .integ__board, .followup__note').forEach((el) => {
      if (el.getBoundingClientRect().top < vh * 0.92) return; // bereits sichtbar: keine Animation
      const sib = el.parentElement ? [...el.parentElement.children].indexOf(el) : 0;
      el.style.setProperty('--rd', `${Math.min(sib % 4, 3) * 70}ms`);
      el.setAttribute('data-reveal', ''); pending.add(el);
    });
    const done = (el) => { el.classList.add('is-in'); pending.delete(el); setTimeout(() => { el.removeAttribute('data-reveal'); el.classList.remove('is-in'); el.style.removeProperty('--rd'); }, 1200); };
    const io = new IntersectionObserver((es) => es.forEach((e) => {
      if (e.isIntersecting || e.boundingClientRect.top < 0) { io.unobserve(e.target); done(e.target); }
    }), { threshold: 0.12, rootMargin: '0px 0px -6% 0px' });
    pending.forEach((el) => io.observe(el));
    // Beim Überspringen (Anker, schnelles Scrollen) meldet der Observer oberhalb liegende Elemente nicht:
    // nach dem Scrollen werden sie ohne sichtbare Animation freigegeben
    let sweepT = 0;
    addEventListener('scroll', () => { if (!pending.size) return; clearTimeout(sweepT); sweepT = setTimeout(() => pending.forEach((el) => { if (el.getBoundingClientRect().bottom < 0) { io.unobserve(el); done(el); } }), 180); }, { passive: true });
    // Sicherheitsnetz: nichts bleibt dauerhaft unsichtbar, auch wenn der Observer nicht meldet
    setTimeout(() => pending.forEach((el) => { const r = el.getBoundingClientRect(); if (r.top < innerHeight && r.bottom > 0) { io.unobserve(el); done(el); } }), 2500);
  };

  /* ---- Parallax: --py wird nur für sichtbare Elemente gesetzt ---- */
  $$('.hero').forEach((el) => el.setAttribute('data-par', 'top'));   // Fortschritt 0..1 über die Hero-Höhe
  $$('.card__media').forEach((el) => el.setAttribute('data-par', '')); // Bild driftet im Rahmen (nur mobil per CSS)
  const par = $$('[data-par]');
  const parVisible = new Set();
  if (par.length && 'IntersectionObserver' in window) {
    const pio = new IntersectionObserver((es) => { es.forEach((e) => (e.isIntersecting ? parVisible.add(e.target) : parVisible.delete(e.target))); schedule(); }, { rootMargin: '10% 0px' });
    par.forEach((el) => pio.observe(el));
  }

  /* ---- Spotlight (nur Maus, nur feine Zeiger): ein delegierter Listener ---- */
  let spot = null, sx = 0, sy = 0, spotRaf = 0;
  addEventListener('pointermove', (e) => {
    if (e.pointerType !== 'mouse' || reduce.matches || !fine.matches) return;
    const t = e.target.closest && e.target.closest('[data-spot]');
    if (!t) return;
    spot = t; sx = e.clientX; sy = e.clientY;
    if (!spotRaf) spotRaf = requestAnimationFrame(() => { spotRaf = 0; const r = spot.getBoundingClientRect(); spot.style.setProperty('--mx', `${sx - r.left}px`); spot.style.setProperty('--my', `${sy - r.top}px`); });
  }, { passive: true });

  /* ---- Nach oben ---- */
  totop?.addEventListener('click', () => {
    scrollTo({ top: 0, behavior: reduce.matches ? 'auto' : 'smooth' });
    const m = $('#main'); if (m) { m.setAttribute('tabindex', '-1'); m.focus({ preventScroll: true }); }
  });

  /* ---- gemeinsamer Takt ---- */
  function frame() {
    ticking = false;
    const y = scrollY;

    if (bar) { const s = docH > 0 ? Math.min(1, Math.max(0, y / docH)) : 0; if (Math.abs(s - lastScale) > 0.0005 || s === 0 || s === 1) { bar.style.transform = `scaleX(${s.toFixed(4)})`; lastScale = s; } }

    if (header) { // Mobil: beim Lesen nach unten ausblenden, beim ersten Scroll nach oben zurück
      const dy = y - lastY;
      const menuOpen = menuBtn && menuBtn.getAttribute('aria-expanded') === 'true';
      if (!small.matches || reduce.matches || menuOpen || y < 140 || dy < -4 || header.matches(':has(:focus-visible)')) header.classList.remove('is-tucked');
      else if (dy > 6 && y > 260) header.classList.add('is-tucked');
    }
    lastY = y;

    if (totop) { // erscheint nur beim Hochscrollen (verdeckt unten keine Schaltflächen), nie im oberen Bereich
      let on = topOn;
      if (y < vh * 1.2) on = false; else if (y - lastTopY < -4) on = true; else if (y - lastTopY > 6) on = false;
      lastTopY = y;
      if (on !== topOn) { topOn = on; totop.classList.toggle('is-on', on); }
    }

    const act = !reduce.matches;
    par.forEach((el) => {
      if (!act || (el.dataset.par !== 'top' && !small.matches)) { el.style.removeProperty('--py'); return; }
      if (!parVisible.has(el) && el.dataset.par !== 'top') return;
      const r = el.getBoundingClientRect();
      const p = el.dataset.par === 'top'
        ? Math.min(1, Math.max(0, -r.top / Math.max(1, r.height)))
        : Math.max(-1, Math.min(1, (r.top + r.height / 2 - vh / 2) / (vh / 2 + r.height / 2)));
      el.style.setProperty('--py', p.toFixed(3));
    });
  }

  addEventListener('scroll', schedule, { passive: true });
  addEventListener('resize', measure);
  addEventListener('load', measure);
  [small, reduce].forEach((m) => m.addEventListener('change', schedule));
  if ('ResizeObserver' in window) new ResizeObserver(measure).observe(document.body); // Inhalte ändern sich (Akkordeon, Wizard)
  header?.addEventListener('focusin', () => header.classList.remove('is-tucked'));
  if (fine.matches) $$('.plan, .route').forEach((el) => el.setAttribute('data-spot', ''));
  initReveal();
  measure(); spyNow();
})();
