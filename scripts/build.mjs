import { minifyCss } from './css-min.mjs';
import { mkdir, rm, cp, readFile, writeFile, readdir, access } from 'node:fs/promises';
import { fileURLToPath } from 'node:url';
import path from 'node:path';
import { createHash } from 'node:crypto';
import config from '../site.config.mjs';
import { esc, icon, minMonthly } from '../src/components/ui.mjs';
import * as S from '../src/components/sections.mjs';
import { wizardPage } from '../src/components/onboarding.mjs';
import { spriteSvg } from '../src/components/icons.mjs';
import { styleguideBody, styleguideCss } from '../src/components/styleguide.mjs';
import { renderLegal, LEGAL_PAGES } from '../src/components/legal.mjs';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const dist = path.join(root, 'dist');
const exists = (p) => access(p).then(() => true, () => false);
const hasVoice = await exists(path.join(root, 'src/assist/assist-voice.js'));   // Sprach-Client (optional, vom Voice-Teil geliefert)

const c = structuredClone(config);
/* Vorschau-Modus (TELVO_PREVIEW=1): nicht produktiv, nicht indexierbar, ohne Canonical/Sitemap/Organisationsdaten. */
const preview = process.env.TELVO_PREVIEW === '1';
c.preview = preview;
if (preview) c.siteUrl = null;
const TITLE_SUFFIX = preview ? ' (Vorschau)' : '';
/* URLs, die als data-*-url im HTML landen (Assist-Widget, Wizard-Übergabe): nur https:// oder localhost (Entwicklung). Alles andere (javascript:, data:, http:// zu fremden Hosts) bricht den Build ab
   bzw. – in der Vorschau – wird als Warnung gemeldet und leer ausgeliefert. Ein Produktions-Build verlangt https:// (die Sitzung läuft sonst unverschlüsselt). */
const LOCAL = /^(localhost|127(?:\.\d{1,3}){3}|\[::1\])$/i;
function checkUrl(label, v) {
  if (!v) return v;
  let u; try { u = new URL(v); } catch { throw new Error(label + ' ist keine gültige URL.'); }
  if (u.protocol === 'https:') return v;
  if (u.protocol === 'http:' && LOCAL.test(u.hostname)) return v;
  if (u.protocol === 'http:' && preview) { console.warn('WARNUNG: ' + label + ' verwendet http:// (nur für die lokale Vorschau; ein Produktions-Build bricht hier ab).'); return v; }
  throw new Error(label + ': nur https:// (oder http://localhost) ist erlaubt, nicht ' + u.protocol + '//' + (u.protocol === 'http:' ? ' (Produktions-Build)' : ''));
}
if (c.portal) { c.portal.apiUrl = checkUrl('portal.apiUrl (TELVO_API_URL)', c.portal.apiUrl); c.portal.url = checkUrl('portal.url (TELVO_PORTAL_URL)', c.portal.url); }
// Bilder, die laut Konfiguration existieren sollen, aber nicht in public/ liegen, werden zu Platzhaltern.
const check = async (img) => (img && (await exists(path.join(root, 'public', img.src))) ? img : null);
c.images.hero = await check(c.images.hero);
c.images.howto = await check(c.images.howto);
for (const k of Object.keys(c.images.industries)) c.images.industries[k] = await check(c.images.industries[k]);

