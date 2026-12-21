/* Hash-Router und Anwendungsrahmen des Kundenportals. */
import { runLeave, warmBot, errorBox, h, clear, state, hooks, get, ApiError, icon, logoMark, toast, dialog, confirmDialog, role, membership, selectTenant, syncTenant, can, pendingInvite, setPendingInvite, ROLE_LABEL } from './core.js';
import { team } from './team.js';
import * as auth from './auth.js';
import { assistantPage } from './assistant.js';
import * as pg from './pages.js';
import { einrichtung } from './onboarding.js';

const app = document.getElementById('app');
const NAV = [['#/', 'Übersicht', 'home'], ['#/einrichtung', 'Einrichtung', 'check'], ['#/assistant', 'Assistent', 'mic'], ['#/plan', 'Tarif', 'card'], ['#/account', 'Konto', 'user']];
const TAB_NAV = NAV.slice(0, 4);   // mobile Tableiste: vier Hauptbereiche + „Mehr“ (Telefonie, Anrufe, Team, Konto)
const moreItems = () => [['#/telephony', 'Telefonie', 'phone'], ['#/calls', 'Anrufe', 'list'], ...(can.manage ? [['#/team', 'Team', 'users']] : []), ['#/account', 'Konto', 'user']];
const sideExtra = () => [['#/telephony', 'Telefonie', 'phone'], ['#/calls', 'Anrufe', 'list'], ...(can.manage ? [['#/team', 'Team', 'users']] : [])];
const PUBLIC = new Set(['login', 'register', 'check-email', 'verify', 'forgot', 'reset', 'newsletter/confirm', 'newsletter/unsubscribe']);
const TOKENED = new Set(['verify', 'reset', 'newsletter/confirm', 'newsletter/unsubscribe']);
let lastHash = '', rendering = 0;
/* Telvo Assist (gemeinsamer Quelltext assist-*.js): nur angemeldet und ohne MFA-Einschränkung. Kontext = Route + sichtbarer Editor-Abschnitt (Whitelist-Bereich), nie Mandantendaten. */
let assist = null;
function assistArea() {
  const { path, query } = parse(location.hash); let sec = query.get('abschnitt') || '', route_ = path || 'dash';
  if (route_ === 'assistant') {
    const vis = (el) => { const r = el && el.getBoundingClientRect(); return !!r && r.bottom > 0 && r.top < window.innerHeight; };
    if (!(sec && vis(document.getElementById(`sec-${sec}`)))) {   // Deep-Link gilt, solange sichtbar; sonst kleinster Abschnitt an der Bildschirmoberkante
      let best = '', size = Infinity, below = '';
      for (const el of document.querySelectorAll('[id^="sec-"]')) { const r = el.getBoundingClientRect(); if (r.top <= 160 && r.bottom > 160 && r.height < size) { best = el.id.slice(4); size = r.height; } else if (r.top > 160 && !below && r.top < window.innerHeight) below = el.id.slice(4); }
      sec = best || below || sec;
    }
  }
  return window.TelvoAssist.core.areaFor(route_, /^[a-z]+$/.test(sec) ? sec : '');
}
/* Skripte/Stil von Telvo Assist werden erst nach der Anmeldung nachgeladen (Anmeldeseite lädt ~85 KB weniger; gleiche Origin, CSP script-src 'self'). async=false: Ausführung in Einfügereihenfolge. */
let assistLoad = null;
const loadAssist = () => assistLoad || (assistLoad = (() => {
  const add = (tag, attrs) => new Promise((res) => { const e = document.createElement(tag); Object.assign(e, attrs); if (tag === 'script') e.async = false; e.onload = () => res(true); e.onerror = () => res(false); document.head.append(e); });
  const files = ['assist-core.js', 'assist-widget.js']; if (document.querySelector('meta[name="telvo-assist-voice"]')) files.push('assist-voice.js');
  return Promise.all([add('link', { rel: 'stylesheet', href: 'assist-widget.css' }), ...files.map((src) => add('script', { src }))]);
})());
function assistSync(path) {
  const allowed = !!(state.me && !state.me.mfaRestricted && !PUBLIC.has(path) && path !== 'mfa' && path !== 'invite');
  if (allowed && !window.TelvoAssist?.mount) { loadAssist().then(() => { if (window.TelvoAssist?.mount) assistSync(parse(location.hash).path); }); return; }
  const ok = allowed && !!window.TelvoAssist?.mount;
  if (!ok) { if (assist) { assist.destroy(); assist = null; } return; }
  if (!assist) assist = window.TelvoAssist.mount({ mode: 'portal', demo: window.TELVO_PORTAL.demo === true, wakeTries: window.TELVO_PORTAL.demo === true ? 12 : 0, apiBase: window.TELVO_PORTAL.api, getContext: () => ({ area: assistArea(), tenantId: state.tenantId }), isDirty: () => state.dirty, onUnauthorized: () => hooks.onSessionLost() });
  else assist.refresh();
}
/* Übernahme eines Assist-Vorschlags: Editor neu laden, damit Entwurf/Revision konsistent sind (keine eigene Schreiblogik). */
window.addEventListener('telvo:assist-applied', () => {   // `dirty` wird hier NIE zurückgesetzt: ungespeicherte Eingaben bleiben erhalten (route() würde sie verwerfen)
  state.assistants = null;
  if (parse(location.hash).path !== 'assistant') return;
  if (state.dirty) { toast('Vorschlag als Entwurf übernommen. Der Editor wurde nicht neu geladen, weil Sie ungespeicherte Änderungen haben – bitte speichern Sie oder laden Sie die Seite neu.', 'err'); return; }
  route();
});

