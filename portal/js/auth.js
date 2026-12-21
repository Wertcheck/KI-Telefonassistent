/* Auth-Seiten: Registrierung, E-Mail prüfen, Bestätigung, Login (inkl. MFA), Passwort vergessen/zurücksetzen, Newsletter, MFA-Einrichtung. */
import { h, add, clear, state, api, get, post, ApiError, banner, errorBox, textField, groupField, button, busy, toast, logoMark, pwMessage, copyText, loading, pendingInvite, setPendingInvite, ROLE_LABEL, errText } from './core.js';

const DRAFT_KEY = 'telvo-einrichtung-v2';   // Schlüssel des Einrichtungsassistenten (src/js/onboarding.js)
export const go = (hash) => { location.hash = hash; };
let pendingEmail = '';   // nur im Arbeitsspeicher

const inviteHint = () => pendingInvite() && banner('info', h('p', { text: 'Sie wurden zu einem Team eingeladen. Melden Sie sich mit der eingeladenen E-Mail-Adresse an oder legen Sie ein Konto mit dieser Adresse an (und bestätigen Sie sie). Danach nehmen wir die Einladung an.' }));
function layout(title, lead, ...kids) {
  const logo = (cls) => h('a', { class: `auth__logo ${cls}`, href: '../', 'aria-label': 'Telvo – zur Website' }, logoMark(), h('span', { text: 'Telvo' }));
  return h('main', { class: 'auth', id: 'main', tabindex: '-1' },
    h('aside', { class: 'auth__side' }, logo('auth__logo--side'), h('div', { class: 'auth__claim' }, h('p', { class: 'auth__claim-t', text: 'Ihr Telefonassistent. Klar eingerichtet.' }), h('p', { text: 'Konfiguration, Anrufe und Tarif an einem Ort – mit Prüfung und Freigabe, bevor etwas live geht.' }))),
    h('div', { class: 'auth__main' }, logo('auth__logo--top'),
      h('section', { class: 'card auth__card' }, h('h1', { text: title }), lead && h('p', { class: 'lead', text: lead }), ...kids),
      h('p', { class: 'auth__foot' }, h('a', { href: '../impressum.html', text: 'Impressum' }), ' · ', h('a', { href: '../datenschutz.html', text: 'Datenschutz' }), ' · ', h('a', { href: '../agb.html', text: 'AGB' }))));
}
/** Formular mit Zusammenfassungs-Alert und Absende-Schutz. */
function form(fields, submitLabel, onSubmit, { extra } = {}) {
  const summary = h('div', { class: 'formmsg', 'aria-live': 'assertive' });
  const btn = button(submitLabel, { type: 'submit', block: true });
  const f = h('form', { novalidate: true, class: 'stack' }, summary, fields.map((x) => x.el), extra, btn);
  const run = busy(btn, async () => { clear(summary); try { await onSubmit(); } catch (e) { clear(summary).append(errorBox(e)); summary.firstChild?.scrollIntoView({ block: 'nearest' }); } });
  f.addEventListener('submit', (ev) => { ev.preventDefault(); run(); });
  return f;
}
const MAIL = /^[^@\s]+@[^@\s]+\.[^@\s]{2,}$/;
const pwHint = 'Mindestens 10 Zeichen, nicht zu einfach und nicht Ihre E-Mail-Adresse.';

