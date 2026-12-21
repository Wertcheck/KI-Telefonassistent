/* Einrichtung: vollautomatischer Weg von der Konfiguration bis zur freigegebenen Aktivierung (Backend: /assistants/:id/onboarding, /documents). */
import { pageHead, pillCls, planName, h, clear, state, get, post, api, upload, ApiError, can, banner, errorBox, button, busy, toast, confirmDialog, loading, dt, icon, nextId, onLeave, errText } from './core.js';

const WORKER = ['submitted', 'validating', 'provisioning', 'testing', 'activating'];
const TERMINAL = ['active', 'sandbox_complete', 'canceled'];
const POLL_MS = 4000;
const LIM = { maxFileBytes: 5 * 1048576, maxFiles: 10, maxTotalBytes: 25 * 1048576, exts: ['pdf', 'txt', 'md', 'docx', 'csv'] };
const STEP_HREF = { email: ['#/account', 'Konto öffnen'], tarif: ['#/plan', 'Tarif wählen'], konfiguration: ['#/assistant', 'Konfiguration öffnen'], rufnummer: ['#/assistant', 'Rufnummer angeben'] };
const STATE_TXT = { done: 'Erledigt', current: 'Jetzt dran', todo: 'Offen', blocked: 'Wartet', optional: 'Optional' };
const DOC_STATUS = { eingegangen: 'Text ausgelesen – wird bei der Einrichtung übernommen', verarbeitet: 'In die Wissensbasis übernommen', ohne_textauszug: 'Kein Text gefunden', extraktion_fehlgeschlagen: 'Konnte nicht gelesen werden', abgelehnt: 'Abgelehnt' };
const LEVEL = { info: 'Hinweis', warn: 'Warnung', error: 'Fehler' };
const mb = (n) => `${(n / 1048576).toLocaleString('de-DE', { maximumFractionDigits: 1 })} MB`;
const size = (n) => (n >= 1048576 ? mb(n) : `${Math.max(1, Math.round(n / 1024))} KB`);

/** Hinweistext eines Schritts; Tarif-IDs des Servers werden als Tarifname angezeigt. */
/** Technische Servertexte im Verlauf kundengerecht darstellen. */
const histMsg = (m) => (/^Wartet auf den Vertrag/.test(m) ? 'Wir warten auf die Bestätigung Ihres Vertrags.' : m);
const stepHint = (s) => String(s.hint).replace(/^Gewählt: (\w+)/, (m, id) => `Gewählt: ${planName(id)}`);

export const STAGE_PILL = (s) => (s === 'active' ? pillCls('ok') : s === 'failed' ? pillCls('bad') : pillCls());

