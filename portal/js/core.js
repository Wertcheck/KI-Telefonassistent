/* Kern: DOM-Helfer (nur textContent, nie innerHTML), API-Client, Zustand, Dialoge, Formularfelder. */
import { ICONS } from './icons.js';
export const cfg = window.TELVO_PORTAL || {};
const API = String(cfg.api || '').replace(/\/$/, '');

/* ---------- Demo / Bearer-Sitzung ----------
   Produktion: Cookie-Sitzung (SameSite=Lax, gleiche registrierbare Domain für Portal und API). Demo-Vorschau (config.js: demo/bearer): Portal (github.io) und API (onrender.com) sind cross-site,
   Drittanbieter-Cookies werden von Safari/Firefox/Chrome zunehmend blockiert → Bearer-Geräte-Sitzung (POST /auth/device/login: kurzlebiges Zugriffs-Token + rotierendes Refresh-Token,
   nur in sessionStorage dieses Tabs; kein Cookie, daher kein CSRF-Vektor). Ein fetch-Wrapper hängt das Token an alle Anfragen an die API-URL (auch Assist/Sprache) und erneuert es bei 401 einmal. */
export const demo = cfg.demo === true;
const bearer = cfg.bearer === true;
const BKEY = 'telvo-bearer';
let tok = null; try { tok = JSON.parse(sessionStorage.getItem(BKEY) || 'null'); } catch { tok = null; }
const setTok = (t) => { tok = t; try { if (t) sessionStorage.setItem(BKEY, JSON.stringify(t)); else sessionStorage.removeItem(BKEY); } catch { /* ignorieren */ } };
const deviceId = () => { try { let d = localStorage.getItem('telvo-device'); if (!d) { d = 'web-' + Array.from(crypto.getRandomValues(new Uint8Array(12)), (b) => b.toString(16).padStart(2, '0')).join(''); localStorage.setItem('telvo-device', d); } return d; } catch { return 'web-unbekannt'; } };
let refreshing = null;
const nativeFetch = window.fetch.bind(window);
async function refreshTok(api) {
  if (!tok?.rt) return false;
  refreshing ||= (async () => {
    try {
      const r = await nativeFetch(api + '/auth/token/refresh', { method: 'POST', credentials: 'omit', cache: 'no-store', headers: { 'content-type': 'application/json', accept: 'application/json' }, body: JSON.stringify({ refreshToken: tok.rt }) });
      if (!r.ok) { setTok(null); return false; }
      const j = await r.json(); setTok({ at: j.accessToken, rt: j.refreshToken }); return true;
    } catch { return false; } finally { setTimeout(() => { refreshing = null; }, 0); }
  })();
  return refreshing;
}
/* Kaltstart des Gratis-Hostings: Hinweis oben einblenden, solange wir auf das Backend warten. */
let wakeEl = null;
export function showWaking(on) {
  if (on && !wakeEl) { wakeEl = document.createElement('div'); wakeEl.className = 'demo-wake'; wakeEl.setAttribute('role', 'status'); wakeEl.textContent = 'Das Demo-Backend wird gestartet (Gratis-Hosting, bis zu einer Minute) – bitte einen Moment Geduld …'; document.body.prepend(wakeEl); }
  if (!on && wakeEl) { wakeEl.remove(); wakeEl = null; }
}
const COLD = new Set([502, 503, 504]);
async function coldFetch(url, init) {
  for (let i = 0; ; i++) {
    let res = null, err = null;
    try { res = await nativeFetch(url, init); } catch (e) { err = e; }
    /* Kalt = Netzfehler (Gateway ohne CORS-Header) oder Gateway-5xx ohne unseren Versions-Header; echte 503 der API (ausgelastet …) tragen ihn und werden nicht wiederholt. */
    const cold = !res || (COLD.has(res.status) && !res.headers.get('x-telvo-api-version'));
    if (!cold) { showWaking(false); return res; }
    if (!demo || i >= 12 || (init.signal && init.signal.aborted)) { showWaking(false); if (err) throw err; return res; }
    showWaking(true); await new Promise((r) => setTimeout(r, 5000));
  }
}
if (cfg.api && (bearer || demo)) {
  const base = String(cfg.api).replace(/\/$/, '');
  window.fetch = async (input, init = {}) => {
    const url = typeof input === 'string' ? input : (input && input.url) || '';
    if (!url.startsWith(base)) return nativeFetch(input, init);
    const withAuth = () => { if (!bearer) return init; const hd = new Headers(init.headers || {}); if (tok?.at && !hd.has('authorization')) hd.set('authorization', 'Bearer ' + tok.at); return { ...init, credentials: 'omit', headers: hd }; };
    let res = await coldFetch(input, withAuth());
    if (bearer && res.status === 401 && tok?.rt && !/\/auth\/(device\/login|token\/refresh|login)/.test(url) && await refreshTok(base)) res = await coldFetch(input, withAuth());
    return res;
  };
}
if (demo) {
  const addBanner = () => { const b = document.createElement('div'); b.className = 'demo-banner'; b.setAttribute('role', 'note'); b.innerHTML = ''; const s = document.createElement('strong'); s.textContent = 'Demo'; b.append(s, ' – simulierte Anbieter (keine echten Zahlungen, Anrufe oder Rufnummern). Bitte keine echten Daten eingeben; Testkonten werden nach wenigen Tagen gelöscht.'); document.body.prepend(b); };
  if (document.body) addBanner(); else document.addEventListener('DOMContentLoaded', addBanner);
}