// Basispfad für Projekt-Seiten (GitHub Pages: /<repo>); lokal leer.
const base = (process.env.BASE_PATH || '').replace(/\/$/, '');
const rebase = (html) =>
  html
    .replace(/(href|src)="\/(?!\/)/g, `$1="${base}/`)
    .replace(/srcset="([^"]+)"/g, (_, v) => `srcset="${v.replace(/(^|, )\//g, `$1${base}/`)}"`);

/* Strukturierte Daten nur aus echten, auf der Seite sichtbaren Daten: FAQPage immer; Organization nur mit Firmenname + siteUrl; Offers nur mit siteUrl. */
const jsonLd = (path) => {
  if (path !== '/') return '';
  const g = [{ '@type': 'FAQPage', mainEntity: S.faqItems(c).map(([q, a]) => ({ '@type': 'Question', name: q, acceptedAnswer: { '@type': 'Answer', text: a } })) }];
  if (c.siteUrl && c.company.legalName) {
    const co = c.company;
    g.push({ '@type': 'Organization', name: co.legalName, url: c.siteUrl, ...(co.email ? { email: co.email } : {}), ...(co.phone ? { telephone: co.phone.tel } : {}), ...(co.address ? { address: { '@type': 'PostalAddress', streetAddress: co.address.street, postalCode: co.address.zip, addressLocality: co.address.city, addressCountry: 'DE' } } : {}) });
  }
  if (c.siteUrl) g.push({ '@type': 'Product', name: 'Telvo – KI-Telefonassistent', description: c.brand.description, ...(c.images.hero ? { image: abs(c.images.hero.src) } : {}), offers: c.pricing.plans.filter((p) => /^\d+$/.test(p.monthly)).map((p) => ({ '@type': 'Offer', name: p.name, price: p.monthly, priceCurrency: 'EUR', url: abs('/#preise') })) });
  return `<script type="application/ld+json">${JSON.stringify({ '@context': 'https://schema.org', '@graph': g }).replace(/</g, '\\u003c')}</script>`;
};
const abs = (p) => (c.siteUrl ? c.siteUrl.replace(/\/$/, '') + p : p);
const head = ({ title, description, path: pth = '/', noindex = false, og = true, css: extraCss = '', preloadHero = false, cover = false, assist = false }) => `<!doctype html>
<html lang="${c.lang}">
<head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1${cover ? ', viewport-fit=cover' : ''}">
<title>${esc(title + TITLE_SUFFIX)}</title>
<meta name="description" content="${esc(description)}">
<meta name="theme-color" content="#FFFFFF">
${preview ? '<meta name="robots" content="noindex,nofollow">' : noindex ? '<meta name="robots" content="noindex">' : ''}
${c.siteUrl ? `<link rel="canonical" href="${esc(abs(pth))}">` : ''}
<meta property="og:type" content="website"><meta property="og:locale" content="de_DE"><meta property="og:site_name" content="Telvo">
<meta property="og:title" content="${esc(title)}"><meta property="og:description" content="${esc(description)}">
${og && c.images.hero && c.siteUrl ? `<meta property="og:image" content="${esc(abs(c.images.hero.src))}"><meta property="og:image:width" content="${c.images.hero.width}"><meta property="og:image:height" content="${c.images.hero.height}"><meta property="og:image:alt" content="${esc(c.images.hero.alt)}">` : ''}
${c.siteUrl ? `<meta property="og:url" content="${esc(abs(pth))}">` : ''}
<meta name="twitter:card" content="summary_large_image"><meta name="twitter:title" content="${esc(title)}"><meta name="twitter:description" content="${esc(description)}">
${og && c.images.hero && c.siteUrl ? `<meta name="twitter:image" content="${esc(abs(c.images.hero.src))}"><meta name="twitter:image:alt" content="${esc(c.images.hero.alt)}">` : ''}
${jsonLd(pth)}
<link rel="icon" href="/favicon.svg" type="image/svg+xml">
<link rel="preload" href="/fonts/manrope-latin-wght-normal.woff2" as="font" type="font/woff2" crossorigin>
${preloadHero && c.images.heroMobile ? `<link rel="preload" as="image" media="(max-width:640px)" href="${esc(c.images.heroMobile.src)}" imagesrcset="${esc(c.images.heroMobile.srcset)}" imagesizes="100vw" fetchpriority="high">` : ''}
${preloadHero && c.images.hero ? `<link rel="preload" as="image" media="(min-width:641px)" href="${esc(c.images.hero.src)}" imagesrcset="${esc(c.images.hero.srcset || '')}" imagesizes="(min-width:1100px) 600px, 100vw" fetchpriority="high">` : ''}
<link rel="stylesheet" href="/styles.css">
${extraCss ? `<link rel="stylesheet" href="/${extraCss}">` : ''}
${assist ? '<link rel="stylesheet" href="/assist-widget.css">' : ''}
</head>`;

const page = (body, meta) => `${head(meta)}
<body${preview ? ' class="is-preview"' : ''}>
<a class="skip" href="#main">Zum Inhalt springen</a>
${preview ? '<div class="preview-banner" data-preview-banner role="note"><strong>Vorschau-/Entwicklungsversion – nicht produktiv</strong> <span>· Rechtstexte ungeprüft · keine echten Verträge</span></div>' : ''}
<div class="scrollbar" aria-hidden="true"><span data-scrollbar></span></div>
${S.header(c)}
${body}
${S.footer(c)}
${S.dialogs(c, { callback: !!(meta.phone || meta.callback) })}
${meta.totop ? `<button type="button" class="totop" data-totop aria-label="Nach oben">${icon('arrow')}</button>` : ''}
${meta.assist ? `<div data-assist-root data-mode="public" data-api-url="${esc((c.portal && c.portal.apiUrl) || '')}" data-privacy-url="${esc(base + '/datenschutz.html')}" data-contact-url="${esc(base + '/kontakt.html')}" data-preview="${preview ? '1' : ''}" data-lift="${meta.assist === 'lift' ? '1' : ''}" hidden></div>
<script src="/assist-core.js" defer></script>
<script src="/assist-widget.js" defer></script>${hasVoice ? '\n<script src="/assist-voice.js" defer></script>' : ''}` : ''}
<script src="/main.js" defer></script>
<script src="/motion.js" defer></script>
${meta.phone || meta.callback ? `<script src="/telvo-phone.js" defer></script>
<script src="/callback.js" defer></script>` : ''}
${meta.phone ? `<script src="/hero-demo.js" defer></script>` : ''}
${meta.pre ? `<script src="/${meta.pre}" defer></script>` : ''}
${meta.js ? `<script src="/${meta.js}" defer></script>` : ''}
</body></html>`;

const home = page(
  `<main id="main">${[S.hero(c), S.industryStrip(), S.trust(), S.ways(), S.features(), S.followup(), S.industries(c), S.demo(c), S.how(c), S.pricing(c), S.integrations(c), S.faq(c), S.finalCta(c)].join('\n')}</main>`,
  { title: 'Telvo – KI-Telefonassistent für Ihr Unternehmen', description: `KI-Telefonassistent für Unternehmen: nimmt Anrufe rund um die Uhr an, beantwortet Fragen und erfasst Anliegen${minMonthly(c) != null ? `. Pakete ab ${minMonthly(c)} € pro Monat` : ''}. Beispielgespräche anhören, selbst einrichten.`, path: '/', totop: true, phone: true, assist: true },
);

const wizard = page(wizardPage(c), {
  title: 'Telefonassistent einrichten – Telvo',
  description: 'Machen Sie Ihre Angaben für Ihren Telvo-KI-Telefonassistenten in sechs kurzen Schritten und setzen Sie die Einrichtung danach im Kundenportal fort.',
  path: '/einrichtung.html', css: 'onboarding.css', js: 'onboarding.js', pre: 'telvo-model.js', cover: true, assist: 'lift',
});

const legalReport = [];
const legalPage = (key) => {
  const r = renderLegal(c, key);
  legalReport.push(`${r.file}: ${r.count} Platzhalter`);
  /* Entwürfe nie indexierbar; kontakt.html ist normal indexierbar (im Vorschau-Modus ohnehin noindex). */
  return page(r.html, { title: `${r.title} – Telvo`, description: r.desc, path: `/${r.file}`, noindex: !r.indexable && !c.operator.rechtstexteFreigegeben, og: false, callback: key === 'kontakt', assist: key === 'kontakt' });   // Assist nur auf Startseite, Einrichtung, Kontakt – nicht auf (Entwurfs-)Rechtstexten: dort soll kein KI-Assistent Rechtsfragen beantworten
};

/* dist leeren, aber den Portal-Build (dist/portal, eigenes Skript) unangetastet lassen. */
await mkdir(dist, { recursive: true });
for (const e of await readdir(dist)) if (e !== 'portal') await rm(path.join(dist, e), { recursive: true, force: true });
await cp(path.join(root, 'public'), dist, { recursive: true });
const css = [];
for (const f of ['tokens', 'base', 'components', 'ui', 'sections', 'hero', 'responsive', 'motion']) css.push(await readFile(path.join(root, 'src/styles', `${f}.css`), 'utf8'));
await writeFile(path.join(dist, 'styles.css'), minifyCss(css.join('\n').replaceAll('url(/fonts/', `url(${base}/fonts/`)));
await writeFile(path.join(dist, 'icons.svg'), spriteSvg());   // Icon-Sprite (gleiche Quelle wie icon() in ui.mjs und Portal)
await cp(path.join(root, 'src/js/main.js'), path.join(dist, 'main.js'));
await cp(path.join(root, 'src/js/motion.js'), path.join(dist, 'motion.js'));
await cp(path.join(root, 'src/js/onboarding.js'), path.join(dist, 'onboarding.js'));
await cp(path.join(root, 'src/js/telvo-model.js'), path.join(dist, 'telvo-model.js'));
for (const f of ['assist-core.js', 'assist-widget.js', ...(hasVoice ? ['assist-voice.js'] : [])]) await cp(path.join(root, 'src/assist', f), path.join(dist, f));
await cp(path.join(root, 'src/assist/assist-widget.css'), path.join(dist, 'assist-widget.css'));
for (const f of ['telvo-phone.js', 'callback.js', 'hero-demo.js']) await cp(path.join(root, 'src/js', f), path.join(dist, f));
await writeFile(path.join(dist, 'onboarding.css'), minifyCss(await readFile(path.join(root, 'src/styles/onboarding.css'), 'utf8')));
// Cache-Busting: Inhalts-Hash an CSS/JS, damit neue Deployments sofort greifen.
const js = (await readFile(path.join(root, 'src/js/main.js'), 'utf8')) + (await readFile(path.join(root, 'src/js/motion.js'), 'utf8')) + (await readFile(path.join(root, 'src/js/onboarding.js'), 'utf8')) + (await readFile(path.join(root, 'src/js/telvo-model.js'), 'utf8')) + (await readFile(path.join(root, 'src/js/telvo-phone.js'), 'utf8')) + (await readFile(path.join(root, 'src/js/callback.js'), 'utf8')) + (await readFile(path.join(root, 'src/js/hero-demo.js'), 'utf8')) + (await readFile(path.join(root, 'src/styles/onboarding.css'), 'utf8')) + (await readFile(path.join(root, 'src/assist/assist-core.js'), 'utf8')) + (await readFile(path.join(root, 'src/assist/assist-widget.js'), 'utf8')) + (await readFile(path.join(root, 'src/assist/assist-widget.css'), 'utf8')) + (hasVoice ? await readFile(path.join(root, 'src/assist/assist-voice.js'), 'utf8') : '');
const v = createHash('sha1').update(css.join('') + js).digest('hex').slice(0, 8);
const ver = (html) => html.replace(/(href|src)="\/([\w.-]+\.(?:css|js))"/g, `$1="/$2?v=${v}"`);
await writeFile(path.join(dist, 'index.html'), rebase(ver(home)));
await writeFile(path.join(dist, 'einrichtung.html'), rebase(ver(wizard)));
for (const key of Object.keys(LEGAL_PAGES)) await writeFile(path.join(dist, LEGAL_PAGES[key].file), rebase(ver(legalPage(key))));
/* Sitemap nur im Produktionsmodus mit siteUrl; Entwurfs-Rechtstexte sind nicht enthalten. */
if (!preview && c.siteUrl) {
  const urls = ['/', '/einrichtung.html', '/kontakt.html', ...(c.operator.rechtstexteFreigegeben ? Object.values(LEGAL_PAGES).map((d) => '/' + d.file).filter((u) => u !== '/kontakt.html') : [])];
  await writeFile(path.join(dist, 'sitemap.xml'), `<?xml version="1.0" encoding="UTF-8"?>\n<urlset xmlns="http://www.sitemaps.org/schemas/sitemap/0.9">\n${urls.map((u) => `  <url><loc>${esc(abs(u))}</loc></url>`).join('\n')}\n</urlset>\n`);
}
/* Styleguide: nur im Vorschau-Build, noindex, nirgends verlinkt (docs/design-system.md). */
if (preview) {
  const sg = await styleguideBody(root);
  await cp(path.join(root, 'src/js/styleguide.js'), path.join(dist, 'styleguide.js'));
  for (const f of ['ui-app.css', 'ui-kit.css']) await writeFile(path.join(dist, f), minifyCss(await readFile(path.join(root, 'src/styles', f), 'utf8')));   // App-/Kit-Komponenten (Website lädt sie nicht)
  await writeFile(path.join(dist, 'styleguide.html'), rebase(ver(`<!doctype html>
<html lang="${c.lang}"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width, initial-scale=1"><title>Styleguide – Telvo (Vorschau)</title>
<meta name="robots" content="noindex,nofollow"><link rel="icon" href="/favicon.svg" type="image/svg+xml"><link rel="stylesheet" href="/styles.css"><link rel="stylesheet" href="/ui-app.css"><link rel="stylesheet" href="/ui-kit.css"><style>${sg.style}${styleguideCss}</style></head>
<body>${sg.html}<script src="/styleguide.js" defer></script></body></html>`)));
}
await writeFile(path.join(dist, 'robots.txt'), preview ? `User-agent: *\nDisallow: /\n` : `User-agent: *\nAllow: /\n${c.siteUrl ? `Sitemap: ${c.siteUrl}/sitemap.xml\n` : ''}`);
console.log(`Modus: ${preview ? 'VORSCHAU (nicht produktiv)' : 'Produktion'} | Rechtsseiten: ${legalReport.join(', ')}`);
console.log('Build fertig →', path.relative(root, dist), '| Bilder:', c.images.hero ? 'Hero ok' : 'Hero fehlt');
