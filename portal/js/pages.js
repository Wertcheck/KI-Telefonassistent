/* Übersicht, Telefonie/Aktivierung, Tarif & Abo, Konto & Sicherheit (Anrufe: calls.js). */
import { pillCls, pageHead, planName, h, clear, state, api, get, post, ApiError, can, role, membership, selectTenant, ROLE_LABEL, banner, errorBox, textField, button, busy, toast, confirmDialog, loading, dt, eur, icon, pwMessage, errText } from './core.js';
import { loadAssistant, STATUS, statusLabel } from './assistant.js';
import { mfa, go } from './auth.js';
import { STAGE_PILL } from './onboarding.js';
import { callsPage, dashboardCallsCard } from './calls.js';

const page = (title, lead, actions) => h('main', { class: 'page tv-main', id: 'main', tabindex: '-1' }, pageHead(title, lead, actions));
/** Lädt asynchron in einen Container; bei Fehler „Erneut versuchen“. */
function load(host, fn) { const run = async () => { clear(host).append(loading()); try { clear(host); await fn(host); } catch (e) { clear(host).append(errorBox(e, run)); } }; run(); return run; }
const NO_BILLING_READ = 'Tarif- und Vertragsdaten sehen nur Inhaber, Administratoren und die Rolle „Abrechnung“.';

const GATE_LINK = { konfiguration: ['#/assistant', 'Konfiguration öffnen'], rufnummer: ['#/assistant', 'Rufnummer angeben'], tarif: ['#/plan', 'Tarif wählen'] };
function gateList(gates) {
  return h('ul', { class: 'gates' }, gates.map((g) => h('li', { class: g.ok ? 'is-ok' : 'is-open' },
    h('span', { class: 'gate__i', 'aria-hidden': 'true' }, icon(g.ok ? 'check' : 'alert')),
    h('div', null, h('strong', null, g.label, h('span', { class: 'sr', text: g.ok ? ' – erledigt' : ' – offen' })), !g.ok && h('p', { class: 'muted', text: g.hint }), !g.ok && GATE_LINK[g.id] && h('a', { href: GATE_LINK[g.id][0], text: GATE_LINK[g.id][1] })))));
}
const PAYSTATE = {
  ausstehend: ['Ausstehend', () => 'Es wurde noch keine Zahlung bestätigt.'],
  aktiv: ['In Ordnung', () => ''],
  problem: ['Problem', (s) => `Die letzte Zahlung war nicht erfolgreich. Bitte prüfen Sie Ihre Zahlungsmethode${s.graceUntil ? `; Ihr Tarif bleibt bis ${dt(s.graceUntil)} nutzbar` : ''}.`],
  gekuendigt: ['Gekündigt', (s) => (s.periodEnd ? `Der Tarif läuft noch bis ${dt(s.periodEnd)}.` : '')],
  abweichend: ['Wird geprüft', () => 'Eine Zahlung konnte noch nicht eindeutig zugeordnet werden. Bitte veranlassen Sie keine zweite Zahlung; wir melden uns.'],
  beendet: ['Beendet', () => ''],
};
const SUB = { ausgewaehlt: 'Vorgemerkt (noch nicht aktiv)', aktiv: 'Aktiv', zahlungsproblem: 'Zahlungsproblem', gekuendigt: 'Gekündigt', beendet: 'Beendet' };
const money = (p) => `${eur(p.monthlyCents)} pro Monat`;
const setup = (p) => `${p.setupFrom ? 'ab ' : ''}${eur(p.setupCents)} einmalig`;

/* ---------- Übersicht ---------- */
const ROWS = (items) => h('ul', { class: 'tv-list' }, items.filter(Boolean).map(([href, title, meta, ic, onclick]) => h('li', null,
  h('a', { class: 'tv-row', href, onclick }, h('span', { class: 'tv-row__lead tv-row__lead--brand', 'aria-hidden': 'true' }, icon(ic)), h('span', { class: 'tv-row__main' }, h('span', { class: 'tv-row__title', text: title }), h('span', { class: 'tv-row__meta', text: meta })), h('span', { class: 'tv-row__end' }, icon('chevron-right'))))));