/* ---------- DOM ---------- */
/* append() ignoriert false/null/undefined (sonst würde „false“ als Text erscheinen). */
{ const orig = Element.prototype.append; Element.prototype.append = function (...k) { return orig.apply(this, k.flat(Infinity).filter((x) => x != null && x !== false)); }; }
const SVG = 'http://www.w3.org/2000/svg';
export function h(tag, attrs, ...kids) {
  const el = document.createElement(tag);
  if (attrs) for (const [k, v] of Object.entries(attrs)) {
    if (v === false || v == null) continue;
    if (k === 'class') el.className = v;
    else if (k.startsWith('on') && typeof v === 'function') el.addEventListener(k.slice(2).toLowerCase(), v);
    else if (k === 'text') el.textContent = v;
    else if (k in el && k !== 'list' && k !== 'form' && typeof v !== 'object' && !k.includes('-')) { try { el[k] = v; } catch { el.setAttribute(k, v); } }
    else el.setAttribute(k, v === true ? '' : String(v));
  }
  add(el, kids); return el;
}
export function add(el, kids) {
  for (const k of kids.flat(Infinity)) { if (k == null || k === false) continue; el.append(k instanceof Node ? k : document.createTextNode(String(k))); }
  return el;
}
export const clear = (el) => { while (el.firstChild) el.firstChild.remove(); return el; };
/* Icons: gemeinsamer Satz (src/components/icons.mjs → dist/portal/js/icons.js). Die Markup-Strings sind feste Konstanten; sie werden einmal per DOMParser (kein innerHTML, CSP-konform) geparst und geklont. */
const ICON_CACHE = new Map();
function iconNodes(name) {
  if (!ICON_CACHE.has(name)) {
    const doc = new DOMParser().parseFromString('<svg xmlns="' + SVG + '">' + (ICONS[name] || '') + '</svg>', 'image/svg+xml');
    ICON_CACHE.set(name, doc.documentElement.localName === 'svg' ? Array.from(doc.documentElement.childNodes) : []);
  }
  return ICON_CACHE.get(name);
}
export function icon(name) {
  const s = document.createElementNS(SVG, 'svg');
  for (const [k, v] of Object.entries({ viewBox: '0 0 24 24', 'aria-hidden': 'true', focusable: 'false', class: 'icon', fill: 'none', stroke: 'currentColor', 'stroke-width': '1.75', 'stroke-linecap': 'round', 'stroke-linejoin': 'round' })) s.setAttribute(k, v);
  for (const n of iconNodes(name)) s.append(document.importNode(n, true));
  return s;
}
export function logoMark() {
  const s = document.createElementNS(SVG, 'svg'); s.setAttribute('viewBox', '0 0 40 40'); s.setAttribute('width', '30'); s.setAttribute('height', '30'); s.setAttribute('aria-hidden', 'true');
  [['M20 2h8a10 10 0 0 1 10 10v8H20z', 'logo-b'], ['M2 20V12A10 10 0 0 1 12 2h8v18z', 'logo-a'], ['M20 20h18v8a10 10 0 0 1-10 10h-8z', 'logo-a'], ['M2 20h18v18h-8A10 10 0 0 1 2 28z', 'logo-b']].forEach(([d, c]) => { const p = document.createElementNS(SVG, 'path'); p.setAttribute('d', d); p.setAttribute('class', c); s.append(p); });
  return s;
}
let uid = 0; export const nextId = (p = 'f') => `${p}${++uid}`;