/* ---------- Registrierung ---------- */
/* Übergabe-Token aus dem Website-Assistenten: nur im Arbeitsspeicher (aus der URL entfernt), bleibt bei Neuladen der Registrierungsseite erhalten. */
let handoverToken = '';
export const keepHandover = (t) => { if (t && /^[\w-]{8,200}$/.test(t)) handoverToken = t; };
export function register(handoverParam = '') {
  keepHandover(handoverParam);
  const handover = handoverToken;
  let draft = null;
  if (!handover) try { const d = JSON.parse(localStorage.getItem(DRAFT_KEY) || 'null'); if (d && d.modell && typeof d.modell === 'object') draft = d.modell; } catch { /* kein Entwurf */ }
  const u = draft?.unternehmen || {};
  const email = textField({ label: 'E-Mail-Adresse', type: 'email', value: u.email || '', autocomplete: 'email', name: 'email' });
  const pw = textField({ label: 'Passwort', type: 'password', autocomplete: 'new-password', hint: pwHint, name: 'new-password' });
  const strength = h('p', { class: 'strength', 'aria-live': 'polite' });
  pw.input.addEventListener('input', () => { const n = pw.input.value.length; strength.textContent = n === 0 ? '' : n < 10 ? `Noch ${10 - n} Zeichen bis zur Mindestlänge.` : 'Länge ausreichend. Längere Passwörter aus mehreren Wörtern sind sicherer.'; strength.classList.toggle('ok', n >= 10); });
  const name = textField({ label: 'Ihr Name', value: u.ansprechpartner || '', autocomplete: 'name', name: 'name' });
  const company = textField({ label: 'Firma', value: u.name || '', autocomplete: 'organization', name: 'company' });
  const terms = h('input', { type: 'checkbox', id: 'terms' });
  const termsErr = h('p', { class: 'field__err tv-field__error', id: 'terms-err', 'aria-live': 'polite' });
  terms.setAttribute('aria-describedby', 'terms-err');
  const mk = h('input', { type: 'checkbox', id: 'mk' });
  const termsRow = h('div', { class: 'field tv-field' }, h('label', { class: 'choice tv-check', for: 'terms' }, terms, h('span', null, 'Ich habe die ', h('a', { href: '../agb.html', target: '_blank', rel: 'noopener', text: 'AGB' }), ' und die ', h('a', { href: '../datenschutz.html', target: '_blank', rel: 'noopener', text: 'Datenschutzerklärung' }), ' gelesen und stimme ihnen zu.')), termsErr);
  const mkRow = h('div', { class: 'field tv-field' }, h('label', { class: 'choice tv-check', for: 'mk' }, mk, h('span', { text: 'Ich möchte Produktinformationen von Telvo per E-Mail erhalten (optional, jederzeit widerrufbar; Sie erhalten zuerst eine Bestätigungs-E-Mail).' })));
  const f = form([email, pw, name, company], 'Konto anlegen', async () => {
    let bad = false; const chk = (fld, msg) => { fld.setError(msg); if (msg) bad = true; };
    chk(email, MAIL.test(email.input.value.trim()) ? '' : 'Bitte geben Sie eine gültige E-Mail-Adresse an.');
    chk(pw, pw.input.value.length >= 10 ? '' : 'Das Passwort braucht mindestens 10 Zeichen.');
    chk(name, name.input.value.trim() ? '' : 'Bitte geben Sie Ihren Namen an.');
    chk(company, company.input.value.trim() ? '' : 'Bitte geben Sie Ihre Firma an.');
    termsErr.textContent = terms.checked ? '' : 'Bitte stimmen Sie den AGB und der Datenschutzerklärung zu.'; if (!terms.checked) bad = true;
    if (bad) { f.querySelector('[aria-invalid="true"], #terms')?.focus(); return; }
    let regRes = null;
    try {
      regRes = await post('/auth/register', { email: email.input.value.trim(), password: pw.input.value, name: name.input.value.trim(), company: company.input.value.trim(), acceptTerms: true, marketingConsent: mk.checked, ...(handover ? { handover } : draft ? { draft } : {}) });
    } catch (e) {
      if (e instanceof ApiError && e.status === 422 && e.details?.fields) {
        const fl = e.details.fields; let first = null;
        if (fl.email) { email.setError('Bitte geben Sie eine gültige E-Mail-Adresse an.'); first ||= email.input; }
        if (fl.password) { pw.setError(pwMessage(fl.password) || errText(e)); first ||= pw.input; }
        if (fl.acceptTerms) { termsErr.textContent = 'Bitte stimmen Sie den AGB und der Datenschutzerklärung zu.'; first ||= terms; }
        if (first) { first.focus(); return; }
      }
      throw e;
    }
    if (draft || handover) { try { localStorage.removeItem(DRAFT_KEY); } catch { /* ignorieren */ } }   // erst nach 202
    handoverToken = '';
    if (regRes && regRes.demo) { toast('Demo: Es wird keine E-Mail versendet – Ihr Konto ist sofort aktiv. Bitte melden Sie sich jetzt an.'); go('#/login'); return; }
    pendingEmail = email.input.value.trim(); go('#/check-email');
  }, { extra: [strength, termsRow, mkRow] });
  return layout('Konto anlegen', 'Telvo Kundenportal: Richten Sie Ihren Telefonassistenten ein und verwalten Sie ihn.',
    inviteHint(),
    handover && banner('info', h('p', { text: 'Ihre Angaben aus dem Einrichtungsassistenten werden übernommen. Sie können sie nach der Anmeldung ändern.' })),
    draft && (u.name || u.ansprechpartner || u.email) && banner('info', h('p', { text: `Ihre Angaben aus dem Einrichtungsassistenten${u.name ? ` (${u.name})` : ''} werden übernommen. Sie können sie nach der Anmeldung ändern.` })),
    f, h('p', { class: 'alt' }, 'Bereits ein Konto? ', h('a', { href: '#/login', text: 'Anmelden' })));
}

