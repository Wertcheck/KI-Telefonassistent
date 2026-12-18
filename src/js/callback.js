/* „Jetzt Anruf erhalten“: Formular, Validierung, Anfrage an den getrennten Rückruf-Dienst.
   Enthält keine Zugangsdaten. Ohne konfigurierten Endpunkt ist die Funktion deaktiviert und sagt das offen. */
(() => {
  const dlg = document.querySelector('[data-callback]');
  if (!dlg) return;
  const Phone = globalThis.TelvoPhone;
  const $ = (s) => dlg.querySelector(s);
  const form = $('[data-cb-form]'), done = $('[data-cb-done]'), msg = $('[data-cb-msg]');
  const phoneIn = form.elements.phone, consent = form.elements.consent, submit = $('[data-cb-submit]');
  const phoneMsg = $('[data-cb-phone-msg]'), consentMsg = $('[data-cb-consent-msg]');
  const endpoint = (dlg.dataset.endpoint || '').replace(/\/$/, '');
  const consentVersion = dlg.dataset.consentVersion;
  const allowed = (dlg.dataset.countries || 'DE').split(',').filter(Boolean);
  const STEPS = [['angefordert', 'Angefordert'], ['validiert', 'Validiert'], ['wartend', 'Wartend'], ['wird_angerufen', 'Wird angerufen'], ['verbunden', 'Verbunden'], ['abgeschlossen', 'Abgeschlossen']];
  let busy = false, attempt = null, poll = 0, current = null;

  /* Mobile Tastatur: sichtbaren Bereich (visualViewport) als Höhe nutzen, Inhalt eng halten, Fokus in Sicht scrollen */
  const vv = window.visualViewport;
  const fit = () => {
    if (!vv) return;
    const kbd = (innerHeight - vv.height > 120 || vv.height < 560) && innerWidth <= 640 && dlg.contains(document.activeElement);
    dlg.classList.toggle('is-kbd', kbd);
    // Dialog am sichtbaren oberen Rand ausrichten, damit er nicht unter der Tastatur liegt
    dlg.style.marginTop = kbd ? Math.round(vv.offsetTop + 6) + 'px' : ''; dlg.style.marginBottom = kbd ? 'auto' : '';
    dlg.style.setProperty('--cb-h', Math.max(220, vv.height - 12) + 'px');
    const f = dlg.querySelector(':focus'); if (kbd && f) setTimeout(() => f.scrollIntoView({ block: 'center', behavior: 'smooth' }), 60);
  };
  vv?.addEventListener('resize', fit);
  dlg.addEventListener('focusin', () => setTimeout(fit, 250));
  dlg.addEventListener('close', () => { dlg.classList.remove('is-kbd'); ['--cb-h'].forEach((k) => dlg.style.removeProperty(k)); dlg.style.marginTop = dlg.style.marginBottom = ''; });
  dlg.addEventListener('focusout', () => setTimeout(fit, 250));

  if (!endpoint) { submit.disabled = true; submit.setAttribute('aria-disabled', 'true'); }

  const show = (node, text) => { node.textContent = text || ''; node.hidden = !text; };
  const setBusy = (b) => { busy = b; submit.disabled = b || !endpoint; submit.classList.toggle('is-loading', b); submit.setAttribute('aria-busy', String(b)); const l = submit.querySelector('.btn__label'); if (l) l.textContent = b ? 'Wird angefordert …' : 'Jetzt Anruf erhalten'; };
  const fieldErr = () => {
    let ok = true;
    const r = Phone.normalize(phoneIn.value, { allowed });
    show(phoneMsg, r.ok ? '' : r.message); phoneIn.toggleAttribute('aria-invalid', !r.ok); if (!r.ok) phoneIn.setAttribute('aria-invalid', 'true'); else phoneIn.removeAttribute('aria-invalid');
    if (!r.ok) ok = false;
    show(consentMsg, consent.checked ? '' : 'Bitte bestätigen Sie den Datenschutzhinweis.'); if (!consent.checked) ok = false;
    return ok ? r : null;
  };

  document.addEventListener('click', (e) => {
    const o = e.target.closest('[data-open-callback]'); if (!o) return;
    e.preventDefault();
    const sc = document.querySelector('[data-phone]')?.dataset.scenario;
    if (sc && [...form.elements.scenario.options].some((x) => x.value === sc)) form.elements.scenario.value = sc;
    if (!dlg.open) dlg.showModal();
    if (current && !current.final) schedule();   // Status nach erneutem Öffnen weiter verfolgen
    if (done.hidden) phoneIn.focus();
  });
  dlg.addEventListener('close', () => { clearTimeout(poll); if (current && current.final) reset(); });
  phoneIn.addEventListener('blur', () => { if (phoneIn.value.trim()) fieldErr(); });
  phoneIn.addEventListener('input', () => { if (phoneMsg.hidden === false) fieldErr(); attempt = null; });
  consent.addEventListener('change', () => { if (consent.checked) show(consentMsg, ''); });

  function reset() { clearTimeout(poll); current = null; attempt = null; form.hidden = false; done.hidden = true; show(msg, ''); setBusy(false); }
  $('[data-cb-again]').addEventListener('click', () => { reset(); phoneIn.focus(); });

  const errText = (status, body) => {
    if (status === 422 || status === 403) return body?.message || 'Bitte prüfen Sie Ihre Eingaben.';
    if (status === 429) return body?.message || 'Zu viele Anfragen. Bitte versuchen Sie es später erneut.';
    if (status === 503) return body?.message || 'Gerade nicht verfügbar. Bitte versuchen Sie es später erneut.';
    if (status === 502) return 'Der Testanruf konnte gerade nicht gestartet werden. Bitte versuchen Sie es später erneut.';
    return 'Es ist ein Fehler aufgetreten. Bitte versuchen Sie es später erneut.';
  };

  form.addEventListener('submit', async (e) => {
    e.preventDefault();
    if (busy || !endpoint) return;                   // Doppelklick/Mehrfach-Submit verhindern
    show(msg, '');
    const r = fieldErr(); if (!r) { (phoneMsg.hidden ? consent : phoneIn).focus(); return; }
    setBusy(true);
    const scenario = form.elements.scenario.value || 'allgemein';
    // Gleicher Schlüssel für Wiederholungen derselben Eingabe (z. B. nach Netzfehler) → Server löst nie zwei Anrufe aus.
    const sig = r.e164 + '|' + scenario;
    if (!attempt || attempt.sig !== sig) attempt = { sig, key: (crypto.randomUUID ? crypto.randomUUID() : String(Date.now()) + Math.random().toString(36).slice(2)).replace(/[^A-Za-z0-9_-]/g, '') };
    const ctl = new AbortController(); const to = setTimeout(() => ctl.abort(), 15000);
    try {
      const res = await fetch(endpoint + '/api/v1/callback-requests', { method: 'POST', signal: ctl.signal,
        headers: { 'content-type': 'application/json', 'idempotency-key': attempt.key },
        body: JSON.stringify({ phone: r.e164, scenario, consent: true, consentVersion, hp: form.elements.hp.value }) });
      const body = await res.json().catch(() => null);
      if (!res.ok) { show(msg, errText(res.status, body)); setBusy(false); return; }
      current = { id: body.id, token: body.statusToken, status: body.status, mock: !!body.mock, final: !!body.final };
      attempt = null; form.hidden = true; done.hidden = false; render(body); done.focus(); schedule();
    } catch {
      show(msg, 'Keine Verbindung zum Dienst. Bitte prüfen Sie Ihre Verbindung und versuchen Sie es erneut.'); setBusy(false);
    } finally { clearTimeout(to); }
  });

  function render(b) {
    current.status = b.status; current.final = !!b.final;
    $('[data-cb-sim]').hidden = !current.mock;
    const failed = b.status === 'fehlgeschlagen';
    const i = STEPS.findIndex(([k]) => k === b.status);
    $('[data-cb-steps]').innerHTML = STEPS.map(([k, l], n) => `<li class="${failed ? (n === 0 ? 'is-done' : '') : n < i ? 'is-done' : n === i ? (b.final ? 'is-done' : 'is-now') : ''}">${l}</li>`).join('') + (failed ? '<li class="is-bad">Fehlgeschlagen</li>' : '');
    $('[data-cb-done-title]').textContent = failed ? 'Der Testanruf ist nicht zustande gekommen.' : b.final ? 'Testanruf beendet.' : current.mock ? 'Anfrage im Simulationsmodus erfasst.' : 'Ihr Testanruf wird vorbereitet.';
    $('[data-cb-status]').textContent = failed ? 'Bitte versuchen Sie es später erneut oder richten Sie Telvo selbst ein.'
      : b.final ? 'Vielen Dank fürs Ausprobieren.' : current.mock ? 'Es wird kein echter Anruf ausgelöst.' : 'Bitte halten Sie Ihr Telefon bereit. Der Anruf kommt von einer Telvo-Nummer.';
    $('[data-cb-cancel]').hidden = b.final || current.mock;
    $('[data-cb-again]').hidden = !b.final;
  }
  function schedule() {
    clearTimeout(poll);
    if (!current || current.final) return;
    const started = Date.now();
    const step = async () => {
      if (Date.now() - started > 4 * 60e3) { $('[data-cb-status]').textContent = 'Der Status wird nicht mehr aktualisiert. Wenn Ihr Telefon nicht geklingelt hat, versuchen Sie es bitte erneut.'; $('[data-cb-again]').hidden = false; return; }
      if (!dlg.open) return;
      try {
        const r = await fetch(`${endpoint}/api/v1/callback-requests/${current.id}`, { headers: { authorization: `Bearer ${current.token}` } });
        if (r.ok) { render(await r.json()); } else if (r.status === 404) return;
      } catch { /* nächster Versuch */ }
      if (!current.final) poll = setTimeout(step, 3000);
    };
    poll = setTimeout(step, 2500);
  }
  $('[data-cb-cancel]').addEventListener('click', async () => {
    if (!current) return;
    try { const r = await fetch(`${endpoint}/api/v1/callback-requests/${current.id}`, { method: 'DELETE', headers: { authorization: `Bearer ${current.token}` } }); if (r.ok) render(await r.json()); } catch { /* ignoriert */ }
  });
})();