/* ---------- Formatierung ---------- */
export const eur = (cents) => { const v = cents / 100; return v.toLocaleString('de-DE', { style: 'currency', currency: 'EUR', minimumFractionDigits: Number.isInteger(v) ? 0 : 2 }); };
const dtf = new Intl.DateTimeFormat('de-DE', { dateStyle: 'medium', timeStyle: 'short' });
export const dt = (v) => { const d = v ? new Date(v) : null; return d && !isNaN(d) ? dtf.format(d) : '–'; };
/** Dauer in Sekunden → „2 Min. 05 Sek.“ bzw. „45 Sek.“; null (läuft noch/unbekannt) → „–“. */
export const durText = (s) => { if (s == null || !Number.isFinite(Number(s))) return '–'; s = Math.max(0, Math.round(Number(s))); return s < 60 ? `${s} Sek.` : `${Math.floor(s / 60)} Min. ${String(s % 60).padStart(2, '0')} Sek.`; };
export const waitText = (s) => { s = Math.max(1, Math.round(Number(s) || 0)); return s < 90 ? `${s} Sekunden` : `${Math.ceil(s / 60)} Minuten`; };

/* ---------- Zustand ---------- */
export const state = { me: null, assistants: null, dirty: false, returnTo: '', tenantId: '' };
export const hooks = { onSessionLost: () => {}, onMfaRequired: () => {} };
/* Aktiver Mandant: gewählte Mitgliedschaft (Mandanten-Umschalter), sonst die erste. Nur die Mandanten-ID liegt in sessionStorage. */
const TKEY = 'telvo-mandant';
export const membership = () => { const ms = state.me?.memberships || []; return ms.find((x) => x.tenantId === state.tenantId) || ms[0] || null; };
export function selectTenant(id) { state.tenantId = id || ''; state.assistants = null; try { if (id) sessionStorage.setItem(TKEY, id); else sessionStorage.removeItem(TKEY); } catch { /* ignorieren */ } }
/** Nach /me: gemerkte Auswahl nur übernehmen, wenn sie noch eine Mitgliedschaft ist. */
export function syncTenant() {
  let id = state.tenantId; if (!id) { try { id = sessionStorage.getItem(TKEY) || ''; } catch { id = ''; } }
  const ms = state.me?.memberships || []; state.tenantId = ms.some((x) => x.tenantId === id) ? id : (ms[0]?.tenantId || '');
}
export const role = () => membership()?.role || '';
/* Spiegelt die Rollenmatrix des Servers (ROLES in server/api.mjs); maßgeblich ist immer die Prüfung im Server. */
export const can = {
  get edit() { return ['owner', 'admin', 'editor'].includes(role()); },
  get manage() { return ['owner', 'admin'].includes(role()); },
  get billing() { return ['owner', 'billing'].includes(role()); },
  get billingRead() { return ['owner', 'admin', 'billing'].includes(role()); },
};
export const PENDING_INVITE = 'telvo-einladung';   // Einladungs-Token (sessionStorage) bis zur Annahme
export const pendingInvite = () => { try { return sessionStorage.getItem(PENDING_INVITE) || ''; } catch { return ''; } };
export const setPendingInvite = (t) => { try { if (t) sessionStorage.setItem(PENDING_INVITE, t); else sessionStorage.removeItem(PENDING_INVITE); } catch { /* ignorieren */ } };
/** Tarifname zur Server-ID (nie die rohe ID anzeigen). */
export const PLAN_NAME = { starter: 'Starter', business: 'Business', enterprise: 'Enterprise' };
export const planName = (id) => PLAN_NAME[id] || (id ? String(id).charAt(0).toUpperCase() + String(id).slice(1) : '');
export const ROLE_LABEL = { owner: 'Inhaber', admin: 'Administrator', editor: 'Bearbeiter', viewer: 'Leser', billing: 'Abrechnung' };