export function checkEmail() {
  const out = h('div', { class: 'stack' });
  const msg = h('p', { class: 'formmsg', 'aria-live': 'polite' });
  const em = textField({ label: 'E-Mail-Adresse', type: 'email', value: pendingEmail, autocomplete: 'email' });
  const btn = button('Bestätigungs-E-Mail erneut senden', { variant: 'secondary', block: true });
  btn.addEventListener('click', busy(btn, async () => {
    const v = em.input.value.trim(); if (!MAIL.test(v)) { em.setError('Bitte geben Sie eine gültige E-Mail-Adresse an.'); em.input.focus(); return; } em.setError('');
    try { await post('/auth/resend-verification', { email: v }); msg.textContent = 'Falls für diese Adresse eine Bestätigung aussteht, haben wir die E-Mail erneut gesendet.'; } catch (e) { clear(msg).append(errorBox(e)); }
  }));
  out.append(em.el, btn, msg);
  return layout('Bitte prüfen Sie Ihr Postfach', 'Wir haben Ihnen eine E-Mail mit einem Bestätigungslink gesendet, sofern die Adresse noch nicht registriert war. Der Link ist 24 Stunden gültig.',
    h('p', { class: 'muted', text: 'Tipp: Schauen Sie auch im Spam-Ordner nach.' }), out, h('p', { class: 'alt' }, h('a', { class: 'textlink', href: '#/login', text: 'Zur Anmeldung' })));
}

/* ---------- E-Mail-Bestätigung ---------- */
export function verify(token) {
  const box = h('div', { 'aria-live': 'polite' }, loading('E-Mail-Adresse wird bestätigt …'));
  const page = layout('E-Mail-Adresse bestätigen', null, box);
  (async () => {
    if (!token) { clear(box).append(banner('err', h('p', { text: 'Der Link ist unvollständig. Bitte öffnen Sie den Link aus der E-Mail erneut.' })), h('p', { class: 'alt' }, h('a', { href: '#/check-email', text: 'Bestätigungs-E-Mail erneut anfordern' }))); return; }
    try { await post('/auth/verify-email', { token }, { quiet: true }); clear(box).append(banner('ok', h('p', { text: 'Ihre E-Mail-Adresse ist bestätigt.' })), h('a', { class: 'tv-btn tv-btn--primary tv-btn--block', href: '#/login', text: 'Weiter zur Anmeldung' }));
    } catch (e) { clear(box).append(errorBox(e), h('p', { class: 'alt' }, h('a', { href: '#/check-email', text: 'Neuen Bestätigungslink anfordern' }))); }
  })();
  return page;
}