export function einrichtung() {
  const root = h('main', { class: 'page tv-main', id: 'main', tabindex: '-1' }, pageHead('Einrichtung', 'Hier richten Sie Ihren Telefonassistenten vollständig im Portal ein: Angaben prüfen, Einrichtung starten, testen und freigeben. Ein Versand von Dateien an Telvo ist nicht nötig.'));
  const live = h('p', { class: 'sr', role: 'status', 'aria-live': 'polite', id: 'onb-live' });
  const host = h('div', { class: 'stack' }, loading());
  root.append(live, host);
  let assistantId = null, last = '', lastStage = null, timer = null, gone = false, busyUp = false;
  const stop = () => { gone = true; if (timer) clearInterval(timer); timer = null; document.removeEventListener('visibilitychange', onVis); };
  onLeave(stop);

  const fetchStatus = () => get(`/assistants/${assistantId}/onboarding`);
  async function refresh({ force = false } = {}) {
    let d; try { d = await fetchStatus(); } catch (e) { if (!gone && !last) clear(host).append(errorBox(e, init)); return null; }
    if (gone || !root.isConnected) return null;
    const sig = JSON.stringify(d);
    if (force || sig !== last) {
      const fk = document.activeElement?.dataset?.fk;
      last = sig; render(d);
      if (fk) host.querySelector(`[data-fk="${fk}"]`)?.focus({ preventScroll: true });
      const st = d.job?.stage || null;
      if (lastStage !== null && st !== lastStage) live.textContent = d.job ? `Status geändert: ${d.job.label}. ${d.job.description}` : 'Status geändert.';
      lastStage = st;
    }
    schedule(d);
    return d;
  }
  const onVis = () => { if (!document.hidden && timer) refresh(); };
  function schedule(d) {
    const need = d.job && WORKER.includes(d.job.stage);
    if (need && !timer && !gone) { timer = setInterval(() => { if (!document.hidden && !busyUp) refresh(); }, POLL_MS); document.addEventListener('visibilitychange', onVis); }
    if (!need && timer) { clearInterval(timer); timer = null; document.removeEventListener('visibilitychange', onVis); }
  }
  async function init() {
    clear(host).append(loading());
    try {
      const { assistants } = await get('/assistants');
      if (!assistants.length) { clear(host).append(banner('info', h('p', { text: 'Es ist noch kein Assistent angelegt. Legen Sie zuerst Ihren Assistenten an.' })), h('a', { class: 'tv-btn tv-btn--primary', href: '#/assistant', text: 'Zum Assistenten' })); return; }
      assistantId = assistants[0].id; await refresh({ force: true });
    } catch (e) { clear(host).append(errorBox(e, init)); }
  }

  /** Aktion mit Rückmeldung; bei 409 (Zustand hat sich geändert) wird neu geladen. */
  const act = (fn, okText) => async () => {
    try { await fn(); if (okText) toast(okText); }
    catch (e) { toast(e instanceof ApiError && e.status === 409 ? `${errText(e)} Die Ansicht wurde aktualisiert.` : errText(e), 'err'); }
    await refresh({ force: true });
  };

  function render(d) {
    const job = d.job, stage = job?.stage || null, sim = job ? job.simulated : !d.telephony.live;
    const f = host; clear(f);
    /* Status */
    const open = !job || TERMINAL.includes(stage);
    const head = h('section', { class: 'card onb-status', 'aria-labelledby': 'onb-st' }, h('h2', { id: 'onb-st', text: 'Aktueller Stand' }));
    if (!job) head.append(h('p', null, h('span', { class: pillCls(), text: 'Noch nicht gestartet' })), h('p', { text: d.canSubmit ? 'Alle Voraussetzungen sind erfüllt. Sie können die Einrichtung jetzt starten.' : 'Sobald die Schritte unten erledigt sind, können Sie die Einrichtung starten.' }));
    else {
      head.append(h('p', null, h('span', { class: STAGE_PILL(stage), text: job.label }), WORKER.includes(stage) && h('span', { class: 'spin', 'aria-hidden': 'true' })), h('p', { text: job.description }));
      if (WORKER.includes(stage)) head.append(h('p', { class: 'muted', text: 'Das läuft automatisch. Sie müssen nichts tun; diese Seite aktualisiert sich selbst.' }));
      if (job.attempts > 1) head.append(h('p', { class: 'muted', text: `Versuch ${job.attempts}` }));
    }
    if (job?.error && stage !== 'active') head.append(job.error.code === 'wartet_auf_vertrag'
      ? banner('info', h('p', null, h('strong', { text: 'Wir warten auf die Bestätigung Ihres Vertrags. ' }), 'Sobald sie vorliegt, wird Ihr Assistent automatisch aktiviert. Sie müssen dafür nichts weiter tun.'), h('p', null, 'Den Stand Ihres Tarifs sehen Sie unter ', h('a', { href: '#/plan', text: 'Tarif und Abo' }), '.'))
      : stage === 'blocked'
      ? banner('info', h('p', null, h('strong', { text: 'Wir warten auf eine Voraussetzung. ' }), job.error.message), h('p', { text: 'Telvo wurde informiert. Es ist nichts weiter von Ihnen zu tun; die Einrichtung läuft von selbst weiter, sobald die Voraussetzung erfüllt ist.' }))
      : stage === 'failed' ? banner('err', h('p', { text: 'Ein Schritt der Einrichtung konnte auch nach mehreren automatischen Versuchen nicht abgeschlossen werden.' }), h('p', { class: 'muted', text: 'Sie können die Einrichtung erneut starten. Bleibt das Problem bestehen, meldet sich Telvo bei Ihnen.' }))
      : banner('warn', h('p', { text: job.error.message }), h('p', { class: 'muted', text: 'Das ist nichts, was Sie beheben müssten.' })));
    if (sim && stage !== 'canceled') head.append(banner('warn', h('p', null, h('strong', { text: 'Testmodus – der Assistent wird NICHT aktiviert. ' }), 'Der Telefonieanbieter ist noch nicht live angebunden. Alle Schritte laufen vollständig, enden aber im Testbetrieb; es wird keine echte Rufnummer geschaltet und es erfolgt kein echter Anruf.')));
    if (stage === 'active') head.append(banner('ok', h('p', { text: 'Ihr Assistent ist aktiv und nimmt Anrufe an.' })));

    /* Aktionen */
    const acts = h('section', { class: 'card', 'aria-labelledby': 'onb-act' }, h('h2', { id: 'onb-act', text: 'Nächster Schritt' }));
    const row = h('div', { class: 'row' });
    if (open) {
      if (d.canSubmit) {
        const b = button('Einrichtung starten', { disabled: !can.manage }); b.dataset.fk = 'start';
        b.addEventListener('click', busy(b, act(async () => { busyUp = true; try { await post(`/assistants/${assistantId}/onboarding/submit`); } finally { busyUp = false; } }, 'Einrichtung gestartet.')));
        acts.append(h('p', { text: 'Mit dem Start prüft Telvo Ihre Angaben und Dokumente und richtet Ihren Assistenten automatisch ein. Danach testen und geben Sie ihn frei.' }), row); row.append(b);
        if (!can.manage) acts.append(h('p', { class: 'muted', text: 'Die Einrichtung starten können nur Inhaber und Administratoren.' }));
      } else if (stage === 'active') acts.append(h('p', { text: 'Es ist nichts weiter zu tun.' }), h('a', { class: 'tv-btn tv-btn--secondary', href: '#/telephony', text: 'Zur Telefonie' }));
      else if (stage === 'sandbox_complete') acts.append(h('p', { text: 'Der Testbetrieb ist abgeschlossen. Für die Live-Schaltung fehlen noch die Punkte unter „Für die Live-Schaltung“.' }));
      else {
        const missing = d.steps.filter((s) => ['todo', 'current'].includes(s.state) && !['einreichen', 'pruefung', 'freigabe', 'aktiv'].includes(s.id));
        acts.append(h('p', { text: 'Die Einrichtung kann gestartet werden, sobald diese Schritte erledigt sind:' }), missing.length ? h('ul', { class: 'plain' }, missing.map((s) => h('li', null, s.label, STEP_HREF[s.id] && [' – ', h('a', { href: STEP_HREF[s.id][0], text: STEP_HREF[s.id][1] })]))) : h('p', { class: 'muted', text: 'Bitte prüfen Sie die Voraussetzungen unter „Für die Live-Schaltung“ und die Hinweise oben.' }));
      }
    } else if (stage === 'awaiting_approval') {
      acts.append(h('p', { text: 'Ihr Assistent ist eingerichtet und automatisch getestet. Prüfen Sie ein simuliertes Testgespräch und geben Sie den Assistenten danach frei.' }), row);
      const tb = button('Testgespräch simulieren', { variant: 'secondary', disabled: !can.edit }); tb.dataset.fk = 'test';
      tb.addEventListener('click', busy(tb, async () => { try { const r = await post(`/assistants/${assistantId}/onboarding/test`); showScript(r); await refresh({ force: true }); } catch (e) { toast(errText(e), 'err'); } }));
      const ab = button('Prüfen und freigeben …', { disabled: !can.manage }); ab.dataset.fk = 'approve';
      ab.addEventListener('click', () => approveDialog(d, ab));
      row.append(tb, ab);
      if (!can.manage) acts.append(h('p', { class: 'muted', text: 'Die Freigabe erteilen nur Inhaber und Administratoren.' }));
      acts.append(scriptBox);
    } else if (stage === 'failed') {
      acts.append(h('p', { text: 'Die Einrichtung ist fehlgeschlagen. Prüfen Sie ggf. Ihre Angaben und starten Sie den Vorgang erneut.' }), row);
      const rb = button('Einrichtung wiederholen', { disabled: !can.manage }); rb.dataset.fk = 'retry';
      rb.addEventListener('click', busy(rb, act(() => post(`/assistants/${assistantId}/onboarding/retry`), 'Einrichtung wird erneut gestartet.')));
      row.append(rb, h('a', { class: 'tv-btn tv-btn--secondary', href: '#/assistant', text: 'Angaben anpassen' }));
    } else if (stage === 'blocked') acts.append(h('p', { text: 'Wir warten auf eine externe Voraussetzung. Sie müssen nichts tun.' }));
    else acts.append(h('p', { text: 'Die Einrichtung läuft automatisch. Dieser Abschnitt aktualisiert sich selbst.' }));
    if (job && !TERMINAL.includes(stage) && can.manage) {
      const cb = button('Einrichtung abbrechen', { variant: 'ghost', sm: true }); cb.dataset.fk = 'cancel';
      cb.addEventListener('click', async () => { if (!(await confirmDialog('Einrichtung abbrechen?', 'Der laufende Einrichtungsauftrag wird beendet. Ihre Konfiguration und Dokumente bleiben erhalten; Sie können die Einrichtung später erneut starten.', 'Ja, abbrechen', true))) { cb.focus(); return; } await busy(cb, act(() => post(`/assistants/${assistantId}/onboarding/cancel`), 'Einrichtung abgebrochen.'))(); });
      acts.append(h('div', { class: 'row' }, cb));
    }
    const total = d.steps.length, doneN = d.steps.filter((x) => x.state === 'done').length, curI = d.steps.findIndex((x) => ['current', 'blocked'].includes(x.state));
    f.append(h('div', { class: 'onb-progress' }, h('p', { class: 'onb-progress__t' }, curI >= 0 ? [h('strong', { text: `Schritt ${curI + 1} von ${total}` }), ` · ${d.steps[curI].label}`] : h('strong', { text: `${doneN} von ${total} Schritten erledigt` })),
      h('progress', { class: 'meter', max: total, value: doneN, 'aria-label': 'Fortschritt der Einrichtung', text: `${doneN} von ${total}` })), h('div', { class: 'onb-focus' }, head, acts));

    /* Schritte */
    f.append(h('section', { class: 'card', 'aria-labelledby': 'onb-steps' }, h('h2', { id: 'onb-steps', text: 'Alle Schritte' }),
      h('ol', { class: 'gates onb-steps' }, d.steps.map((s) => {
        const ln = STEP_HREF[s.id] && (s.state === 'todo' || s.state === 'current') ? STEP_HREF[s.id] : s.id === 'dokumente' ? ['#/einrichtung', 'Dokumente'] : null;
        return h('li', { class: `is-${s.state}`, ...(s.state === 'current' ? { 'aria-current': 'step' } : {}) },
          h('span', { class: 'gate__i', 'aria-hidden': 'true' }, icon(s.state === 'done' ? 'check' : s.state === 'blocked' ? 'alert' : s.state === 'current' ? 'info' : 'list')),
          h('div', null, h('strong', { text: s.label }), ' ', h('span', { class: pillCls(s.state), text: STATE_TXT[s.state] || s.state }), s.hint && h('p', { class: 'muted', text: stepHint(s) }),
            ln && h('a', { class: 'textlink', href: s.id === 'dokumente' ? '#/einrichtung' : ln[0], text: ln[1], onclick: s.id === 'dokumente' ? (e) => { e.preventDefault(); document.getElementById('onb-docs')?.scrollIntoView({ block: 'start' }); document.getElementById('onb-docs')?.focus({ preventScroll: true }); } : undefined })));
      }))));

    /* Tests */
    if (job?.tests?.length) f.append(h('section', { class: 'card', 'aria-labelledby': 'onb-tests' }, h('h2', { id: 'onb-tests', text: 'Testergebnisse' }),
      h('ul', { class: 'gates' }, job.tests.map((t) => h('li', { class: t.ok ? 'is-ok' : 'is-open' }, h('span', { class: 'gate__i', 'aria-hidden': 'true' }, icon(t.ok ? 'check' : 'alert')),
        h('div', null, h('strong', null, testName(t.kind), h('span', { class: 'sr', text: t.ok ? ' – bestanden' : ' – nicht bestanden' }), ' ', t.simulated && h('span', { class: pillCls(), text: 'simuliert' })), h('p', { class: 'muted', text: t.text || '' })))))));

    /* Telefonie */
    const tel = job?.telephony;
    f.append(h('section', { class: 'card', 'aria-labelledby': 'onb-tel' }, h('h2', { id: 'onb-tel', text: 'Telefonie und Rufnummer' }),
      tel ? h('dl', { class: 'kv' }, h('dt', { text: 'Anbieter' }), h('dd', { text: `${tel.provider}${tel.sandbox ? ' (Testmodus)' : ''}` }),
        h('dt', { text: 'Rufnummer' }), h('dd', { text: tel.didE164 || (tel.sandbox ? 'Keine echte Rufnummer geschaltet (Testmodus)' : 'Noch nicht zugewiesen') }),
        tel.variant && [h('dt', { text: 'Variante' }), h('dd', { text: tel.variant === 'weiterleitung' ? 'Bestehende Nummer weiterleiten' : tel.variant === 'neu' ? 'Neue Nummer' : tel.variant })],
        tel.forwardingTarget && [h('dt', { text: 'Weiterleitung einrichten auf' }), h('dd', null, h('strong', { text: tel.forwardingTarget }))])
        : h('p', { class: 'muted', text: 'Die Telefonie wird im Rahmen der Einrichtung vorbereitet.' }),
      tel?.note && h('p', { text: tel.note }),
      tel?.forwardingTarget && h('p', { class: 'muted' }, 'Richten Sie bei Ihrem Telefonanbieter eine Anrufweiterleitung auf diese Nummer ein. Erst nach der Freigabe und Live-Schaltung gehen Anrufe an den Assistenten. ', h('a', { href: '#/telephony', text: 'Schritt-für-Schritt-Anleitung' })),
      h('p', { class: 'muted', text: d.telephony.note })));

    /* Dokumente */
    f.append(docsCard(d, stage));

    /* Live-Voraussetzungen */
    f.append(h('section', { class: 'card', 'aria-labelledby': 'onb-live-h' }, h('h2', { id: 'onb-live-h', text: 'Für die Live-Schaltung' }),
      h('p', { class: 'muted', text: 'Diese Voraussetzungen müssen für eine echte Aktivierung erfüllt sein. Im Testmodus bleiben sie teils offen; der Assistent wird dann nicht aktiviert.' }),
      h('ul', { class: 'gates' }, d.liveGates.map((g) => h('li', { class: g.ok ? 'is-ok' : 'is-open' }, h('span', { class: 'gate__i', 'aria-hidden': 'true' }, icon(g.ok ? 'check' : 'alert')),
        h('div', null, h('strong', null, g.label, h('span', { class: 'sr', text: g.ok ? ' – erfüllt' : ' – offen' })), !g.ok && g.hint && h('p', { class: 'muted', text: g.hint }), !g.ok && g.id === 'vertrag' && h('a', { class: 'textlink', href: '#/plan', text: 'Tarif ansehen' })))))));

    /* Verlauf */
    f.append(h('section', { class: 'card', 'aria-labelledby': 'onb-hist' }, h('h2', { id: 'onb-hist', text: 'Verlauf' }),
      d.history.length ? h('ul', { class: 'vlist' }, d.history.map((e) => h('li', null, h('div', null, h('strong', { text: `${LEVEL[e.level] || e.level}: ${histMsg(e.message)}` }), h('p', { class: 'muted', text: dt(e.at) })))))
        : h('p', { class: 'muted', text: 'Noch keine Einträge. Der Verlauf erscheint nach dem Start der Einrichtung.' })));
  }

  const testName = (k) => ({ selbsttest: 'Automatischer Selbsttest', testgespraech_simuliert: 'Simuliertes Testgespräch', telefonie: 'Telefonie-Prüfung', testanruf_echt: 'Echter Testanruf' }[k] || k);

  /* Testgespräch */
  const scriptBox = h('div', { class: 'preview', 'aria-live': 'polite' });
  function showScript(r) {
    clear(scriptBox).append(banner('warn', h('p', null, h('strong', { text: 'Simulation – kein echter Anruf. ' }), r.note || 'Textbausteine aus Ihrer Konfiguration; keine KI-Antwort und keine Sprachausgabe.')),
      h('ol', { class: 'chat' }, (r.script || []).map((t) => h('li', { class: `bub bub--${t.wer}` }, h('span', { class: 'bub__w', text: t.wer === 'assistent' ? 'Assistent' : 'Anrufer' }), h('span', { text: t.text })))));
  }

  /* Freigabe-Dialog: Zustimmung + Passwort */
  function approveDialog(d, opener) {
    const sim = d.job.simulated; const cid = nextId('ap'), pid = nextId('ap');
    const dlg = h('dialog', { class: 'tv-dialog tv-dialog--sheet', 'aria-labelledby': 'ap-t' });
    const err = h('p', { class: 'field__err tv-field__error', id: `${pid}-err`, 'aria-live': 'polite' }), cerr = h('p', { class: 'field__err tv-field__error', id: `${cid}-err`, 'aria-live': 'polite' });
    const cb = h('input', { type: 'checkbox', id: cid, 'data-autofocus': true, 'aria-describedby': `${cid}-err` });
    const pw = h('input', { type: 'password', class: 'tv-input', id: pid, autocomplete: 'current-password', 'aria-describedby': `${pid}-err` });
    const close = () => { dlg.close(); dlg.remove(); opener.focus(); };
    const ok = button(sim ? 'Freigeben (Testmodus)' : 'Jetzt freigeben', { sm: true });
    const submit = busy(ok, async () => {
      cerr.textContent = err.textContent = ''; let bad = false;
      if (!cb.checked) { cerr.textContent = 'Bitte bestätigen Sie die Freigabe ausdrücklich.'; bad = true; }
      if (!pw.value) { err.textContent = 'Bitte geben Sie zur Bestätigung Ihr Passwort ein.'; bad = true; }
      if (bad) { (cb.checked ? pw : cb).focus(); return; }
      try { await post(`/assistants/${assistantId}/onboarding/approve`, { confirm: true, password: pw.value }); pw.value = ''; close(); toast(sim ? 'Freigegeben. Testmodus: Der Assistent wird nicht aktiviert.' : 'Freigegeben. Die Aktivierung läuft.'); await refresh({ force: true }); }
      catch (e) { if (e.code === 'passwort_falsch' || e.status === 401 || e.status === 403) { err.textContent = errText(e); pw.focus(); } else if (e.status === 409) { close(); toast(`${errText(e)} Die Ansicht wurde aktualisiert.`, 'err'); await refresh({ force: true }); } else { err.textContent = errText(e); } }
    });
    ok.addEventListener('click', submit);
    dlg.append(h('div', { class: 'tv-dialog__head' }, h('h2', { id: 'ap-t', class: 'tv-dialog__title', text: 'Assistenten freigeben' })), h('div', { class: 'tv-dialog__body stack' },
      sim ? banner('warn', h('p', null, h('strong', { text: 'Testmodus – der Assistent wird NICHT aktiviert. ' }), 'Die Freigabe schließt die Einrichtung im Testbetrieb ab. Es wird keine echte Rufnummer geschaltet.')) : banner('info', h('p', { text: 'Nach Ihrer Freigabe schaltet Telvo den Assistenten live. Er nimmt dann echte Anrufe an Ihrer Rufnummer an.' })),
      h('p', { text: 'Mit der Freigabe bestätigen Sie, dass Sie das Testgespräch und die Testergebnisse geprüft haben und dass der Assistent mit dieser Konfiguration arbeiten soll. Sie können ihn später jederzeit pausieren.' }),
      h('div', { class: 'field tv-field' }, h('label', { class: 'choice tv-check', for: cid }, cb, h('span', { text: 'Ich habe das Testergebnis geprüft und gebe den Assistenten frei.' })), cerr),
      h('div', { class: 'field tv-field' }, h('label', { class: 'tv-field__label', for: pid, text: 'Passwort zur Bestätigung' }), pw, err)),
      h('div', { class: 'tv-dialog__actions' }, button('Abbrechen', { variant: 'secondary', sm: true, onclick: close }), ok));
    dlg.addEventListener('cancel', (e) => { e.preventDefault(); close(); });
    dlg.addEventListener('keydown', (e) => { if (e.key === 'Enter' && e.target === pw) { e.preventDefault(); submit(); } });
    document.body.append(dlg); dlg.showModal(); cb.focus();
  }

  /* Dokumente */
  function docsCard(d, stage) {
    const locked = ['provisioning', 'testing', 'awaiting_approval', 'activating'].includes(stage);
    const canUp = can.edit && !locked;
    const sec = h('section', { class: 'card', id: 'onb-docs', tabindex: '-1', 'aria-labelledby': 'onb-docs-h' }, h('h2', { id: 'onb-docs-h', text: 'Dokumente (optional)' }),
      h('p', { text: 'Laden Sie Unterlagen hoch, die Ihr Assistent kennen soll, z. B. Preislisten, Leistungsbeschreibungen oder häufige Fragen. Der Upload ersetzt den früheren Versand per E-Mail.' }),
      h('p', { class: 'muted', text: `Erlaubt: PDF, TXT, MD, DOCX, CSV · bis ${mb(LIM.maxFileBytes)} je Datei · höchstens ${LIM.maxFiles} Dateien · insgesamt ${mb(LIM.maxTotalBytes)}.` }));
    sec.append(d.documents.length ? h('ul', { class: 'vlist' }, d.documents.map((x) => h('li', null,
      h('div', null, h('strong', { text: x.filename }), ' ', h('span', { class: pillCls(), text: DOC_STATUS[x.status] || x.status }), h('p', { class: 'muted', text: `${x.ext.toUpperCase()} · ${size(x.sizeBytes)}${x.textChars ? ` · ${x.textChars.toLocaleString('de-DE')} Zeichen Text${x.status === 'verarbeitet' ? ' übernommen' : ' erkannt'}` : ''}` }),
        x.note && h('p', { class: ['ohne_textauszug', 'extraktion_fehlgeschlagen'].includes(x.status) ? 'field__err' : 'muted', text: x.note }),
        x.status === 'extraktion_fehlgeschlagen' && h('p', { class: 'muted', text: 'Die Datei bleibt gespeichert. Sie können sie löschen und den Inhalt stattdessen als Textdatei hochladen.' })),
      can.edit && h('button', { class: 'tv-btn tv-btn--secondary tv-btn--sm', type: 'button', text: 'Löschen', 'aria-label': `${x.filename} löschen`, disabled: locked, 'data-fk': `del-${x.id}`, onclick: async (ev) => {
        if (!(await confirmDialog('Dokument löschen?', `„${x.filename}“ wird dauerhaft gelöscht.`, 'Löschen', true))) { ev.target.focus(); return; }
        try { await api('DELETE', `/assistants/${assistantId}/documents/${x.id}`); toast('Dokument gelöscht.'); } catch (e) { toast(errText(e), 'err'); }
        await refresh({ force: true }); } })))) : h('p', { class: 'muted', text: 'Noch keine Dokumente hochgeladen.' }));
    if (locked) sec.append(banner('info', h('p', { text: 'Während der laufenden Einrichtung können Dokumente nicht geändert werden.' })));
    else if (!can.edit) sec.append(h('p', { class: 'muted', text: 'Mit Ihrer Rolle können Sie Dokumente nur ansehen.' }));
    else {
      const fid = nextId('f'); const msg = h('div', { 'aria-live': 'polite', class: 'stack' });
      const inp = h('input', { type: 'file', class: 'tv-input', id: fid, multiple: true, accept: LIM.exts.map((e) => `.${e}`).join(','), 'data-fk': 'file' });
      const go = button('Hochladen', { variant: 'secondary', sm: true });
      go.addEventListener('click', busy(go, async () => {
        clear(msg); const files = [...inp.files]; if (!files.length) { msg.append(h('p', { class: 'field__err tv-field__error', text: 'Bitte wählen Sie zuerst mindestens eine Datei aus.' })); inp.focus(); return; }
        let n = d.documents.length, total = d.documents.reduce((a, x) => a + x.sizeBytes, 0); const out = []; busyUp = true;
        try {
          for (const file of files) {
            const ext = (file.name.split('.').pop() || '').toLowerCase(); let bad = '';
            if (!LIM.exts.includes(ext)) bad = 'Dateityp nicht erlaubt.'; else if (!file.size) bad = 'Die Datei ist leer.'; else if (file.size > LIM.maxFileBytes) bad = `Größer als ${mb(LIM.maxFileBytes)}.`; else if (n >= LIM.maxFiles) bad = `Höchstens ${LIM.maxFiles} Dateien.`; else if (total + file.size > LIM.maxTotalBytes) bad = `Gesamtgröße über ${mb(LIM.maxTotalBytes)}.`;
            if (!bad) { try { await upload(`/assistants/${assistantId}/documents?name=${encodeURIComponent(file.name)}`, file); n++; total += file.size; out.push([true, file.name, 'hochgeladen']); } catch (e) { bad = errText(e); } }
            if (bad) out.push([false, file.name, bad]);
          }
        } finally { busyUp = false; }
        inp.value = '';
        const failed = out.filter((x) => !x[0]).length;
        await refresh({ force: true });
        const m = document.getElementById('onb-docs-msg'); if (m) clear(m).append(h('ul', { class: 'plain' }, out.map(([okk, name, t]) => h('li', { class: okk ? '' : 'field__err', text: `${name}: ${t}` }))), failed ? h('p', { class: 'muted', text: 'Nicht hochgeladene Dateien wurden vom Server oder von der Vorprüfung abgelehnt.' }) : null);
      }));
      sec.append(h('div', { class: 'field tv-field' }, h('label', { class: 'tv-field__label', for: fid, text: 'Dateien auswählen' }), inp), h('div', { class: 'row' }, go), h('div', { id: 'onb-docs-msg', 'aria-live': 'polite' }, msg));
    }
    return sec;
  }

  init();
  return root;
}