/* ---------- API ---------- */
export class ApiError extends Error {
  constructor(status, code, message, details) { super(message); this.status = status; this.code = code; this.details = details; }
}
/* Bot-Schutz: Token für öffentliche Formulare wird beim Laden geholt (Server verlangt ≥ 2 s Bearbeitungszeit; ist der Schutz aus, liefert der Server mode ''). */
const BOT_PATHS = new Set(['/auth/register', '/auth/forgot-password', '/auth/resend-verification', '/newsletter/subscribe']);
let botP = null;
export function warmBot() { if (!botP || Date.now() - botP.at > 3600e3) { const at = Date.now(); botP = { at, p: fetch(API + '/botcheck', { cache: 'no-store' }).then((r) => (r.ok ? r.json() : null)).catch(() => null) }; } return botP; }
async function botFields() {
  const b = warmBot(); const j = await b.p; if (!j || !j.mode) return {};
  const wait = b.at + (j.minDelayMs || 2000) + 150 - Date.now(); if (wait > 0) await new Promise((r) => setTimeout(r, wait));
  return { bt: j.token, website: '' };
}
/** Meldung für Kunden: nur Servertexte (deutsch) oder ein neutraler Satz, nie Rohtexte von Browser-/Skriptfehlern. */
export const errText = (e) => (e instanceof ApiError ? e.message : 'Das hat leider nicht geklappt. Bitte versuchen Sie es erneut.');
/* Meldungen, falls der Server keine (deutsche) Meldung liefert, z. B. bei Fehlern eines vorgeschalteten Servers. Nie Statuscodes oder Rohtexte zeigen. */
const FALLBACK = { 401: 'Bitte melden Sie sich an.', 403: 'Dafür fehlt Ihnen die Berechtigung.', 404: 'Das wurde nicht gefunden.', 413: 'Die Datei ist zu groß.', 429: 'Zu viele Anfragen.', 502: 'Der Dienst ist gerade nicht erreichbar. Bitte versuchen Sie es gleich erneut.', 503: 'Der Dienst ist gerade ausgelastet. Bitte versuchen Sie es gleich erneut.', 504: 'Der Dienst antwortet nicht. Bitte versuchen Sie es gleich erneut.', default: 'Das hat leider nicht geklappt. Bitte versuchen Sie es erneut.' };
const busyMsg = (data, res) => `Gerade viel los. Bitte versuchen Sie es in etwa ${waitText(data?.details?.retryAfterSec ?? res.headers.get('retry-after') ?? 5)} erneut.`;
export async function api(method, path, { body, headers, quiet } = {}) {
  if (body !== undefined && BOT_PATHS.has(path)) body = { ...body, ...(await botFields()) };
  const wasLogin = bearer && path === '/auth/login', wasLogout = bearer && path === '/auth/logout';
  if (wasLogin) { path = '/auth/device/login'; body = { ...body, device: { name: 'Kundenportal (Demo)', platform: 'web', appVersion: 'demo', deviceId: deviceId() } }; }
  if (wasLogout) path = '/auth/device/logout';
  let res;
  try {
    res = await fetch(API + path, { method, credentials: 'include', cache: 'no-store',
      headers: { accept: 'application/json', ...(state.me && state.tenantId ? { 'x-tenant-id': state.tenantId } : {}), ...(body !== undefined ? { 'content-type': 'application/json' } : {}), ...headers },
      body: body !== undefined ? JSON.stringify(body) : undefined });
  } catch { throw new ApiError(0, 'netzwerk', 'Der Server ist nicht erreichbar. Bitte prüfen Sie Ihre Verbindung und versuchen Sie es erneut.'); }
  const txt = await res.text(); let data = null; try { data = txt ? JSON.parse(txt) : null; } catch { /* kein JSON */ }
  if (wasLogout) setTok(null);
  if (wasLogin && res.ok && data?.accessToken) { setTok({ at: data.accessToken, rt: data.refreshToken }); data = { user: data.user, memberships: data.memberships, mfaRestricted: data.mfaRestricted, expiresAt: data.expiresAt }; }
  if (!res.ok) {
    const e = new ApiError(res.status, data?.error || 'fehler', data?.message || FALLBACK[res.status] || FALLBACK.default, data?.details);
    if (res.status === 503 && data?.error === 'ausgelastet') e.message = busyMsg(data, res);
    if (res.status === 429) e.message = `${data?.message || 'Zu viele Anfragen.'} Bitte warten Sie etwa ${waitText(data?.details?.retryAfterSec ?? res.headers.get('retry-after'))}.`;
    if (!quiet && res.status === 401 && e.code === 'nicht_angemeldet') hooks.onSessionLost();
    if (!quiet && res.status === 403 && e.code === 'mfa_einrichtung_erforderlich') hooks.onMfaRequired();
    throw e;
  }
  return { data, headers: res.headers };
}
/** Datei-Upload: roher Body (application/octet-stream), Dateiname als Query-Parameter. Der Server entscheidet über Typ und Größe. */
export async function upload(path, file) {
  let res;
  try { res = await fetch(API + path, { method: 'POST', credentials: 'include', cache: 'no-store', headers: { accept: 'application/json', 'content-type': 'application/octet-stream', ...(state.me && state.tenantId ? { 'x-tenant-id': state.tenantId } : {}) }, body: file }); }
  catch { throw new ApiError(0, 'netzwerk', 'Der Server ist nicht erreichbar. Bitte prüfen Sie Ihre Verbindung und versuchen Sie es erneut.'); }
  const txt = await res.text(); let data = null; try { data = txt ? JSON.parse(txt) : null; } catch { /* kein JSON */ }
  if (!res.ok) { if (res.status === 401 && data?.error === 'nicht_angemeldet') hooks.onSessionLost(); const ae = new ApiError(res.status, data?.error || 'fehler', data?.message || FALLBACK[res.status] || FALLBACK.default, data?.details); if (res.status === 503 && data?.error === 'ausgelastet') ae.message = busyMsg(data, res); throw ae; }
  return data;
}
/** Aufräum-Funktionen der aktuellen Seite (Polling-Timer u. Ä.); der Router ruft sie vor jedem Seitenwechsel auf. */
const leaveFns = [];
export const onLeave = (fn) => { leaveFns.push(fn); };
export const runLeave = () => { while (leaveFns.length) { try { leaveFns.pop()(); } catch { /* ignorieren */ } } };
export const get = async (p, o) => (await api('GET', p, o)).data;
export const post = async (p, body = {}, o) => (await api('POST', p, { body, ...o })).data;