/* ---------- Login ---------- */
export function login(onDone) {
  const email = textField({ label: 'E-Mail-Adresse', type: 'email', autocomplete: 'username', name: 'email' });
  const pw = textField({ label: 'Passwort', type: 'password', autocomplete: 'current-password', name: 'password' });
  let step = 'pw', useRecovery = false, secret = '';   // Passwort nur im Arbeitsspeicher, nur für den MFA-Schritt
  const code = textField({ label: 'Code aus der Authenticator-App', inputmode: 'numeric', autocomplete: 'one-time-code', hint: '6-stelliger Code', max: 8, name: 'otp' });
  const rec = textField({ label: 'Recovery-Code', autocomplete: 'off', hint: 'Format: xxxx-xxxx-xxxx-xxxx. Jeder Code ist nur einmal gültig.', max: 40, name: 'recovery' });
  const mfaBox = h('div', { class: 'stack', hidden: true }, banner('info', h('p', { text: 'Ihr Konto ist mit einer Zwei-Faktor-Anmeldung geschützt.' })), code.el, rec.el);
  rec.el.hidden = true;
  const toggle = button('Stattdessen Recovery-Code verwenden', { variant: 'ghost', sm: true, cls: 'linkbtn' });
  toggle.hidden = true;
  toggle.addEventListener('click', () => { useRecovery = !useRecovery; rec.el.hidden = !useRecovery; code.el.hidden = useRecovery; toggle.textContent = useRecovery ? 'Stattdessen Code aus der App verwenden' : 'Stattdessen Recovery-Code verwenden'; (useRecovery ? rec : code).input.focus(); });
  mfaBox.append(toggle);
  const f = form([email, pw], 'Anmelden', async () => {
    let bad = false;
    if (!MAIL.test(email.input.value.trim())) { email.setError('Bitte geben Sie Ihre E-Mail-Adresse an.'); bad = true; } else email.setError('');
    if (!pw.input.value && step === 'pw') { pw.setError('Bitte geben Sie Ihr Passwort ein.'); bad = true; } else pw.setError('');
    if (bad) { f.querySelector('[aria-invalid="true"]')?.focus(); return; }
    const body = { email: email.input.value.trim(), password: step === 'mfa' ? secret : pw.input.value };
    if (step === 'mfa') { if (useRecovery) body.recoveryCode = rec.input.value.trim(); else body.totp = code.input.value.replace(/\s/g, ''); if (!(body.recoveryCode || body.totp)) { (useRecovery ? rec : code).setError('Bitte geben Sie einen Code ein.'); (useRecovery ? rec : code).input.focus(); return; } }
    let r;
    try { r = await post('/auth/login', body, { quiet: true }); }
    catch (e) {
      if (e instanceof ApiError && e.status === 401 && e.code === 'mfa_erforderlich') { secret = pw.input.value; step = 'mfa'; pw.el.hidden = true; email.el.hidden = true; mfaBox.hidden = false; toggle.hidden = false; f.querySelector('button[type=submit]').textContent = 'Bestätigen'; code.input.focus(); return; }
      if (step === 'mfa' && e instanceof ApiError && e.status === 401) { (useRecovery ? rec : code).setError('Der Code ist nicht gültig oder bereits verwendet. Bitte prüfen Sie ihn und die Uhrzeit Ihres Geräts.'); (useRecovery ? rec : code).input.focus(); return; }
      throw e;
    }
    secret = ''; pw.input.value = '';
    state.me = { user: r.user, memberships: r.memberships, mfaRestricted: r.mfaRestricted };
    onDone(r);
  }, { extra: mfaBox });
  return layout('Anmelden', null, inviteHint(), f, h('p', { class: 'alt' }, h('a', { class: 'textlink', href: '#/forgot', text: 'Passwort vergessen?' })), h('p', { class: 'alt' }, 'Noch kein Konto? ', h('a', { href: '#/register', text: 'Konto anlegen' })));
}

