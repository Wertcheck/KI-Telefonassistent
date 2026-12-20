/* Übersicht, Telefonie/Aktivierung, Tarif & Abo, Konto & Sicherheit, Anrufübersicht. */
import { h, clear, state, api, get, post, ApiError, can, role, ROLE_LABEL, banner, errorBox, textField, button, busy, toast, confirmDialog, loading, dt, eur, icon, pwMessage } from './core.js';
import { loadAssistant, STATUS, statusLabel } from './assistant.js';
import { mfa, go } from './auth.js';

const page = (title, lead) => h('main', { class: 'page', id: 'main', tabindex: '-1' }, h('h1', { text: title }), lead && h('p', { class: 'lead', text: lead }));
/** Lädt asynchron in einen Container; bei Fehler „Erneut versuchen“. */
function load(host, fn) { const run = async () => { clear(host).append(loading()); try { clear(host); await fn(host); } catch (e) { clear(host).append(errorBox(e, run)); } }; run(); return run; }

const GATE_LINK = { konfiguration: ['#/assistant', 'Konfiguration öffnen'], rufnummer: ['#/assistant', 'Rufnummer angeben'], tarif: ['#/plan', 'Tarif wählen'] };
function gateList(gates) {
  return h('ul', { class: 'gates' }, gates.map((g) => h('li', { class: g.ok ? 'is-ok' : 'is-open' },
    h('span', { class: 'gate__i', 'aria-hidden': 'true' }, icon(g.ok ? 'check' : 'alert')),
    h('div', null, h('strong', null, g.label, h('span', { class: 'sr', text: g.ok ? ' – erledigt' : ' – offen' })), !g.ok && h('p', { class: 'muted', text: g.hint }), !g.ok && GATE_LINK[g.id] && h('a', { href: GATE_LINK[g.id][0], text: GATE_LINK[g.id][1] })))));
}
const SUB = { ausgewaehlt: 'Vorgemerkt (noch nicht aktiv)', aktiv: 'Aktiv', zahlungsproblem: 'Zahlungsproblem', gekuendigt: 'Gekündigt', beendet: 'Beendet' };
const money = (p) => `${eur(p.monthlyCents)} pro Monat`;
const setup = (p) => `${p.setupFrom ? 'ab ' : ''}${eur(p.setupCents)} einmalig`;

/* ---------- Übersicht ---------- */
export function dashboard() {
  const root = page('Übersicht', `Willkommen${state.me?.user?.name ? ', ' + state.me.user.name : ''}.`); const host = h('div', { class: 'grid' }); root.append(host);
  load(host, async (el) => {
    const a = await loadAssistant();
    if (!a) { el.append(banner('info', h('p', { text: 'Es ist noch kein Assistent angelegt.' })), h('a', { class: 'btn btn--primary', href: '#/assistant', text: 'Zum Assistenten' })); return; }
    const [r, sub] = await Promise.all([get(`/assistants/${a.id}/readiness`), get('/billing/subscription')]);
    const [stL, stT] = STATUS[a.status] || [a.status, ''];
    const next = r.gates.find((g) => !g.ok);
    el.append(
      h('section', { class: 'card' }, h('h2', { text: 'Status Ihres Assistenten' }), h('p', null, h('strong', { text: a.name }), ' ', h('span', { class: `pill ${a.status === 'aktiv' ? 'pill--ok' : ''}`, text: stL })), h('p', { text: stT }),
        h('p', { class: 'muted', text: 'Hinweis: Die Aktivierung erfolgt durch Telvo. Ein echter Testanruf ist noch nicht verfügbar; die Textvorschau zeigt ein Beispielgespräch.' })),
      h('section', { class: 'card' }, h('h2', { text: 'Einrichtung' }), gateList(r.gates), r.ready ? h('p', null, 'Alle Voraussetzungen sind erfüllt. ', h('a', { href: '#/telephony', text: 'Zur Aktivierung' })) : null),
      h('section', { class: 'card' }, h('h2', { text: 'Nächster Schritt' }), next ? h('p', null, next.hint, ' ', GATE_LINK[next.id] ? h('a', { href: GATE_LINK[next.id][0], text: GATE_LINK[next.id][1] }) : null) : h('p', null, a.status === 'bereit' ? 'Fragen Sie die Aktivierung an.' : 'Aktuell ist nichts weiter zu tun.', ' ', a.status === 'bereit' ? h('a', { href: '#/telephony', text: 'Zur Telefonie' }) : null)),
      h('section', { class: 'card' }, h('h2', { text: 'Tarif' }), h('p', { text: sub.subscription ? `${SUB[sub.subscription.status] || sub.subscription.status}: ${sub.subscription.planId}${sub.subscription.simulated ? ' (Testmodus, keine echte Zahlung)' : ''}` : 'Noch kein Tarif gewählt.' }), h('a', { href: '#/plan', text: 'Tarif & Abo' })),
      h('section', { class: 'card' }, h('h2', { text: 'Anrufe' }), h('p', { class: 'muted', text: 'Die Anrufübersicht ist noch nicht verfügbar.' }), h('a', { href: '#/calls', text: 'Mehr dazu' })));
  });
  return root;
}