/* ---------- Meldungen ---------- */
export function toast(text, kind = 'ok') {
  const box = document.getElementById('toasts'); const t = h('p', { class: `tv-toast${kind === 'err' ? ' tv-toast--error' : ''}`, role: kind === 'err' ? 'alert' : null }, icon(kind === 'err' ? 'alert' : 'check-circle'), h('span', { text }));
  box.append(t); setTimeout(() => t.remove(), kind === 'err' ? 9000 : 5000);
}
/* Hinweis: ok | info | warn | err → tv-alert (getönt, ohne Rahmen; Fehler als role=alert) */
const ALERT = { ok: ['success', 'check-circle'], info: ['', 'info'], warn: ['warning', 'alert'], err: ['error', 'alert'] };
export function banner(kind, ...kids) { const [tone, ic] = ALERT[kind] || ALERT.info; return h('div', { class: `tv-alert${tone ? ' tv-alert--' + tone : ''}`, role: kind === 'err' ? 'alert' : 'note' }, icon(ic), h('div', { class: 'tv-alert__body' }, ...kids)); }
export function errorBox(e, retry) {
  const msg = e instanceof ApiError ? e.message : 'Es ist ein unerwarteter Fehler aufgetreten. Bitte versuchen Sie es erneut.';
  return h('div', { class: 'tv-alert tv-alert--error', role: 'alert' }, icon('alert'), h('div', { class: 'tv-alert__body' }, h('p', { text: msg }), retry && h('button', { class: 'tv-btn tv-btn--secondary tv-btn--sm', type: 'button', onclick: retry, text: 'Erneut versuchen' })));
}
/** Statusmarke (tv-badge). Tonwerte: ok | done | bad | blocked | current | todo | optional | ''. Die Klasse pill--<ton> bleibt als Hook für Tests. */
const TONE = { ok: 'success', done: 'success', bad: 'error', blocked: 'warning', current: 'info' };
export const pillCls = (k = '') => `pill${k ? ` pill--${k}` : ''} tv-badge${TONE[k] ? ` tv-badge--${TONE[k]}` : ''}`;
export const skeleton = (lines = 3) => h('div', { class: 'skel', 'aria-hidden': 'true' }, Array.from({ length: lines }, (_, i) => h('div', { class: `tv-skeleton skel__l${i === lines - 1 ? ' skel__l--short' : ''}` })));
export const loading = (text = 'Wird geladen …') => h('div', { class: 'loading', role: 'status' }, h('span', { class: 'sr', text }), skeleton());