/* ---------- Passwort vergessen / zurücksetzen ---------- */
export function forgot() {
  const email = textField({ label: 'E-Mail-Adresse', type: 'email', autocomplete: 'email' });
  const done = h('div', { 'aria-live': 'polite' });
  const f = form([email], 'Link zum Zurücksetzen senden', async () => {
    if (!MAIL.test(email.input.value.trim())) { email.setError('Bitte geben Sie eine gültige E-Mail-Adresse an.'); email.input.focus(); return; } email.setError('');
    const r = await post('/auth/forgot-password', { email: email.input.value.trim() });
    clear(done).append(banner('ok', h('p', { text: r.message || 'Wenn die Adresse bekannt ist, haben wir eine E-Mail gesendet.' })));
  });
  return layout('Passwort vergessen', 'Wir senden Ihnen einen Link zum Zurücksetzen. Er ist eine Stunde gültig.', f, done, h('p', { class: 'alt' }, h('a', { class: 'textlink', href: '#/login', text: 'Zur Anmeldung' })));
}
export function reset(token) {
  if (!token) return layout('Passwort zurücksetzen', null, banner('err', h('p', { text: 'Der Link ist unvollständig oder wurde bereits geöffnet. Bitte fordern Sie einen neuen Link an.' })), h('a', { class: 'tv-btn tv-btn--primary tv-btn--block', href: '#/forgot', text: 'Neuen Link anfordern' }));
  const pw = textField({ label: 'Neues Passwort', type: 'password', autocomplete: 'new-password', hint: pwHint });
  const pw2 = textField({ label: 'Neues Passwort wiederholen', type: 'password', autocomplete: 'new-password' });
  const f = form([pw, pw2], 'Passwort speichern', async () => {
    let bad = false;
    if (pw.input.value.length < 10) { pw.setError('Das Passwort braucht mindestens 10 Zeichen.'); bad = true; } else pw.setError('');
    if (pw2.input.value !== pw.input.value) { pw2.setError('Die Passwörter stimmen nicht überein.'); bad = true; } else pw2.setError('');
    if (bad) { f.querySelector('[aria-invalid="true"]').focus(); return; }
    try { await post('/auth/reset-password', { token, password: pw.input.value }, { quiet: true }); }
    catch (e) { if (e instanceof ApiError && e.status === 422 && e.details?.fields?.password) { pw.setError(pwMessage(e.details.fields.password)); pw.input.focus(); return; } throw e; }
    toast('Passwort geändert. Bitte melden Sie sich an.'); go('#/login');
  });
  return layout('Neues Passwort festlegen', 'Nach dem Speichern werden alle bestehenden Sitzungen beendet.', f);
}

/* ---------- Einladung annehmen (#/invite; Token liegt nur in sessionStorage) ---------- */
let inviteCall = null;
export function invite(onDone) {
  const box = h('div', { 'aria-live': 'polite' }, loading('Einladung wird geprüft …'));
  const page = layout('Einladung zu einem Team', null, box);
  const token = pendingInvite();
  const fin = (...kids) => { clear(box).append(...kids); box.querySelector('a.tv-btn, button')?.focus(); };
  (async () => {
    if (!token) { fin(banner('err', h('p', { text: 'Es liegt keine Einladung vor. Bitte öffnen Sie den Link aus der Einladungs-E-Mail erneut.' })), h('a', { class: 'tv-btn tv-btn--secondary tv-btn--block', href: '#/', text: 'Zur Übersicht' })); return; }
    try {
      const r = await (inviteCall ||= post('/me/invitations/accept', { token }, { quiet: true }).finally(() => { setTimeout(() => { inviteCall = null; }, 0); }));
      setPendingInvite('');
      fin(banner('ok', h('p', { text: `Sie sind dem Team beigetreten (Rolle: ${ROLE_LABEL[r.role] || r.role}).` })), button('Weiter zum Portal', { block: true, onclick: () => onDone(r) }));
    } catch (e) {
      const bad = e instanceof ApiError ? e : null;
      if (bad && bad.status === 401) { fin(banner('err', h('p', { text: 'Bitte melden Sie sich an, um die Einladung anzunehmen.' })), h('a', { class: 'tv-btn tv-btn--primary tv-btn--block', href: '#/login', text: 'Zur Anmeldung' })); return; }
      if (bad && bad.status === 403 && bad.code === 'email_unbestaetigt') { fin(banner('err', h('p', { text: 'Ihre E-Mail-Adresse ist noch nicht bestätigt. Bitte bestätigen Sie sie über den Link in Ihrer Bestätigungs-E-Mail und öffnen Sie danach den Einladungslink erneut.' })), h('a', { class: 'tv-btn tv-btn--secondary tv-btn--block', href: '#/check-email', text: 'Bestätigungs-E-Mail erneut anfordern' })); return; }
      if (bad && bad.status === 429) { fin(errorBox(e), h('a', { class: 'tv-btn tv-btn--secondary tv-btn--block', href: '#/', text: 'Zur Übersicht' })); return; }
      if (bad && (bad.status === 400 || bad.status === 409)) setPendingInvite('');
      fin(bad && bad.status === 409 ? banner('warn', h('p', { text: bad.message })) : errorBox(e), bad && bad.status === 400 && h('p', { class: 'muted', text: 'Prüfen Sie, ob Sie mit der Adresse angemeldet sind, an die die Einladung gesendet wurde, und ob der Link nicht älter als 7 Tage ist. Bei Bedarf bitten Sie um eine neue Einladung.' }), h('a', { class: 'tv-btn tv-btn--secondary tv-btn--block', href: '#/', text: 'Zur Übersicht' }));
    }
  })();
  return page;
}