export function dashboard() {
  const root = page('Übersicht', `Willkommen${state.me?.user?.name ? ', ' + state.me.user.name : ''}.`); const host = h('div', { class: 'grid dash' }); root.append(host);
  load(host, async (el) => {
    const a = await loadAssistant();
    if (!a) { el.append(banner('info', h('p', { text: 'Es ist noch kein Assistent angelegt.' })), h('a', { class: 'tv-btn tv-btn--primary', href: '#/assistant', text: 'Zum Assistenten' })); return; }
    const [ob, sub, callsCard, tel] = await Promise.all([get(`/assistants/${a.id}/onboarding`), can.billingRead ? get('/billing/subscription') : Promise.resolve(null), dashboardCallsCard(), get('/telephony/status').catch(() => null)]);
    const [stL, stT] = STATUS[a.status] || [a.status, ''];
    const job = ob.job, running = job && !['active', 'sandbox_complete', 'canceled'].includes(job.stage);
    const done = ob.steps.filter((x) => x.state === 'done').length;
    const cta = running ? 'Fortschritt ansehen' : ob.canSubmit ? 'Einrichtung starten' : 'Zur Einrichtung';
    const planTxt = !sub ? null : sub.subscription ? `${planName(sub.subscription.planId)} · ${SUB[sub.subscription.status] || sub.subscription.status}${sub.subscription.simulated ? ' (Test)' : ''}` : 'Noch kein Tarif gewählt.';
    const item = (href, label, value) => h('a', { class: 'statusline__item', href }, h('span', { class: 'statusline__l', text: label }), h('strong', { text: value }));
    el.append(
      h('section', { class: 'card card--hero hero', 'aria-labelledby': 'dash-onb' }, h('p', { class: 'tv-eyebrow', text: 'Nächster Schritt' }), h('h2', { id: 'dash-onb', text: 'Einrichtung Ihres Assistenten' }),
        h('p', { class: 'hero__who' }, h('strong', { text: a.name }), ' ', h('span', { class: STAGE_PILL(job?.stage), text: job ? job.label : stL })), h('p', { class: 'hero__text', text: job ? job.description : stT }),
        job?.simulated && job.stage !== 'canceled' && h('p', { class: 'muted', text: 'Testmodus – der Assistent wird nicht aktiviert.' }),
        h('p', { class: 'muted hero__count', text: `${done} von ${ob.steps.length} Schritten erledigt` }), h('progress', { class: 'meter', max: ob.steps.length, value: done, 'aria-label': 'Fortschritt der Einrichtung', text: `${done} von ${ob.steps.length}` }),
        h('div', { class: 'hero__act' }, h('a', { class: 'tv-btn tv-btn--primary', href: '#/einrichtung' }, cta, icon('arrow')))),
      h('nav', { class: 'statusline card-free', 'aria-label': 'Status auf einen Blick' }, item('#/assistant', 'Assistent', stL), item('#/telephony', 'Telefonie', tel ? tel.label : 'Details ansehen'), planTxt && item('#/plan', 'Tarif', planTxt)),
      callsCard,
      h('div', { class: 'stack dash__side' }, openSteps(ob),
        h('section', { class: 'card', 'aria-labelledby': 'dash-set' }, h('h2', { id: 'dash-set', text: 'Schnellzugriff' }),
          ROWS([['#/assistant', 'Assistent einstellen', 'Begrüßung, Verabschiedung, Regeln und Rufnummer Ihres Assistenten ändern', 'sliders'], ['#/telephony', 'Telefonie', 'Rufnummer, Weiterleitung und die Anleitung für Ihren Telefonanbieter', 'phone'], ['#/plan', 'Tarif & Abo', 'Plan, Nutzung und Rechnungen', 'card'], can.manage && ['#/team', 'Team', 'Personen einladen und Rollen verwalten', 'users'],
            ['#/', 'Telvo Assist fragen', 'Hilfe zur Konfiguration, direkt im Gespräch', 'spark', (e) => { e.preventDefault(); document.querySelector('.tva-fab')?.click(); }]]))));
  });
  return root;
}