/* ---------- Dialog (natives <dialog>: Fokusfalle + Escape) ---------- */
export function dialog({ title, body, actions }) {
  return new Promise((resolve) => {
    const d = h('dialog', { class: 'tv-dialog tv-dialog--sheet', 'aria-labelledby': 'dlg-t' }); const opener = document.activeElement;
    const close = (v) => { d.close(); d.remove(); if (opener?.isConnected && opener !== document.body) opener.focus({ preventScroll: true }); resolve(v); };
    const acts = actions.map((a) => h('button', { type: 'button', class: `tv-btn ${(a.cls || 'btn--secondary').replace(/(^|\s)btn--/g, '$1tv-btn--')} tv-btn--sm`, onclick: () => close(a.value), text: a.label }));
    d.append(h('div', { class: 'tv-dialog__head' }, h('h2', { id: 'dlg-t', class: 'tv-dialog__title', text: title })), h('div', { class: 'tv-dialog__body' }, body), h('div', { class: 'tv-dialog__actions' }, acts));
    d.addEventListener('cancel', (e) => { e.preventDefault(); close(undefined); });
    document.body.append(d); d.showModal();
    (d.querySelector('[data-autofocus]') || acts[acts.length - 1]).focus();
  });
}
export const confirmDialog = (title, text, label, danger = false) => dialog({ title, body: h('p', { text }), actions: [{ label: 'Abbrechen', value: false }, { label, value: true, cls: danger ? 'btn--danger' : 'btn--primary' }] });