/* ---------- Telefonie / Aktivierung ---------- */
export function telephony() {
  const root = page('Telefonie und Aktivierung', 'Rufnummer, Voraussetzungen und Aktivierung Ihres Assistenten.'); const host = h('div', { class: 'grid' }); root.append(host);
  const run = load(host, async (el) => {
    const a = await loadAssistant();
    if (!a) { el.append(banner('info', h('p', { text: 'Es ist noch kein Assistent angelegt.' }))); return; }
    const r = await get(`/assistants/${a.id}/readiness`);
    const nr = (a.active || a.draft)?.model?.rufnummer; const NUM = { weiterleitung: 'Bestehende Nummer weiterleiten', neu: 'Neue Nummer', unklar: 'Noch unklar' };
    const [stL, stT] = STATUS[a.status] || [a.status, ''];
    el.append(
      h('section', { class: 'card' }, h('h2', { text: 'Status' }), h('p', null, h('span', { class: `pill ${a.status === 'aktiv' ? 'pill--ok' : ''}`, text: stL })), h('p', { text: stT })),
      h('section', { class: 'card' }, h('h2', { text: 'Rufnummer' }),
        nr ? h('dl', { class: 'kv' }, h('dt', { text: 'Variante' }), h('dd', { text: NUM[nr.variante] || nr.variante }), nr.variante === 'weiterleitung' && [h('dt', { text: 'Ihre bestehende Nummer' }), h('dd', { text: nr.bestehendeNummer || '–' })]) : h('p', { class: 'muted', text: 'Noch keine Angaben.' }),
        h('p', { class: 'muted', text: 'Telvo richtet Rufnummer und Weiterleitung nach Ihrer Anfrage ein. Es wird keine Nummer automatisch geschaltet.' }), h('a', { href: '#/assistant', text: 'Rufnummer-Angaben ändern' })),
      h('section', { class: 'card' }, h('h2', { text: 'Voraussetzungen' }), gateList(r.gates), h('ul', { class: 'info' }, r.info.map((t) => h('li', { text: t })))),
      h('section', { class: 'card' }, h('h2', { text: 'Aktivierung' }), activation(a, r, run)));
  });
  return root;
}
function activation(a, r, rerun) {
  const box = h('div', { class: 'stack' });
  if (a.status === 'aktivierung_angefragt') box.append(banner('info', h('p', { text: 'Ihre Anfrage ist bei Telvo eingegangen. Wir melden uns per E-Mail, sobald der Assistent eingerichtet ist.' })));
  else if (a.status === 'aktiv' || a.status === 'pausiert') {
    const pause = a.status === 'aktiv';
    box.append(h('p', { text: pause ? 'Der Assistent ist aktiv. Sie können ihn vorübergehend pausieren.' : 'Der Assistent ist pausiert.' }),
      can.manage ? button(pause ? 'Assistent pausieren' : 'Assistent fortsetzen', { variant: 'secondary', onclick: async () => { if (pause && !(await confirmDialog('Assistent pausieren?', 'Während der Pause nimmt der Assistent keine Anrufe an.', 'Pausieren'))) return; try { await post(`/assistants/${a.id}/${pause ? 'pause' : 'resume'}`); toast(pause ? 'Assistent pausiert.' : 'Assistent fortgesetzt.'); rerun(); } catch (e) { toast(e.message, 'err'); } } }) : h('p', { class: 'muted', text: 'Dafür fehlt Ihnen die Berechtigung.' }));
  } else {
    const b = button('Aktivierung bei Telvo anfragen', { disabled: !r.ready || !can.manage });
    b.addEventListener('click', busy(b, async () => { try { await post(`/assistants/${a.id}/activation`); toast('Aktivierung angefragt.'); rerun(); } catch (e) { toast(e.message, 'err'); } }));
    box.append(h('p', { text: r.ready ? 'Alle Voraussetzungen sind erfüllt. Mit Ihrer Anfrage bittet Sie Telvo um die Einrichtung. Es wird noch kein Anruf angenommen, bis Telvo aktiviert hat.' : 'Die Aktivierung kann angefragt werden, sobald alle Voraussetzungen erfüllt sind.' }), b, !can.manage && h('p', { class: 'muted', text: 'Dafür sind Inhaber- oder Administratorrechte nötig.' }));
  }
  return box;
}