/* ---------- Newsletter ---------- */
export function newsletter(kind, token) {
  const box = h('div', { 'aria-live': 'polite' }, loading());
  (async () => {
    if (!token) { clear(box).append(banner('err', h('p', { text: 'Der Link ist unvollständig.' }))); return; }
    try { await post(`/newsletter/${kind}`, { token }, { quiet: true }); clear(box).append(banner('ok', h('p', { text: kind === 'confirm' ? 'Danke, Ihre Anmeldung zu Produktinformationen ist bestätigt. Sie können sie jederzeit widerrufen.' : 'Sie erhalten keine Produktinformationen mehr von uns.' }))); }
    catch (e) { clear(box).append(e instanceof ApiError && e.status === 400 ? banner('err', h('p', { text: kind === 'confirm' ? 'Der Bestätigungslink ist ungültig oder abgelaufen. Sie können sich im Portal unter „Konto“ erneut anmelden.' : 'Der Abmeldelink ist ungültig oder unvollständig. Bitte verwenden Sie den Link aus der jeweils neuesten E-Mail.' })) : errorBox(e)); }
  })();
  return layout(kind === 'confirm' ? 'Anmeldung bestätigen' : 'Abmeldung', null, box, h('p', { class: 'alt' }, h('a', { href: '#/login', text: 'Zum Portal' })));
}