/* ---------- Formularfelder: Beschriftung, Hinweis, Fehler (aria-describedby, aria-live) ---------- */
export function wrapField(id, label, control, { hint, optional } = {}) {
  const err = h('p', { class: 'field__err tv-field__error', id: `${id}-err`, 'aria-live': 'polite' });
  const hintEl = hint ? h('p', { class: 'field__hint tv-field__hint', id: `${id}-hint`, text: hint }) : null;
  const root = h('div', { class: 'field tv-field' }, h('label', { for: id, class: 'tv-field__label' }, label, optional && h('span', { class: 'opt tv-opt', text: ' (optional)' })), control, hintEl, err);
  const ctl = control; ctl.classList.add(ctl.tagName === 'SELECT' ? 'tv-select' : ctl.tagName === 'TEXTAREA' ? 'tv-textarea' : 'tv-input');
  ctl.setAttribute('aria-describedby', [hintEl && `${id}-hint`, `${id}-err`].filter(Boolean).join(' '));
  return { el: root, input: ctl, setError(m) { err.textContent = m || ''; if (m) ctl.setAttribute('aria-invalid', 'true'); else ctl.removeAttribute('aria-invalid'); root.classList.toggle('field--bad', !!m); root.classList.toggle('is-invalid', !!m); } };
}
export function textField({ label, value = '', type = 'text', hint, optional, max, autocomplete, onInput, area, inputmode, name, disabled, placeholder, pattern }) {
  const id = nextId();
  const c = h(area ? 'textarea' : 'input', { id, name: name || id, ...(area ? { rows: area } : { type }), value: area ? undefined : value, autocomplete, maxlength: max, inputmode, disabled, placeholder, pattern });
  if (area) c.value = value;
  const f = wrapField(id, label, c, { hint, optional });
  if (onInput) c.addEventListener('input', () => onInput(c.value));
  return f;
}
export function selectField({ label, value, options, onInput, hint, optional, disabled }) {
  const id = nextId();
  const c = h('select', { id, disabled }, options.map(([v, l]) => h('option', { value: v, text: l })));
  c.value = value; const f = wrapField(id, label, c, { hint, optional });
  c.addEventListener('input', () => onInput && onInput(c.value)); return f;
}
/** Gruppe aus Radios/Checkboxen mit Legende und Fehlerzeile. */
export function groupField({ legend, type, options, values, onChange, hint, disabled, name }) {
  const id = nextId('g'); const err = h('p', { class: 'field__err tv-field__error', id: `${id}-err`, 'aria-live': 'polite' });
  const hintEl = hint ? h('p', { class: 'field__hint tv-field__hint', id: `${id}-hint`, text: hint }) : null;
  const gname = name || id;
  const fs = h('fieldset', { class: 'field group tv-choice-group', 'aria-describedby': [hintEl && `${id}-hint`, `${id}-err`].filter(Boolean).join(' '), disabled }, h('legend', { text: legend }), hintEl,
    h('div', { class: 'choices tv-choice-group' }, options.map(([v, l]) => { const cid = nextId('c'); const i = h('input', { type, id: cid, name: gname, value: v, checked: values.includes(v) });
      i.addEventListener('change', () => onChange(type === 'radio' ? [v] : [...fs.querySelectorAll('input:checked')].map((x) => x.value))); return h('label', { class: `choice ${type === 'radio' ? 'tv-radio' : 'tv-check'}`, for: cid }, i, h('span', { text: l })); })), err);
  return { el: fs, setError(m) { err.textContent = m || ''; fs.classList.toggle('field--bad', !!m); } };
}
export const button = (label, { variant = 'primary', onclick, type = 'button', sm, disabled, block, cls = '' } = {}) => h('button', { type, class: `tv-btn tv-btn--${variant}${sm ? ' tv-btn--sm' : ''}${block ? ' tv-btn--block' : ''} ${cls}`, onclick, disabled, text: label });
/** Button mit Arbeitszustand: verhindert Doppelklicks. */
export function busy(btn, fn) {
  /* Doppelklick-Schutz über aria-busy (die Schaltfläche behält ihre Farben, nur ein Ladeindikator erscheint; pointer-events sind per CSS aus). */
  return async (ev) => { if (btn.disabled || btn.getAttribute('aria-busy') === 'true') return; btn.setAttribute('aria-busy', 'true'); try { await fn(ev); } finally { btn.removeAttribute('aria-busy'); } };
}

/* ---------- Fehlertexte ---------- */
export const PW_CODES = { zu_kurz: 'Mindestens 10 Zeichen.', zu_lang: 'Höchstens 200 Zeichen.', zu_einfach: 'Dieses Passwort ist zu einfach.', enthaelt_email: 'Das Passwort darf Ihre E-Mail-Adresse nicht enthalten.' };
export const pwMessage = (codes) => [].concat(codes || []).map((c) => PW_CODES[c] || c).join(' ');
export function copyText(text) {
  return navigator.clipboard?.writeText(text).then(() => true, () => false) ?? Promise.resolve(false);
}

/* ---------- Seitenaufbau ---------- */
/** Seitenkopf: Titel (h1), Einleitung, rechts die eine Primäraktion der Ansicht. */
export const pageHead = (title, lead, actions) => h('header', { class: 'tv-sechead tv-sechead--page pagehead' }, h('div', { class: 'tv-sechead__text' }, h('h1', { class: 'tv-sechead__title', text: title }), lead && h('p', { class: 'tv-sechead__desc lead', text: lead })), actions && h('div', { class: 'tv-sechead__actions' }, actions));
/** Abschnitt ohne Kasten: Überschrift (h2) + Inhalt; bleibt als section.card Hook für Tests, wird per CSS flach dargestellt. */
export const group = (id, title, ...kids) => h('section', { class: 'card', 'aria-labelledby': id }, h('h2', { id, text: title }), ...kids);