const parse = (hash) => { const m = /^#\/?([^?]*)(?:\?(.*))?$/.exec(hash || '') || ['', '', '']; return { path: m[1].replace(/\/$/, ''), query: new URLSearchParams(m[2] || '') }; };
export async function refreshMe() {
  try { state.me = await get('/me', { quiet: true }); syncTenant(); } catch (e) { if (e instanceof ApiError && e.status === 401) state.me = null; else throw e; }
  return state.me;
}
const afterAuth = () => state.returnTo || (pendingInvite() ? '#/invite' : '#/');
const navigate = (hash) => { if (location.hash === hash) route(); else location.hash = hash; };

hooks.onSessionLost = () => {
  if (!state.me) return; state.me = null;
  const p = parse(location.hash).path; if (!PUBLIC.has(p)) state.returnTo = location.hash; state.dirty = false;
  toast('Ihre Sitzung ist abgelaufen. Bitte melden Sie sich erneut an.', 'err'); navigate('#/login');
};
hooks.onMfaRequired = () => { if (state.me) state.me.mfaRestricted = true; navigate('#/mfa'); };

/** „Mehr“-Eintrag der Tableiste: öffnet ein modales Blatt (natives <dialog>: Fokusfalle, Escape) mit den weiteren Bereichen. */
function moreButton(current) {
  const items = moreItems(), active = items.some(([href]) => href === current);
  const b = h('button', { type: 'button', class: 'tab tv-tabbar__item', 'aria-haspopup': 'dialog', 'aria-current': active ? 'page' : false }, icon('more'), h('span', { text: 'Mehr' }));
  b.addEventListener('click', () => {
    const d = h('dialog', { class: 'sheet tv-dialog tv-dialog--sheet', 'aria-labelledby': 'more-t' }); const done = () => { d.close(); d.remove(); };
    const close = h('button', { type: 'button', class: 'tv-btn tv-btn--ghost tv-btn--sm', text: 'Schließen', onclick: () => { done(); b.focus({ preventScroll: true }); } });
    d.append(h('div', { class: 'sheet__h' }, h('h2', { id: 'more-t', text: 'Weitere Bereiche' }), close),
      h('ul', null, items.map(([href, label, ic]) => h('li', null, h('a', { href, class: 'tv-row', 'aria-current': href === current ? 'page' : false, onclick: () => done() }, icon(ic), h('span', { text: label })))),
        h('li', null, h('button', { type: 'button', class: 'sheet__b tv-row', onclick: () => { done(); pg.logout(); } }, icon('out'), h('span', { text: 'Abmelden' })))));
    d.addEventListener('cancel', (e) => { e.preventDefault(); done(); b.focus({ preventScroll: true }); });
    d.addEventListener('click', (e) => { if (e.target === d) done(); });
    document.body.append(d); d.showModal(); d.querySelector('a')?.focus();
  });
  return b;
}

const initials = (n) => String(n || '?').trim().split(/\s+/).slice(0, 2).map((x) => x[0]).join('').toUpperCase();
function shell(content, current) {
  const link = (cls) => ([href, label, ic]) => h('a', { href, class: cls, 'aria-current': href === current ? 'page' : false }, icon(ic), h('span', { text: label }));
  const m = state.me, ms = membership();
  const sw = (cls) => {
    if (m.memberships.length < 2) return null;
    const sel = h('select', { class: cls, 'aria-label': 'Mandant wechseln' }, m.memberships.map((x) => h('option', { value: x.tenantId, text: `${x.name} (${ROLE_LABEL[x.role] || x.role})` })));
    sel.value = ms?.tenantId || '';
    sel.addEventListener('change', async () => {
      if (state.dirty && !(await confirmDialog('Mandant wechseln?', 'Ungespeicherte Änderungen gehen verloren.', 'Wechseln'))) { sel.value = ms?.tenantId || ''; return; }
      state.dirty = false; selectTenant(sel.value); toast(`Mandant gewechselt: ${m.memberships.find((x) => x.tenantId === sel.value)?.name || ''}`); route();
    });
    return sel;
  };
  const brand = (extra = '') => h('a', { class: `brand ${extra}`, href: '#/', 'aria-label': 'Telvo Übersicht' }, logoMark(), h('span', { text: 'Telvo' }));
  return h('div', { class: 'shell tv-app' },
    h('header', { class: 'topbar' }, brand(), sw('tenantsel tv-select tv-input--sm') || h('span', { class: 'topbar__who', text: ms?.name || '' })),
    h('nav', { class: 'side tv-sidebar', 'aria-label': 'Hauptnavigation' }, brand('brand--side'),
      h('ul', { class: 'tv-sidenav' }, [...NAV, ...sideExtra()].map((n) => h('li', null, link('navlink tv-sidenav__item')(n)))),
      h('div', { class: 'side__who' }, sw('tenantsel tv-select tv-input--sm'),
        h('div', { class: 'side__user' }, h('span', { class: 'tv-avatar tv-avatar--sm', 'aria-hidden': 'true', text: initials(m.user.name || m.user.email) }),
          h('div', { class: 'side__id' }, h('p', { class: 'side__name', text: m.user.name || m.user.email }), h('p', { class: 'muted', text: `${ms?.name || ''} · ${ROLE_LABEL[role()] || ''}` }))),
        h('button', { class: 'linkbtn side__out', type: 'button', onclick: pg.logout }, icon('out'), h('span', { text: 'Abmelden' })))),
    content,
    h('nav', { class: 'tabs tv-tabbar', 'aria-label': 'Hauptnavigation' }, [...TAB_NAV.map(link('tab tv-tabbar__item')), moreButton(current)]));
}

async function route() {
  const my = ++rendering; warmBot(); runLeave();
  let { path, query } = parse(location.hash);
  if (path === '') path = 'dash';
  let token = '', handover = '';
  if (path === 'register' && query.has('handover')) { handover = query.get('handover') || ''; auth.keepHandover(handover); history.replaceState(null, '', `${location.pathname}${location.search}#/register`); }   // Übergabe-Token sofort aus der URL
  if (path === 'invite' && query.has('token')) { setPendingInvite(query.get('token') || ''); history.replaceState(null, '', `${location.pathname}${location.search}#/invite`); }   // Einladungs-Token sofort aus der URL, nur sessionStorage
  if (TOKENED.has(path)) { token = query.get('token') || ''; if (query.has('token')) history.replaceState(null, '', `${location.pathname}${location.search}#/${path}`); }   // Token sofort aus der URL entfernen
  if (state.me === undefined || (state.me === null && !PUBLIC.has(path))) { if (state.me === undefined) await refreshMe().catch(() => { state.me = null; }); }
  if (my !== rendering) return;
  const me = state.me; let node, current = '', pub = PUBLIC.has(path);
  if (pub && me && ['login', 'register'].includes(path)) return navigate(me.mfaRestricted ? '#/mfa' : '#/');
  if (!pub) {
    if (!me) { state.returnTo = location.hash && location.hash !== '#/login' ? location.hash : ''; return navigate('#/login'); }
    if (me.mfaRestricted && path !== 'mfa') return navigate('#/mfa');
  }
  switch (path) {
    case 'login': node = auth.login(async (r) => { syncTenant(); const to = r.mfaRestricted ? '#/mfa' : afterAuth(); state.returnTo = ''; navigate(to); }); break;
    case 'register': node = auth.register(handover); break;
    case 'check-email': node = auth.checkEmail(); break;
    case 'verify': node = auth.verify(token); break;
    case 'forgot': node = auth.forgot(); break;
    case 'reset': node = auth.reset(token); break;
    case 'newsletter/confirm': node = auth.newsletter('confirm', token); break;
    case 'newsletter/unsubscribe': node = auth.newsletter('unsubscribe', token); break;
    case 'mfa': node = auth.mfa(async () => { await refreshMe(); navigate(afterAuth()); }); break;
    case 'invite': node = auth.invite(async (r) => { await refreshMe(); if (r?.tenantId) selectTenant(r.tenantId); navigate('#/'); }, () => route()); break;
    case 'einrichtung': node = shell(einrichtung(), (current = '#/einrichtung')); break;
    case 'dash': node = shell(pg.dashboard(), (current = '#/')); break;
    case 'assistant': node = shell(assistantPage(), (current = '#/assistant')); break;
    case 'telephony': node = shell(pg.telephony(), (current = '#/telephony')); break;
    case 'plan': node = shell(pg.plan(), (current = '#/plan')); break;
    case 'account': node = shell(pg.account(refreshMe, () => route()), (current = '#/account')); break;
    case 'team': node = shell(team(refreshMe, navigate), (current = '#/team')); break;
    case 'calls': node = shell(pg.calls(), (current = '#/calls')); break;
    default: node = shell(h('main', { class: 'page tv-main', id: 'main', tabindex: '-1' }, h('h1', { text: 'Seite nicht gefunden' }), h('p', null, h('a', { href: '#/', text: 'Zur Übersicht' }))), '');
  }
  if (my !== rendering) return;
  state.dirty = false; lastHash = location.hash;
  clear(app).append(node); app.removeAttribute('aria-busy'); assistSync(path);
  const main = document.getElementById('main'); document.title = `${main?.querySelector('h1')?.textContent || 'Telvo'} – Telvo Kundenportal`;
  window.scrollTo(0, 0); main?.focus({ preventScroll: true });
}

/* Ungespeicherte Änderungen: beim Wechsel nachfragen, beim Schließen warnen */
window.addEventListener('hashchange', async () => {
  if (state.dirty && parse(location.hash).path !== parse(lastHash).path) {
    const target = location.hash; history.replaceState(null, '', location.pathname + location.search + lastHash);
    const r = await dialog({ title: 'Ungespeicherte Änderungen', body: h('p', { text: 'Sie haben Änderungen an Ihrem Assistenten nicht gespeichert. Wenn Sie die Seite verlassen, gehen sie verloren.' }), actions: [{ label: 'Hier bleiben', value: false, cls: 'tv-btn--primary' }, { label: 'Verwerfen und wechseln', value: true }] });
    if (r) { state.dirty = false; location.hash = target; }
    return;
  }
  route();
});
window.addEventListener('beforeunload', (e) => { if (state.dirty) { e.preventDefault(); e.returnValue = ''; } });
document.querySelector('.skip').addEventListener('click', (e) => { e.preventDefault(); document.getElementById('main')?.focus(); });

(async () => {
  if (!window.TELVO_PORTAL?.api || !window.TelvoModel) { clear(app).append(h('p', { class: 'boot', text: 'Das Portal ist nicht korrekt konfiguriert (config.js oder telvo-model.js fehlt).' })); return; }
  state.me = undefined;
  const boot = async () => {
    try { await refreshMe(); } catch (e) {
      /* Server nicht erreichbar: nicht stillschweigend die Anmeldeseite zeigen (die Sitzung kann gültig sein), sondern Meldung mit „Erneut versuchen“. */
      state.me = undefined; clear(app).append(h('main', { class: 'auth', id: 'main', tabindex: '-1' }, h('section', { class: 'card auth__card' }, h('h1', { text: 'Das Portal ist gerade nicht erreichbar' }), errorBox(e, boot))));
      app.removeAttribute('aria-busy'); document.getElementById('main')?.focus({ preventScroll: true }); return;
    }
    route();
  };
  await boot();
})();