/* ---------- MFA-Einrichtung ---------- */
export function mfa(onDone, { embedded } = {}) {
  const root = h('div', { class: 'stack' }, loading('Einrichtung wird vorbereitet …'));
  const rerun = async () => {
    clear(root).append(loading('Einrichtung wird vorbereitet …'));
    let s;
    try { s = await post('/me/mfa/setup'); } catch (e) {
      if (e instanceof ApiError && e.code === 'mfa_bereits_aktiv') { clear(root).append(banner('ok', h('p', { text: 'Die Zwei-Faktor-Anmeldung ist bereits aktiv.' })), button('Weiter', { onclick: () => onDone() })); return; }
      clear(root).append(errorBox(e, rerun)); return;
    }
    const sec = h('code', { class: 'secret', text: s.secret.replace(/(.{4})/g, '$1 ').trim() });
    const uri = h('code', { class: 'secret secret--uri', text: s.otpauthUri });
    const cp = (txt, btn) => btn.addEventListener('click', async () => { const ok = await copyText(txt); toast(ok ? 'In die Zwischenablage kopiert.' : 'Kopieren nicht möglich. Bitte markieren Sie den Text manuell.', ok ? 'ok' : 'err'); });
    const b1 = button('Schlüssel kopieren', { variant: 'secondary', sm: true }); cp(s.secret, b1);
    const b2 = button('otpauth-Adresse kopieren', { variant: 'secondary', sm: true }); cp(s.otpauthUri, b2);
    const code = textField({ label: '6-stelliger Code aus der App', inputmode: 'numeric', autocomplete: 'one-time-code', max: 8, hint: 'Der Code wechselt alle 30 Sekunden.' });
    const f = form([code], 'Code bestätigen und aktivieren', async () => {
      const v = code.input.value.replace(/\s/g, ''); if (!/^\d{6}$/.test(v)) { code.setError('Bitte geben Sie den 6-stelligen Code ein.'); code.input.focus(); return; } code.setError('');
      let r; try { r = await post('/me/mfa/enable', { code: v }); } catch (e) { if (e instanceof ApiError && e.status === 422) { code.setError(errText(e)); code.input.focus(); return; } throw e; }
      showCodes(r.recoveryCodes);
    });
    clear(root).append(
      h('ol', { class: 'steps' },
        h('li', null, 'Öffnen Sie eine Authenticator-App (z. B. Google Authenticator, Microsoft Authenticator oder eine andere TOTP-fähige App).'),
        h('li', null, 'Wählen Sie dort „Schlüssel manuell eingeben“ und tragen Sie diesen Schlüssel ein (Typ: zeitbasiert, 6 Stellen, 30 Sekunden):')),
      sec, h('div', { class: 'row' }, b1),
      h('details', { class: 'more' }, h('summary', { text: 'Technische Angabe (otpauth-Adresse)' }), uri, h('div', { class: 'row' }, b2)),
      h('p', { class: 'muted', text: 'Wir zeigen aus Sicherheitsgründen keinen QR-Code an und nutzen dafür keinen externen Dienst.' }),
      h('ol', { class: 'steps', start: 3 }, h('li', null, 'Geben Sie den angezeigten Code ein:')), f);
  };
  function showCodes(codes) {
    const list = h('ul', { class: 'codes' }, codes.map((c) => h('li', null, h('code', { text: c }))));
    const cb = h('input', { type: 'checkbox', id: 'saved' });
    const next = button('Weiter', { disabled: true, onclick: () => { codes.length = 0; onDone(); } });
    cb.addEventListener('change', () => { next.disabled = !cb.checked; });
    const cpb = button('Alle Codes kopieren', { variant: 'secondary', sm: true, onclick: async () => { const ok = await copyText(codes.join('\n')); toast(ok ? 'Recovery-Codes kopiert.' : 'Kopieren nicht möglich. Bitte notieren Sie die Codes manuell.', ok ? 'ok' : 'err'); } });
    clear(root).append(banner('ok', h('p', { text: 'Die Zwei-Faktor-Anmeldung ist aktiv.' })),
      h('h2', { text: 'Ihre Recovery-Codes' }),
      h('p', { text: 'Mit diesen Codes können Sie sich anmelden, falls Sie keinen Zugriff auf Ihre Authenticator-App haben. Jeder Code funktioniert nur einmal. Wir zeigen sie Ihnen nur jetzt. Bewahren Sie sie sicher auf, z. B. in einem Passwortmanager.' }),
      list, h('div', { class: 'row' }, cpb), h('label', { class: 'choice tv-check', for: 'saved' }, cb, h('span', { text: 'Ich habe die Recovery-Codes gesichert.' })), next);
    root.querySelector('h2').setAttribute('tabindex', '-1'); root.querySelector('h2').focus();
  }
  rerun();
  if (embedded) return root;
  return layout('Zwei-Faktor-Anmeldung einrichten', 'Für Ihre Rolle ist die Zwei-Faktor-Anmeldung verpflichtend. Bis zur Einrichtung sind andere Bereiche des Portals gesperrt.', root,
    h('p', { class: 'alt' }, h('button', { class: 'linkbtn', type: 'button', onclick: async () => { try { await post('/auth/logout'); } catch { /* egal */ } state.me = null; go('#/login'); }, text: 'Abmelden' })));
}