/* ---------- Tarif & Abo ---------- */
export function plan() {
  const root = page('Tarif und Abo'); const host = h('div', null); root.append(host);
  const run = load(host, async (el) => {
    const [pl, sub] = await Promise.all([get('/plans'), get('/billing/subscription')]);
    const s = sub.subscription, pay = pl.payment || sub.payment || {};
    el.append(pay.driver === 'none' ? banner('warn', h('p', null, h('strong', { text: 'Zahlungsabwicklung ist noch nicht aktiviert. ' }), 'Ihre Wahl wird nur vorgemerkt, es wird nichts abgerechnet und noch kein Vertrag geschlossen. Telvo meldet sich zur Bestätigung.'))
      : pay.driver === 'mock' ? banner('warn', h('p', null, h('strong', { text: 'Testmodus – keine echte Zahlung. ' }), 'Eine Auswahl wird nur simuliert.')) : banner('info', h('p', { text: pay.note || '' })));
    if (s) {
      const cur = pl.plans.find((p) => p.id === s.planId);
      el.append(h('section', { class: 'card' }, h('h2', { text: 'Ihr aktueller Stand' }),
        h('dl', { class: 'kv' }, h('dt', { text: 'Tarif' }), h('dd', { text: cur?.name || s.planId }), h('dt', { text: 'Status' }), h('dd', { text: `${SUB[s.status] || s.status}${s.simulated ? ' (Testmodus)' : ''}` }),
          s.periodEnd && [h('dt', { text: 'Laufzeit bis' }), h('dd', { text: dt(s.periodEnd) })], s.pendingPlanId && [h('dt', { text: 'Wechsel zum Periodenende' }), h('dd', { text: pl.plans.find((p) => p.id === s.pendingPlanId)?.name || s.pendingPlanId })]),
        can.billing && ['ausgewaehlt', 'aktiv', 'zahlungsproblem'].includes(s.status) && button(s.status === 'ausgewaehlt' ? 'Vormerkung zurückziehen' : 'Abo kündigen', { variant: 'danger', onclick: async () => {
          if (!(await confirmDialog(s.status === 'ausgewaehlt' ? 'Vormerkung zurückziehen?' : 'Abo kündigen?', s.status === 'ausgewaehlt' ? 'Ihre vorgemerkte Tarifwahl wird beendet.' : 'Der Tarif läuft bis zum Ende des aktuellen Abrechnungszeitraums. Sie können vorher wieder einen Tarif wählen.', 'Ja, kündigen', true))) return;
          try { await post('/billing/subscription/cancel'); toast('Kündigung vorgemerkt.'); run(); } catch (e) { toast(e.message, 'err'); } } })));
    }
    if (!can.billing) el.append(banner('info', h('p', { text: 'Tarife können nur Inhaber und die Rolle „Abrechnung“ ändern.' })));
    el.append(h('div', { class: 'plans' }, pl.plans.map((p) => {
      const isCur = s && s.planId === p.id && s.status !== 'beendet';
      const b = p.selectable ? button(isCur ? (s.status === 'gekuendigt' ? 'Fortsetzen' : 'Aktueller Tarif') : 'Diesen Tarif wählen', { variant: isCur && s.status !== 'gekuendigt' ? 'secondary' : 'primary', block: true, disabled: !can.billing || (isCur && s.status !== 'gekuendigt') }) : h('a', { class: 'btn btn--secondary btn--block', href: '../index.html#kontakt', text: 'Auf Anfrage – Kontakt aufnehmen' });
      if (p.selectable) b.addEventListener('click', busy(b, async () => { try { const r = await post('/billing/subscription', { planId: p.id }); const m = { neu: pay.driver === 'none' ? 'Tarifwahl vorgemerkt. Es wurde nichts abgerechnet.' : 'Tarif gewählt.', gewechselt: 'Tarif gewechselt.', downgrade_vorgemerkt: 'Wechsel zum Ende des Abrechnungszeitraums vorgemerkt.', fortgesetzt: 'Tarif fortgesetzt.', unveraendert: 'Dieser Tarif ist bereits gewählt.' }; toast(m[r.change] || 'Gespeichert.'); run(); } catch (e) { toast(e.message, 'err'); } }));
      return h('article', { class: `card plan${isCur ? ' plan--cur' : ''}`, 'aria-labelledby': `pl-${p.id}` }, h('h2', { id: `pl-${p.id}`, text: p.name }),
        p.selectable ? h('p', { class: 'price' }, h('strong', { text: eur(p.monthlyCents) }), ' pro Monat') : h('p', { class: 'price' }, h('strong', { text: 'Auf Anfrage' })),
        p.selectable && h('p', { class: 'muted', text: `Einrichtung: ${setup(p)}` }), p.includedMinutes && h('p', { class: 'muted', text: `${p.includedMinutes} Minuten inklusive` }),
        h('ul', { class: 'ticks' }, p.features.map((f) => h('li', { text: f }))), b);
    })));
  });
  return root;
}

