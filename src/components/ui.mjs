/** Wiederverwendbare UI-Bausteine: Icons, Buttons, Bilder, Logo. */
export const esc = (s = '') =>
  String(s).replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;');

import { ICONS as P } from './icons.mjs';


export const icon = (name, cls = '') =>
  `<svg class="icon ${cls}" viewBox="0 0 24 24" aria-hidden="true" focusable="false" fill="none" stroke="currentColor" stroke-width="1.75" stroke-linecap="round" stroke-linejoin="round">${P[name] || ''}</svg>`;

/** Telvo-Marke (nachgebaut nach Referenz) + Wortmarke. Offizielles SVG kann in public/ ersetzt werden. */
export const logoMark = (size = 34) =>
  `<svg class="logo__mark" width="${size}" height="${size}" viewBox="0 0 40 40" aria-hidden="true"><path d="M20 2h8a10 10 0 0 1 10 10v8H20z" fill="#258765"/><path d="M2 20V12A10 10 0 0 1 12 2h8v18z" fill="#0B3025"/><path d="M2 20h18v18h-8A10 10 0 0 1 2 28z" fill="#1c6a50"/><path d="M20 20h18v8a10 10 0 0 1-10 10h-8z" fill="#3aa882"/></svg>`;

export const logo = (cls = '') =>
  `<a class="logo ${cls}" href="/#top" aria-label="Telvo – Startseite">${logoMark()}<span class="logo__word">Telvo</span></a>`;

/**
 * Button / Link-Button. Look: .tv-btn (ui.css); .btn bleibt als Struktur-/Hook-Klasse für JS und QA.
 * variants: primary | secondary | ghost | soft | inverse (hell, auf dunklen Flächen) | glass (transparent, auf dunklen Flächen) | green (= primary)
 * ic: 'arrow' steht hinter dem Text (Telvo-Geste, wandert beim Hover), jedes andere Icon davor.
 */
const VARIANT = { green: 'primary', light: 'inverse' };
export const button = ({ label, sub, href, variant = 'primary', ic, attrs = '', tag, className = '', type = 'button' }) => {
  const lead = ic && ic !== 'arrow' ? `<span class="btn__icon">${icon(ic)}</span>` : '';
  const tail = ic === 'arrow' ? icon('arrow', 'tv-btn__arrow') : '';
  const inner = `${lead}<span class="btn__text"><span class="btn__label">${label}</span>${sub ? `<span class="btn__sub">${sub}</span>` : ''}</span>${tail}`;
  const cls = `btn tv-btn tv-btn--${VARIANT[variant] || variant}${sub ? ' btn--two' : ''} ${className}`.trim();
  const t = tag || (href ? 'a' : 'button');
  return t === 'a'
    ? `<a class="${cls}" href="${esc(href)}" ${attrs}>${inner}</a>`
    : `<button type="${type}" class="${cls}" ${attrs}>${inner}</button>`;
};

/** Bild oder – wenn noch nicht geliefert – ruhiger Platzhalter in Markenfarben. */
export const picture = (img, { phIcon = 'headset', loading = 'lazy', sizes = '100vw', cls = '', eager = false, mobile = null } = {}) => {
  if (!img)
    return `<div class="ph ${cls}" role="img" aria-label="Bild folgt">${icon(phIcon)}</div>`;
  const pos = img.position ? ` style="object-position:${img.position}"` : '';
  const tag = `<img class="${cls}" src="${esc(img.src)}"${img.srcset ? ` srcset="${esc(img.srcset)}"` : ''} width="${img.width}" height="${img.height}" alt="${esc(img.alt)}" sizes="${sizes}" ${eager ? 'fetchpriority="high"' : `loading="${loading}"`} decoding="async"${pos}>`;
  return mobile ? `<picture><source media="(max-width:640px)" srcset="${esc(mobile.srcset || mobile.src)}" sizes="100vw" width="${mobile.width}" height="${mobile.height}">${tag}</picture>` : tag;
};

export const sectionHead = ({ eyebrow, title, text, id, dark = false, align = '' }) =>
  `<header class="shead ${align}">${eyebrow ? `<p class="eyebrow">${eyebrow}</p>` : ''}<h2 ${id ? `id="${id}"` : ''} class="h2">${title}</h2>${text ? `<p class="lead">${text}</p>` : ''}</header>`;

/** Gemeinsamer CTA-Helper: Telefonnummer vorhanden -> tel:, sonst Kontaktdialog (keine erfundene Nummer). */
export const demoCall = (cfg, { variant = 'primary', ctx = 'demo' } = {}) => {
  const ph = cfg.company.phone;
  return ph
    ? button({ label: 'Jetzt Demo anrufen', sub: esc(ph.display), href: `tel:${ph.tel}`, variant, ic: 'phone' })
    : button({ label: 'Demo anfragen', sub: 'Demo-Nummer wird bereitgestellt', variant, ic: 'phone', attrs: `data-open-contact="demo"` });
};

export const demoListen = (cfg, { variant = 'secondary' } = {}) =>
  button({
    label: 'Beispielgespräch anhören',
    sub: (cfg.demo.examples || []).some((e) => e.audioUrl) ? 'Hören Sie, wie Telvo klingt' : 'Aufnahme folgt in Kürze',
    variant, ic: 'play',
    attrs: 'data-demo-play' + ((cfg.demo.examples || []).some((e) => e.audioUrl) ? '' : ' data-unavailable'),
  });

/** CTA-Logik: Der Einstieg ist immer der Einrichtungsassistent; er übergibt (falls konfiguriert) an die Registrierung im Portal. Login-Links nur mit portalUrl. */
const join = (base, p = '') => String(base).replace(/\/$/, '') + (p ? (/^[/#]/.test(String(p)) ? (String(p).startsWith('#') ? '/' : '') + p : '/' + p) : '');
export const hasPortal = (c) => !!c.portalUrl;
export const signupHref = (c, query = '') => (c.portalUrl ? join(c.portalUrl, c.signupPath || '#/register') + query : '/einrichtung.html');
export const loginHref = (c) => c.loginUrl || (c.portalUrl ? join(c.portalUrl, c.loginPath || '#/login') : null);
/** Primärer Einstieg: Label + Ziel. */
export const startCta = () => ({ label: 'Jetzt einrichten', href: '/einrichtung.html' });   // Einstieg ist immer der Assistent; Registrierung im Portal folgt danach
/** Günstigster Paketpreis aus der Konfiguration (nur Darstellung, nie erfunden). */
export const minMonthly = (c) => { const v = c.pricing.plans.map((p) => Number(String(p.monthly).replace(/\./g, '').replace(',', '.'))).filter(Number.isFinite); return v.length ? Math.min(...v) : null; };