/** „Offene Konfigurationsschritte“ aus den Einrichtungsdaten (Server); nur tatsächlich offene, nicht optionale Schritte. */
function openSteps(ob) {
  const open = ob.steps.filter((x) => !['done', 'optional'].includes(x.state));
  return h('section', { class: 'card', 'aria-labelledby': 'dash-open' }, h('h2', { id: 'dash-open', text: 'Offene Konfigurationsschritte' }),
    open.length ? h('ul', { class: 'gates checklist' }, open.slice(0, 5).map((x) => h('li', { class: 'is-open' }, h('span', { class: 'gate__i', 'aria-hidden': 'true' }, icon('chevron-right')), h('div', null, h('strong', { text: x.label }), x.hint && h('p', { class: 'muted', text: x.hint }), h('a', { class: 'textlink', href: /^#\//.test(x.href || '') ? x.href : '#/einrichtung', text: 'Zum Schritt' })))))
      : h('p', { class: 'muted', text: 'Aktuell ist nichts weiter zu tun.' }));
}

/* ---------- Telefonie / Aktivierung ---------- */
export function telephony() {
  const root = page('Telefonie und Aktivierung', 'Rufnummer, Voraussetzungen und Aktivierung Ihres Assistenten.'); const host = h('div', { class: 'grid' }); root.append(host);
  const run = load(host, async (el) => {
    const a = await loadAssistant();
    if (!a) { el.append(banner('info', h('p', { text: 'Es ist noch kein Assistent angelegt.' }))); return; }
    const r = await get(`/assistants/${a.id}/readiness`);
    const [ts, sys] = await Promise.all([get('/telephony/status').catch(() => null), get('/system/status').catch(() => null)]);   // Zusatzinfos; Fehler blockieren die Seite nicht
    const nr = (a.active || a.draft)?.model?.rufnummer; const NUM = { weiterleitung: 'Bestehende Nummer weiterleiten', neu: 'Neue Nummer', unklar: 'Noch unklar' };
    const [stL, stT] = STATUS[a.status] || [a.status, ''];
    el.append(
      h('section', { class: 'card' }, h('h2', { text: 'Status' }), h('p', null, h('span', { class: pillCls(a.status === 'aktiv' ? 'ok' : ''), text: stL })), h('p', { text: stT })),
      h('section', { class: 'card' }, h('h2', { text: 'Rufnummer' }),
        nr ? h('dl', { class: 'kv' }, h('dt', { text: 'Variante' }), h('dd', { text: NUM[nr.variante] || nr.variante }), nr.variante === 'weiterleitung' && [h('dt', { text: 'Ihre bestehende Nummer' }), h('dd', { text: nr.bestehendeNummer || '–' })]) : h('p', { class: 'muted', text: 'Noch keine Angaben.' }),
        h('p', { class: 'muted', text: 'Rufnummer und Weiterleitung richtet die automatische Einrichtung für Sie ein. Den aktuellen Stand und Hinweise zur Weiterleitung sehen Sie unter „Einrichtung“.' }), h('a', { class: 'textlink', href: '#/einrichtung', text: 'Zur Einrichtung' }), ' · ', h('a', { class: 'textlink', href: '#/assistant', text: 'Rufnummer-Angaben ändern' })),
      telephonyCard(ts, sys),
      h('section', { class: 'card' }, h('h2', { text: 'Voraussetzungen' }), gateList(r.gates), h('ul', { class: 'info' }, r.info.map((t) => h('li', { text: t })))),
      h('section', { class: 'card' }, h('h2', { id: 'act-h', tabindex: '-1', text: 'Aktivierung und Betrieb' }), activation(a, r, run)));
  });
  return root;
}
/** Telefonie-Status mit Weiterleitungsanleitung; kennzeichnet Testmodus (Sandbox) und den E-Mail-Platzhaltermodus ausdrücklich. */
function telephonyCard(ts, sys) {
  if (!ts) return null;
  const ROUTING_PILL = { ok: 'ok', degraded: 'blocked', unreachable: 'bad' };
  const ins = ts.instructions;
  return h('section', { class: 'card', 'aria-labelledby': 'tel-status-h' }, h('h2', { id: 'tel-status-h', text: 'Telefonie-Status' }),
    ts.simulated && banner('warn', h('p', null, h('strong', { text: 'Testmodus (Sandbox): ' }), 'Es ist keine echte Rufnummer geschaltet. Nichts davon ist live und der Assistent nimmt keine Anrufe an.')),
    h('p', null, h('span', { class: pillCls(ts.state === 'aktiv' ? 'ok' : ''), text: ts.label }), ' ', ts.hint),
    h('dl', { class: 'kv' },
      h('dt', { text: 'Rufnummer' }), h('dd', { text: ts.number || (ts.simulatedNumber ? `${ts.simulatedNumber} (simuliert, keine echte Nummer)` : 'Noch nicht zugeteilt') }),
      ts.route && [h('dt', { text: 'Annahme von Anrufen' }), h('dd', { text: ts.route.status === 'aktiv' ? 'Aktiv' : 'Angehalten' })],
      h('dt', { text: 'Erreichbarkeit der Telefonie' }), h('dd', null, h('span', { class: pillCls(ROUTING_PILL[ts.routing.state] || ''), text: ts.routing.label }), ts.routing.detail ? ` ${ts.routing.detail}` : '')),
    ins && h('details', { class: 'stack' }, h('summary', { text: ins.title }), h('ol', null, ins.steps.map((t) => h('li', { text: t }))), h('ul', { class: 'info' }, ins.notes.map((t) => h('li', { text: t })))),
    sys?.mail && !sys.mail.live && banner('info', h('p', null, h('strong', { text: 'E-Mail-Benachrichtigungen (Platzhalter): ' }), 'Der E-Mail-Versand ist noch nicht eingerichtet; Statusmeldungen werden vorerst nicht per E-Mail verschickt. Den aktuellen Stand sehen Sie hier im Portal.')));
}
function activation(a, r, rerun) {
  const box = h('div', { class: 'stack' });
  /** Aktion mit Rückmeldung: bei Erfolg und bei 409 (Zustand hat sich geändert) neu laden und den Fokus auf die Überschrift setzen. */
  const act = (path, okText) => async () => {
    try { await post(`/assistants/${a.id}/${path}`); toast(okText); await rerun(); }
    catch (e) { toast(e instanceof ApiError && e.status === 409 ? `${errText(e)} Die Ansicht wurde aktualisiert.` : errText(e), 'err'); if (e instanceof ApiError && e.status === 409) await rerun(); }
    document.getElementById('act-h')?.focus();
  };
  if (a.status !== 'aktiv' && a.status !== 'pausiert') box.append(h('p', { text: a.status === 'aktivierung_angefragt' ? 'Ihr Assistent wird gerade eingerichtet. Fortschritt, Test und Freigabe finden Sie unter „Einrichtung“.' : 'Die Aktivierung läuft vollständig über die Einrichtung: starten, testen, freigeben.' }), h('a', { class: 'tv-btn tv-btn--primary', href: '#/einrichtung', text: 'Zur Einrichtung' }));
  else if (a.status === 'aktiv' || a.status === 'pausiert') {
    const pause = a.status === 'aktiv';
    const b = can.manage ? button(pause ? 'Assistent pausieren' : 'Assistent fortsetzen', { variant: pause ? 'secondary' : 'primary' }) : null;
    if (b) b.addEventListener('click', async () => {
      if (pause && !(await confirmDialog('Assistent pausieren?', 'Während der Pause nimmt der Assistent keine Anrufe an. Sie können ihn jederzeit wieder fortsetzen.', 'Pausieren'))) { b.focus(); return; }
      await busy(b, act(pause ? 'pause' : 'resume', pause ? 'Assistent pausiert.' : 'Assistent fortgesetzt.'))();
    });
    box.append(banner(pause ? 'ok' : 'warn', h('p', { text: pause ? 'Der Assistent ist aktiv. Sie können ihn vorübergehend pausieren.' : 'Der Assistent ist pausiert und nimmt derzeit keine Anrufe an.' })), b || h('p', { class: 'muted', text: 'Pausieren und Fortsetzen können nur Inhaber und Administratoren.' }));
  }
  return box;
}

/* ---------- Tarif & Abo ---------- */
export function plan() {
  const root = page('Tarif und Abo'); const host = h('div', null); root.append(host);
  let interval = 'monthly';
  const run = load(host, async (el) => {
    const [pl, sub, usage, inv] = await Promise.all([get('/plans'), can.billingRead ? get('/billing/subscription') : Promise.resolve(null), can.billingRead ? get('/billing/usage').catch(() => null) : Promise.resolve(null), can.billingRead ? get('/billing/invoices').catch(() => null) : Promise.resolve(null)]);
    const s = sub?.subscription, pay = pl.payment || sub?.payment || {};
    if (s && s.billingInterval && !host.dataset.ivSet) { interval = s.billingInterval; host.dataset.ivSet = '1'; }
    const ivLocked = Boolean(s && ['aktiv', 'gekuendigt'].includes(s.status));   // bezahlter Tarif: Intervall erst zur Verlängerung änderbar
    if (ivLocked) interval = s.billingInterval;
    el.append(pay.driver === 'none' ? banner('warn', h('p', null, h('strong', { text: 'Zahlungsabwicklung ist noch nicht aktiviert. ' }), 'Ihre Wahl wird nur vorgemerkt, es wird nichts abgerechnet und noch kein Vertrag geschlossen. Telvo meldet sich zur Bestätigung.'))
      : pay.driver === 'sandbox' ? banner('warn', h('p', null, h('strong', { text: 'SANDBOX – Testmodus, keine echte Zahlung. ' }), 'Zahlungen werden nur simuliert. Es entsteht kein Vertrag, und der Assistent kann damit nicht live geschaltet werden.'))
      : pay.driver === 'mock' ? banner('warn', h('p', null, h('strong', { text: 'Testmodus – keine echte Zahlung. ' }), 'Eine Auswahl wird nur simuliert.')) : banner('info', h('p', { text: pay.note || '' })));
    if (/checkout=ok/.test(location.hash)) el.append(banner('info', h('p', { text: 'Danke! Wir warten auf die Bestätigung des Zahlungsanbieters. Der Status aktualisiert sich automatisch, sobald die Zahlung eingegangen ist.' })));
    else if (/checkout=abgebrochen/.test(location.hash)) el.append(banner('info', h('p', { text: 'Der Bezahlvorgang wurde abgebrochen. Es wurde nichts abgebucht. Sie können jederzeit erneut einen Tarif wählen.' })));
    if (pl.plans.some((p) => p.selectable && p.priceConfirmed === false)) el.append(banner('warn', h('p', null, h('strong', { text: 'Preise vorläufig, noch nicht bestätigt. ' }), 'Die angezeigten Preise können sich bis zur Vertragsbestätigung ändern.')));
    if (s) {
      const cur = pl.plans.find((p) => p.id === s.planId);
      el.append(h('section', { class: 'card' }, h('h2', { text: 'Ihr aktueller Stand' }),
        h('dl', { class: 'kv' }, h('dt', { text: 'Tarif' }), h('dd', { text: cur?.name || planName(s.planId) }), h('dt', { text: 'Abrechnung' }), h('dd', { text: s.billingInterval === 'yearly' ? 'Jährlich' : 'Monatlich' }), h('dt', { text: 'Status' }), h('dd', { text: `${SUB[s.status] || s.status}${s.simulated ? ' (Testmodus)' : ''}` }), h('dt', { text: 'Zahlung' }), h('dd', null, h('span', { class: pillCls(s.paymentState === 'aktiv' ? 'ok' : s.paymentState === 'problem' || s.paymentState === 'abweichend' ? 'blocked' : ''), text: PAYSTATE[s.paymentState]?.[0] || '–' }), ' ', PAYSTATE[s.paymentState]?.[1](s) || ''),
          s.priceCents != null && [h('dt', { text: 'Preis' }), h('dd', { text: `${eur(s.priceCents)} ${s.billingInterval === 'yearly' ? 'pro Jahr' : 'pro Monat'}${s.priceConfirmed === false ? ' (vorläufig)' : ''}` })],
          s.periodEnd && [h('dt', { text: 'Laufzeit bis' }), h('dd', { text: dt(s.periodEnd) })], (s.pendingPlan || s.pendingPlanId) && [h('dt', { text: 'Vorgemerkter Wechsel' }), h('dd', { text: `${s.pendingPlan?.name || planName(s.pendingPlan?.id || s.pendingPlanId)}, gilt ab ${dt(s.pendingPlan?.effectiveFrom || s.effectiveFrom || s.periodEnd)}. Bis dahin bleibt Ihr bisheriger Tarif bestehen; bis dahin wird nichts abgerechnet.` })]),
        can.billing && s.status === 'gekuendigt' && button('Kündigung zurücknehmen', { variant: 'primary', onclick: async () => { try { await post('/billing/subscription', { planId: s.planId, interval: s.billingInterval }); toast('Tarif fortgesetzt.'); run(); } catch (e) { toast(errText(e), 'err'); } } }),
        can.billing && ['ausgewaehlt', 'aktiv', 'zahlungsproblem'].includes(s.status) && button(s.status === 'ausgewaehlt' ? 'Vormerkung zurückziehen' : 'Abo kündigen', { variant: 'danger', onclick: async () => {
          if (!(await confirmDialog(s.status === 'ausgewaehlt' ? 'Vormerkung zurückziehen?' : 'Abo kündigen?', s.status === 'ausgewaehlt' ? 'Ihre vorgemerkte Tarifwahl wird beendet.' : 'Der Tarif läuft bis zum Ende des aktuellen Abrechnungszeitraums. Sie können vorher wieder einen Tarif wählen.', 'Ja, kündigen', true))) return;
          try { await post('/billing/subscription/cancel'); toast('Kündigung vorgemerkt.'); run(); } catch (e) { toast(errText(e), 'err'); } } })));
    }
    if (pay.driver === 'sandbox' && s && can.billing) {
      const box = h('section', { class: 'card', 'aria-labelledby': 'sbx-h' }, h('h2', { id: 'sbx-h', text: 'Testmodus: Zahlung simulieren' }), h('p', { class: 'muted', text: 'SANDBOX – hier lösen Sie Zahlungsereignisse nur zur Probe aus. Es wird nichts bezahlt.' }));
      const list = h('div', { class: 'row' }); box.append(list); el.append(box);
      get('/dev/payments/scenarios').then((r) => Object.entries(r.scenarios).forEach(([k, label]) => { const b = button(label, { variant: 'secondary' }); b.addEventListener('click', busy(b, async () => { try { const o = await post('/dev/payments/scenario', { scenario: k }); const x = o.results?.[0] || {}; toast(x.mismatch ? 'Zahlung weicht ab – Tarif wurde nicht freigeschaltet (Test).' : x.duplicate ? 'Bereits verarbeitet (Test).' : x.applied ? 'Ereignis angewendet (Test).' : 'Ereignis ohne Wirkung (Test).'); run(); } catch (e) { toast(errText(e), 'err'); } })); list.append(b); })).catch(() => {});
    }
    if (usage) {
      const inc = usage.includedMinutes, used = usage.usedMinutes;
      el.append(h('section', { class: 'card', 'aria-labelledby': 'use-h' }, h('h2', { id: 'use-h', text: 'Nutzung im aktuellen Zeitraum' }),
        inc == null ? h('p', { text: `${used} Minuten genutzt. Es ist noch kein Tarif mit Kontingent gewählt.` })
          : [h('p', null, h('strong', { text: `${used} von ${inc} Minuten genutzt` }), usage.overQuota ? ' – Kontingent überschritten' : ` – noch ${usage.remainingMinutes} Minuten frei`),
            h('progress', { class: `meter${usage.overQuota ? ' meter--over' : ''}`, max: inc, value: Math.min(used, inc), 'aria-label': 'Verbrauchte Minuten', text: `${used} von ${inc} Minuten` })],
        usage.overQuota && banner('warn', h('p', { text: 'Das enthaltene Kontingent ist aufgebraucht. Über eine mögliche Abrechnung von Mehrminuten informiert Telvo vorab.' })),
        h('p', { class: 'muted', text: 'Genutzt werden nur Minuten echter Anrufe. Im Testmodus fallen keine Minuten an.' })));
    }
    if (!sub) el.append(banner('info', h('p', { text: `${NO_BILLING_READ} Hier sehen Sie nur die verfügbaren Tarife.` })));
    else if (!can.billing) el.append(banner('info', h('p', { text: 'Tarife können nur Inhaber und die Rolle „Abrechnung“ ändern.' })));
    /* Abrechnungsintervall */
    const sw = h('fieldset', { class: 'field group seg' }, h('legend', { text: 'Abrechnungsintervall' }), h('div', { class: 'choices choices--row' }, [['monthly', 'Monatlich'], ['yearly', 'Jährlich']].map(([v, l]) => {
      const id = `iv-${v}`; const i = h('input', { type: 'radio', id, name: 'interval', value: v, checked: interval === v, disabled: ivLocked && v !== interval });
      i.addEventListener('change', () => { interval = v; paint(); }); return h('label', { class: 'choice tv-radio', for: id }, i, h('span', { text: l + (v === 'yearly' ? ' (günstiger)' : '') })); })));
    el.append(sw);
    if (ivLocked) el.append(h('p', { class: 'muted', text: `Ihr Tarif wird ${s.billingInterval === 'yearly' ? 'jährlich' : 'monatlich'} abgerechnet. Das Intervall können Sie erst zur Verlängerung${s.periodEnd ? ` am ${dt(s.periodEnd)}` : ''} ändern; bei Fragen hilft Ihnen unser Support.` }));
    const grid = h('div', { class: 'plans' }); el.append(grid);
    function paint() {
      clear(grid);
      grid.append(...pl.plans.map((p) => {
        const isCur = s && s.planId === p.id && s.status !== 'beendet' && (s.billingInterval || 'monthly') === interval;
        const curPlan = s && s.planId === p.id && s.status !== 'beendet';
        const pend = s?.pendingPlan || (s?.pendingPlanId ? { id: s.pendingPlanId } : null); const isPend = pend && pend.id === p.id; const canUndo = isCur && pend && s.status !== 'gekuendigt';
        const label = isPend ? `Vorgemerkt${(pend.effectiveFrom || s.periodEnd) ? ' ab ' + dt(pend.effectiveFrom || s.periodEnd) : ''}` : canUndo ? 'Wechsel zurücknehmen' : isCur ? (s.status === 'gekuendigt' ? 'Fortsetzen' : 'Aktueller Tarif') : curPlan ? 'Intervall wechseln' : 'Diesen Tarif wählen';
        const b = p.selectable ? button(label, { variant: (isCur && s.status !== 'gekuendigt' && !canUndo) || isPend ? 'secondary' : 'primary', block: true, disabled: !can.billing || isPend || (isCur && s.status !== 'gekuendigt' && !canUndo) }) : h('a', { class: 'tv-btn tv-btn--secondary tv-btn--block', href: '../kontakt.html', text: 'Auf Anfrage – Kontakt aufnehmen' });
        if (p.selectable) b.addEventListener('click', busy(b, async () => { try { const r = await post('/billing/subscription', { planId: p.id, interval }); if (r.checkoutUrl && /^https:\/\//.test(r.checkoutUrl)) { location.href = r.checkoutUrl; return; } const m = { neu: pay.driver === 'none' ? 'Tarifwahl vorgemerkt. Es wurde nichts abgerechnet.' : pay.driver === 'sandbox' ? 'Testmodus: Bezahlvorgang vorbereitet. Simulieren Sie unten die Zahlung.' : 'Tarif gewählt.', intervall_geaendert: 'Abrechnungsintervall geändert.', gewechselt: 'Tarif gewechselt.', upgrade_vorgemerkt: 'Tarifwechsel vorgemerkt. Er gilt erst ab dem Ende des laufenden Zeitraums; bis dahin bleibt Ihr bisheriger Tarif aktiv. Es wurde nichts abgerechnet.', downgrade_vorgemerkt: 'Tarifwechsel vorgemerkt. Er gilt erst ab dem Ende des laufenden Zeitraums; bis dahin bleibt Ihr bisheriger Tarif aktiv.', wechsel_zurueckgenommen: 'Der vorgemerkte Wechsel wurde zurückgenommen. Ihr Tarif bleibt unverändert.', fortgesetzt: 'Tarif fortgesetzt.', unveraendert: 'Dieser Tarif ist bereits gewählt.' }; toast(m[r.change] || 'Gespeichert.'); host.dataset.ivSet = ''; run(); } catch (e) { toast(errText(e), 'err'); } }));
        const y = p.yearly;
        return h('article', { class: `card plan${curPlan ? ' plan--cur' : ''}${p.id === 'business' && p.selectable ? ' plan--rec' : ''}`, 'aria-labelledby': `pl-${p.id}` }, h('div', { class: 'plan__top' }, h('h2', { id: `pl-${p.id}`, text: p.name }), curPlan ? h('span', { class: pillCls('ok'), text: 'Ihr Tarif' }) : p.id === 'business' && p.selectable ? h('span', { class: 'tv-badge tv-badge--brand', text: 'Empfohlen' }) : null),
          !p.selectable ? h('p', { class: 'price' }, h('strong', { text: 'Auf Anfrage' }))
            : interval === 'yearly' && y ? [h('p', { class: 'price' }, h('strong', { text: eur(y.perMonthCents) }), ' pro Monat bei jährlicher Zahlung'), h('p', null, h('span', { class: pillCls('ok'), text: `${y.discountPct} % Rabatt` }), ` Jahrespreis: ${eur(y.totalCents)} (statt ${eur(p.monthlyCents * 12)})`)]
              : h('p', { class: 'price' }, h('strong', { text: eur(p.monthlyCents) }), ' pro Monat'),
          p.selectable && p.priceConfirmed === false && h('p', { class: 'muted', text: 'Preis vorläufig, noch nicht bestätigt' }),
          p.selectable && h('p', { class: 'muted', text: `Einrichtung: ${setup(p)}` }), p.includedMinutes && h('p', { class: 'muted', text: `${p.includedMinutes} Minuten inklusive` }),
          h('ul', { class: 'ticks' }, p.features.map((f) => h('li', { text: f }))), b);
      }));
    }
    paint();
    if (inv) el.append(h('section', { class: 'card', 'aria-labelledby': 'inv-h' }, h('h2', { id: 'inv-h', text: 'Rechnungen' }),
      inv.invoices.length ? h('ul', { class: 'vlist' }, inv.invoices.map((i) => h('li', null, h('div', null, h('strong', { text: `Rechnung ${i.number}` }), ' ', h('span', { class: pillCls(), text: { offen: 'Offen', bezahlt: 'Bezahlt', storniert: 'Storniert' }[i.status] || i.status }), i.simulated && [' ', h('span', { class: pillCls('blocked'), text: 'Testbeleg' })], h('p', { class: 'muted', text: `${dt(i.issuedAt)} · ${(i.amountCents / 100).toLocaleString('de-DE', { style: 'currency', currency: i.currency || 'EUR' })}` })), i.url && h('a', { class: 'tv-btn tv-btn--secondary tv-btn--sm', href: i.url, target: '_blank', rel: 'noopener', text: 'Ansehen', 'aria-label': `Rechnung ${i.number} ansehen` }))))
        : h('p', { class: 'muted', text: 'Keine Rechnungen.' })));
  });
  return root;
}

/* ---------- Konto & Sicherheit ---------- */
const AUDIT_MORE = { 'anmeldung.fehlgeschlagen': 'Fehlgeschlagene Anmeldung', 'anmeldung.gesperrt': 'Anmeldung vorübergehend gesperrt', 'mfa.deaktiviert': 'Zwei-Faktor-Anmeldung deaktiviert', 'passwort.geaendert': 'Passwort geändert', 'passwort.zurueckgesetzt': 'Passwort zurückgesetzt', 'sitzung.beendet': 'Sitzung beendet', 'abo.vertrag_bestaetigt': 'Vertrag bestätigt', 'abo.zahlung_verifiziert': 'Zahlung bestätigt', 'abo.zahlung_abweichend': 'Zahlung weicht ab (wird geprüft)', 'assistent.aktiviert': 'Assistent aktiviert', 'dokument.hochgeladen': 'Dokument hochgeladen', 'dokument.geloescht': 'Dokument gelöscht', 'einrichtung.eingereicht': 'Einrichtung gestartet', 'einrichtung.wiederholt': 'Einrichtung erneut gestartet', 'einrichtung.abgebrochen': 'Einrichtung abgebrochen', 'einrichtung.freigegeben': 'Assistent freigegeben', 'konto.loeschung_beantragt': 'Löschung des Kontos beantragt', 'konto.loeschung_widerrufen': 'Löschung des Kontos widerrufen', 'telefonie.freigegeben': 'Rufnummer freigegeben', 'audit.exportiert': 'Aktivitätsprotokoll exportiert' };
const auditLabel = (a) => AUDIT[a] || AUDIT_MORE[a] || (/^abo\.ereignis\./.test(a) ? 'Zahlungsereignis' : /^telefonie\./.test(a) ? 'Telefonie-Ereignis' : 'Weitere Aktivität');
const AUDIT = { anmeldung: 'Anmeldung', 'konto.registriert': 'Konto angelegt', 'mfa.aktiviert': 'Zwei-Faktor-Anmeldung aktiviert', 'konfiguration.veroeffentlicht': 'Konfiguration veröffentlicht', 'konfiguration.rollback': 'Version wiederhergestellt', 'assistent.pausiert': 'Assistent pausiert', 'assistent.fortgesetzt': 'Assistent fortgesetzt', 'aktivierung.angefragt': 'Aktivierung angefragt', 'abo.neu': 'Tarif gewählt', 'abo.gewechselt': 'Tarif gewechselt', 'abo.gekuendigt': 'Abo gekündigt', 'abo.downgrade_vorgemerkt': 'Tarifwechsel vorgemerkt', 'abo.fortgesetzt': 'Abo fortgesetzt', 'team.eingeladen': 'Person eingeladen', 'team.einladung_widerrufen': 'Einladung widerrufen', 'team.beigetreten': 'Team beigetreten', 'team.rolle_geaendert': 'Rolle geändert', 'team.entfernt': 'Mitglied entfernt' };
export async function logout() { selectTenant(''); try { await post('/auth/logout', {}, { quiet: true }); } catch { /* Sitzung ggf. schon beendet */ } state.me = null; state.dirty = false; go('#/login'); }
export function account(refreshMe, rerender) {
  const root = page('Konto und Sicherheit'); const m = state.me, u = m.user;
  /* Profil */
  const name = textField({ label: 'Name', value: u.name || '', max: 200, autocomplete: 'name' });
  const nb = button('Name speichern', { variant: 'secondary', sm: true });
  nb.addEventListener('click', busy(nb, async () => { if (!name.input.value.trim()) { name.setError('Bitte geben Sie einen Namen an.'); return; } name.setError(''); try { await api('PATCH', '/me', { body: { name: name.input.value.trim() } }); await refreshMe(); toast('Name gespeichert.'); } catch (e) { name.setError(errText(e)); } }));
  root.append(h('section', { class: 'card' }, h('h2', { text: 'Profil' }), h('dl', { class: 'kv' }, h('dt', { text: 'E-Mail-Adresse' }), h('dd', { text: u.email }), h('dt', { text: 'Rolle' }), h('dd', { text: ROLE_LABEL[role()] || role() }), h('dt', { text: 'Firma' }), h('dd', { text: membership()?.name || '–' }), h('dt', { text: 'E-Mail bestätigt' }), h('dd', { text: u.emailVerified ? 'Ja' : 'Nein' })), name.el, nb));
  if (can.manage) root.append(h('section', { class: 'card' }, h('h2', { text: 'Team' }), h('p', { text: 'Teammitglieder einladen, Rollen ändern und Zugänge entfernen.' }), h('a', { class: 'tv-btn tv-btn--secondary', href: '#/team', text: 'Team verwalten' })));
  /* Passwort */
  const cur = textField({ label: 'Aktuelles Passwort', type: 'password', autocomplete: 'current-password' });
  const nw = textField({ label: 'Neues Passwort', type: 'password', autocomplete: 'new-password', hint: 'Mindestens 10 Zeichen. Danach werden Ihre anderen Sitzungen beendet.' });
  const pb = button('Passwort ändern', { variant: 'secondary', sm: true }); const pm = h('div', { 'aria-live': 'polite' });
  pb.addEventListener('click', busy(pb, async () => {
    clear(pm); let bad = false;
    if (!cur.input.value) { cur.setError('Bitte geben Sie Ihr aktuelles Passwort ein.'); bad = true; } else cur.setError('');
    if (nw.input.value.length < 10) { nw.setError('Das neue Passwort braucht mindestens 10 Zeichen.'); bad = true; } else nw.setError('');
    if (bad) return;
    try { await post('/me/password', { currentPassword: cur.input.value, newPassword: nw.input.value }); cur.input.value = nw.input.value = ''; pm.append(banner('ok', h('p', { text: 'Passwort geändert.' }))); loadSessions(); }
    catch (e) { if (e.code === 'passwort_falsch') cur.setError(errText(e)); else if (e.details?.fields?.password) nw.setError(pwMessage(e.details.fields.password)); else pm.append(errorBox(e)); }
  }));
  root.append(h('section', { class: 'card' }, h('h2', { text: 'Passwort ändern' }), cur.el, nw.el, pb, pm));
  /* MFA */
  const mfaBox = h('section', { class: 'card' }, h('h2', { text: 'Zwei-Faktor-Anmeldung' })); root.append(mfaBox);
  const renderMfa = () => {
    while (mfaBox.children.length > 1) mfaBox.lastChild.remove();
    const required = m.memberships.some((x) => ['owner', 'admin', 'billing'].includes(x.role));
    if (u.mfaEnabled) {
      mfaBox.append(h('p', null, h('span', { class: pillCls('ok'), text: 'Aktiv' }), ' Ihr Konto ist mit einer Authenticator-App geschützt.'));
      if (required) mfaBox.append(h('p', { class: 'muted', text: 'Für Ihre Rolle ist sie verpflichtend und kann nicht deaktiviert werden.' }));
      else { const pw = textField({ label: 'Passwort', type: 'password', autocomplete: 'current-password' }), cd = textField({ label: 'Aktueller Code', inputmode: 'numeric', max: 8 }); const b = button('Deaktivieren', { variant: 'danger', sm: true });
        b.addEventListener('click', busy(b, async () => { try { await post('/me/mfa/disable', { password: pw.input.value, code: cd.input.value.trim() }); await refreshMe(); toast('Zwei-Faktor-Anmeldung deaktiviert.'); rerender(); } catch (e) { (e.code === 'passwort_falsch' ? pw : cd).setError(errText(e)); } }));
        mfaBox.append(pw.el, cd.el, b); }
    } else {
      mfaBox.append(h('p', null, h('span', { class: pillCls(), text: 'Nicht aktiv' }), ' Wir empfehlen die Zwei-Faktor-Anmeldung.'), button('Jetzt einrichten', { onclick: () => { while (mfaBox.children.length > 1) mfaBox.lastChild.remove(); mfaBox.append(mfa(async () => { await refreshMe(); toast('Zwei-Faktor-Anmeldung aktiv.'); rerender(); }, { embedded: true })); } }));
    }
  };
  renderMfa();
  /* Produktinformationen (Double-Opt-In, unabhängig von Vertrags-E-Mails) */
  const nlMail = textField({ label: 'E-Mail-Adresse für Produktinformationen', type: 'email', value: u.email, autocomplete: 'email', name: 'nl-email' });
  const nlBox = h('input', { type: 'checkbox', id: 'nl-consent' }); const nlErr = h('p', { class: 'field__err tv-field__error', id: 'nl-consent-err', 'aria-live': 'polite' }); nlBox.setAttribute('aria-describedby', 'nl-consent-err');
  const nlOut = h('div', { 'aria-live': 'polite' }); const nlBtn = button('Anmeldung anfordern', { variant: 'secondary', sm: true });
  nlBtn.addEventListener('click', busy(nlBtn, async () => {
    clear(nlOut); nlErr.textContent = '';
    const v = nlMail.input.value.trim(); let bad = false;
    if (!/^[^@\s]+@[^@\s]+\.[^@\s]{2,}$/.test(v)) { nlMail.setError('Bitte geben Sie eine gültige E-Mail-Adresse an.'); bad = true; } else nlMail.setError('');
    if (!nlBox.checked) { nlErr.textContent = 'Bitte stimmen Sie dem Erhalt von Produktinformationen ausdrücklich zu.'; bad = true; }
    if (bad) { (nlMail.input.getAttribute('aria-invalid') === 'true' ? nlMail.input : nlBox).focus(); return; }
    try { const r = await post('/newsletter/subscribe', { email: v, consent: true }); nlBox.checked = false; nlOut.append(banner('ok', h('p', { text: r.message || 'Bitte bestätigen Sie Ihre Anmeldung über den Link in der E-Mail.' }), h('p', { class: 'muted', text: 'Erst nach Ihrer Bestätigung erhalten Sie Produktinformationen.' }))); }
    catch (e) { if (e instanceof ApiError && e.status === 422 && e.details?.fields?.consent) nlErr.textContent = errText(e); else nlOut.append(errorBox(e)); }
  }));
  root.append(h('section', { class: 'card' }, h('h2', { text: 'Produktinformationen per E-Mail' }),
    h('p', { text: 'Optional. Diese Einwilligung ist unabhängig von Ihrem Vertrag: Vertrags-, Sicherheits- und Systemnachrichten erhalten Sie in jedem Fall.' }), nlMail.el,
    h('div', { class: 'field tv-field' }, h('label', { class: 'choice tv-check', for: 'nl-consent' }, nlBox, h('span', { text: 'Ich möchte Produktinformationen von Telvo per E-Mail erhalten und kann das jederzeit widerrufen.' })), nlErr),
    nlBtn, nlOut, h('p', { class: 'muted', text: 'Sie erhalten zuerst eine Bestätigungs-E-Mail (Double-Opt-In). Abmelden können Sie sich jederzeit über den Abmeldelink am Ende jeder dieser E-Mails, ohne Anmeldung im Portal.' })));
  /* Sitzungen */
  const sh = h('div', null, loading()); root.append(h('section', { class: 'card' }, h('h2', { text: 'Aktive Sitzungen' }), sh));
  async function loadSessions() {
    try {
      const { sessions } = await get('/me/sessions'); clear(sh);
      sh.append(h('ul', { class: 'vlist' }, sessions.map((s) => h('li', null, h('div', null, h('strong', { text: (s.userAgent || 'Unbekanntes Gerät').slice(0, 90) }), s.current && [' ', h('span', { class: pillCls('ok'), text: 'Dieses Gerät' })], h('p', { class: 'muted', text: `Angemeldet ${dt(s.createdAt)} · zuletzt aktiv ${dt(s.lastSeenAt)}` })),
        h('button', { class: 'tv-btn tv-btn--secondary tv-btn--sm', type: 'button', text: s.current ? 'Abmelden' : 'Beenden', 'aria-label': s.current ? 'Auf diesem Gerät abmelden' : 'Sitzung beenden', onclick: async () => { if (s.current) return logout(); try { await api('DELETE', `/me/sessions/${s.id}`); toast('Sitzung beendet.'); loadSessions(); } catch (e) { toast(errText(e), 'err'); } } })))));
    } catch (e) { clear(sh).append(errorBox(e, loadSessions)); }
  }
  loadSessions();
  /* Audit */
  let reloadAudit = null;
  if (can.manage) {
    const ah = h('div', null, loading()); root.append(h('section', { class: 'card' }, h('h2', { text: 'Aktivitätsprotokoll' }), h('p', { class: 'muted', text: 'Die letzten Ereignisse in Ihrem Konto (nur Inhaber und Administratoren).' }), ah));
    const la = async () => { try { const { entries } = await get('/audit?limit=50'); clear(ah); ah.append(entries.length ? h('ul', { class: 'vlist' }, entries.map((e) => h('li', null, h('div', null, h('strong', { text: auditLabel(e.action) }), h('p', { class: 'muted', text: `${dt(e.at)} · ${String(e.actor || '').startsWith('user:') ? 'Benutzer' : 'System'}` }))))) : h('p', { class: 'muted', text: 'Noch keine Einträge.' })); } catch (e) { clear(ah).append(errorBox(e, la)); } };
    reloadAudit = la; la();
  }
  /* Konto löschen (nur Inhaber): beantragen mit Passwort, 14 Tage Frist, widerrufbar */
  if (role() === 'owner') {
    const dh = h('div', { 'aria-live': 'polite' }, loading());
    root.append(h('section', { class: 'card', 'aria-labelledby': 'del-h' }, h('h2', { id: 'del-h', text: 'Konto löschen' }), dh));
    const ld = async () => {
      let st; try { st = await get('/account/deletion'); } catch (e) { clear(dh).append(errorBox(e, ld)); return; }
      clear(dh);
      if (st.requestedAt) {
        const rb = button('Löschung widerrufen', { variant: 'primary' });
        rb.addEventListener('click', busy(rb, async () => { try { await api('DELETE', '/account/deletion'); toast('Die Löschung wurde widerrufen. Ihr Konto bleibt bestehen.'); await ld(); reloadAudit?.(); dh.querySelector('h3,p')?.setAttribute('tabindex', '-1'); dh.querySelector('p')?.focus(); } catch (e) { toast(errText(e), 'err'); } }));
        dh.append(banner('warn', h('p', null, h('strong', { text: 'Die Löschung Ihres Kontos ist beantragt. ' }), `Sie wurde am ${dt(st.requestedAt)} beantragt. Frühestens am ${dt(st.earliestErasure)} werden Ihr Konto und die zugehörigen Daten gelöscht. Bis dahin können Sie die Löschung widerrufen.`)), rb);
      } else {
        const pw = textField({ label: 'Passwort zur Bestätigung', type: 'password', autocomplete: 'current-password', name: 'delete-password' });
        const db = button('Löschung beantragen', { variant: 'danger' }); const msg = h('div', { 'aria-live': 'polite' });
        db.addEventListener('click', busy(db, async () => {
          clear(msg); if (!pw.input.value) { pw.setError('Bitte geben Sie Ihr Passwort zur Bestätigung ein.'); pw.input.focus(); return; } pw.setError('');
          if (!(await confirmDialog('Konto wirklich löschen lassen?', `Ihr Konto und alle zugehörigen Daten werden nach ${st.graceDays || 14} Tagen gelöscht. Bis dahin können Sie die Löschung hier widerrufen.`, 'Ja, Löschung beantragen', true))) { db.focus(); return; }
          try { await post('/account/deletion', { password: pw.input.value }); toast('Die Löschung wurde beantragt.'); await ld(); reloadAudit?.(); }
          catch (e) { if (e instanceof ApiError && (e.code === 'passwort_falsch' || e.status === 401 || e.status === 403)) { pw.setError(errText(e)); pw.input.focus(); } else msg.append(errorBox(e)); }
        }));
        dh.append(h('p', { text: `Sie können die Löschung Ihres Kontos und aller zugehörigen Daten beantragen. Wir löschen erst nach ${st.graceDays || 14} Tagen; bis dahin können Sie die Löschung widerrufen. Gesetzliche Aufbewahrungspflichten (z. B. für Rechnungen) bleiben unberührt.` }), pw.el, db, msg);
      }
    };
    ld();
  }
  root.append(h('section', { class: 'card' }, h('h2', { text: 'Abmelden' }), button('Abmelden', { variant: 'secondary', onclick: logout })));
  return root;
}

/* ---------- Anrufe ---------- */
export const calls = callsPage;