/* ---------- Konto & Sicherheit ---------- */
const AUDIT = { anmeldung: 'Anmeldung', 'konto.registriert': 'Konto angelegt', 'mfa.aktiviert': 'Zwei-Faktor-Anmeldung aktiviert', 'konfiguration.veroeffentlicht': 'Konfiguration veröffentlicht', 'konfiguration.rollback': 'Version wiederhergestellt', 'assistent.pausiert': 'Assistent pausiert', 'assistent.fortgesetzt': 'Assistent fortgesetzt', 'aktivierung.angefragt': 'Aktivierung angefragt', 'abo.neu': 'Tarif gewählt', 'abo.gewechselt': 'Tarif gewechselt', 'abo.gekuendigt': 'Abo gekündigt', 'abo.downgrade_vorgemerkt': 'Tarifwechsel vorgemerkt', 'abo.fortgesetzt': 'Abo fortgesetzt' };
export async function logout() { try { await post('/auth/logout', {}, { quiet: true }); } catch { /* Sitzung ggf. schon beendet */ } state.me = null; state.dirty = false; go('#/login'); }
export function account(refreshMe, rerender) {
  const root = page('Konto und Sicherheit'); const m = state.me, u = m.user;
  /* Profil */
  const name = textField({ label: 'Name', value: u.name || '', max: 200, autocomplete: 'name' });
  const nb = button('Name speichern', { variant: 'secondary', sm: true });
  nb.addEventListener('click', busy(nb, async () => { if (!name.input.value.trim()) { name.setError('Bitte geben Sie einen Namen an.'); return; } name.setError(''); try { await api('PATCH', '/me', { body: { name: name.input.value.trim() } }); await refreshMe(); toast('Name gespeichert.'); } catch (e) { name.setError(e.message); } }));
  root.append(h('section', { class: 'card' }, h('h2', { text: 'Profil' }), h('dl', { class: 'kv' }, h('dt', { text: 'E-Mail-Adresse' }), h('dd', { text: u.email }), h('dt', { text: 'Rolle' }), h('dd', { text: ROLE_LABEL[role()] || role() }), h('dt', { text: 'Firma' }), h('dd', { text: m.memberships[0]?.name || '–' }), h('dt', { text: 'E-Mail bestätigt' }), h('dd', { text: u.emailVerified ? 'Ja' : 'Nein' })), name.el, nb));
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
    catch (e) { if (e.code === 'passwort_falsch') cur.setError(e.message); else if (e.details?.fields?.password) nw.setError(pwMessage(e.details.fields.password)); else pm.append(errorBox(e)); }
  }));
  root.append(h('section', { class: 'card' }, h('h2', { text: 'Passwort ändern' }), cur.el, nw.el, pb, pm));
  /* MFA */
  const mfaBox = h('section', { class: 'card' }, h('h2', { text: 'Zwei-Faktor-Anmeldung' })); root.append(mfaBox);
  const renderMfa = () => {
    while (mfaBox.children.length > 1) mfaBox.lastChild.remove();
    const required = m.memberships.some((x) => ['owner', 'admin', 'billing'].includes(x.role));
    if (u.mfaEnabled) {
      mfaBox.append(h('p', null, h('span', { class: 'pill pill--ok', text: 'Aktiv' }), ' Ihr Konto ist mit einer Authenticator-App geschützt.'));
      if (required) mfaBox.append(h('p', { class: 'muted', text: 'Für Ihre Rolle ist sie verpflichtend und kann nicht deaktiviert werden.' }));
      else { const pw = textField({ label: 'Passwort', type: 'password', autocomplete: 'current-password' }), cd = textField({ label: 'Aktueller Code', inputmode: 'numeric', max: 8 }); const b = button('Deaktivieren', { variant: 'danger', sm: true });
        b.addEventListener('click', busy(b, async () => { try { await post('/me/mfa/disable', { password: pw.input.value, code: cd.input.value.trim() }); await refreshMe(); toast('Zwei-Faktor-Anmeldung deaktiviert.'); rerender(); } catch (e) { (e.code === 'passwort_falsch' ? pw : cd).setError(e.message); } }));
        mfaBox.append(pw.el, cd.el, b); }
    } else {
      mfaBox.append(h('p', null, h('span', { class: 'pill', text: 'Nicht aktiv' }), ' Wir empfehlen die Zwei-Faktor-Anmeldung.'), button('Jetzt einrichten', { onclick: () => { while (mfaBox.children.length > 1) mfaBox.lastChild.remove(); mfaBox.append(mfa(async () => { await refreshMe(); toast('Zwei-Faktor-Anmeldung aktiv.'); rerender(); }, { embedded: true })); } }));
    }
  };
  renderMfa();
  /* Sitzungen */
  const sh = h('div', null, loading()); root.append(h('section', { class: 'card' }, h('h2', { text: 'Aktive Sitzungen' }), sh));
  async function loadSessions() {
    try {
      const { sessions } = await get('/me/sessions'); clear(sh);
      sh.append(h('ul', { class: 'vlist' }, sessions.map((s) => h('li', null, h('div', null, h('strong', { text: (s.userAgent || 'Unbekanntes Gerät').slice(0, 90) }), s.current && [' ', h('span', { class: 'pill pill--ok', text: 'Dieses Gerät' })], h('p', { class: 'muted', text: `Angemeldet ${dt(s.createdAt)} · zuletzt aktiv ${dt(s.lastSeenAt)}` })),
        h('button', { class: 'btn btn--secondary btn--sm', type: 'button', text: s.current ? 'Abmelden' : 'Beenden', 'aria-label': s.current ? 'Auf diesem Gerät abmelden' : 'Sitzung beenden', onclick: async () => { if (s.current) return logout(); try { await api('DELETE', `/me/sessions/${s.id}`); toast('Sitzung beendet.'); loadSessions(); } catch (e) { toast(e.message, 'err'); } } })))));
    } catch (e) { clear(sh).append(errorBox(e, loadSessions)); }
  }
  loadSessions();
  /* Audit */
  if (can.manage) {
    const ah = h('div', null, loading()); root.append(h('section', { class: 'card' }, h('h2', { text: 'Aktivitätsprotokoll' }), h('p', { class: 'muted', text: 'Die letzten Ereignisse in Ihrem Konto (nur Inhaber und Administratoren).' }), ah));
    const la = async () => { try { const { entries } = await get('/audit?limit=50'); clear(ah); ah.append(entries.length ? h('ul', { class: 'vlist' }, entries.map((e) => h('li', null, h('div', null, h('strong', { text: AUDIT[e.action] || e.action }), h('p', { class: 'muted', text: `${dt(e.at)} · ${String(e.actor || '').startsWith('user:') ? 'Benutzer' : 'System'}` }))))) : h('p', { class: 'muted', text: 'Noch keine Einträge.' })); } catch (e) { clear(ah).append(errorBox(e, la)); } };
    la();
  }
  root.append(h('section', { class: 'card' }, h('h2', { text: 'Abmelden' }), button('Abmelden', { variant: 'secondary', onclick: logout })));
  return root;
}

/* ---------- Anrufe ---------- */
export function calls() {
  return h('main', { class: 'page', id: 'main', tabindex: '-1' }, h('h1', { text: 'Anrufe' }),
    h('section', { class: 'card' }, h('h2', { text: 'Noch nicht verfügbar' }), h('p', { text: 'Die Anrufübersicht ist noch nicht verfügbar. Sobald Ihr Assistent aktiv ist und diese Funktion bereitsteht, finden Sie hier Ihre Anrufe. Bis dahin zeigen wir keine Platzhalter- oder Beispieldaten an.' }), h('a', { href: '#/', text: 'Zurück zur Übersicht' })));
}
