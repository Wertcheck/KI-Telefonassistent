import { mkdir, rm, cp, readFile, writeFile, readdir, access } from 'node:fs/promises';
import { fileURLToPath } from 'node:url';
import path from 'node:path';
import { createHash } from 'node:crypto';
import config from '../site.config.mjs';
import { esc, icon, minMonthly } from '../src/components/ui.mjs';
import * as S from '../src/components/sections.mjs';
import { wizardPage } from '../src/components/onboarding.mjs';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const dist = path.join(root, 'dist');
const exists = (p) => access(p).then(() => true, () => false);

const c = structuredClone(config);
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
const head = ({ title, description, path: pth = '/', noindex = false, og = true, css: extraCss = '', preloadHero = false, cover = false }) => `<!doctype html>
<html lang="${c.lang}">
<head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1${cover ? ', viewport-fit=cover' : ''}">
<title>${esc(title)}</title>
<meta name="description" content="${esc(description)}">
<meta name="theme-color" content="#F7F4EE">
${noindex ? '<meta name="robots" content="noindex">' : ''}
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
</head>`;

const page = (body, meta) => `${head(meta)}
<body>
<a class="skip" href="#main">Zum Inhalt springen</a>
<div class="scrollbar" aria-hidden="true"><span data-scrollbar></span></div>
${S.header(c)}
${body}
${S.footer(c)}
${S.dialogs(c, { callback: !!meta.phone })}
${meta.totop ? `<button type="button" class="totop" data-totop aria-label="Nach oben">${icon('arrow')}</button>` : ''}
<script src="/main.js" defer></script>
<script src="/motion.js" defer></script>
${meta.phone ? `<script src="/telvo-phone.js" defer></script>
<script src="/callback.js" defer></script>
<script src="/hero-demo.js" defer></script>` : ''}
${meta.pre ? `<script src="/${meta.pre}" defer></script>` : ''}
${meta.js ? `<script src="/${meta.js}" defer></script>` : ''}
</body></html>`;

const home = page(
  `<main id="main">${[S.hero(c), S.industryStrip(), S.trust(), S.ways(), S.features(), S.followup(), S.industries(c), S.demo(c), S.how(c), S.pricing(c), S.integrations(c), S.faq(c), S.finalCta(c)].join('\n')}</main>`,
  { title: 'Telvo – KI-Telefonassistent für Ihr Unternehmen', description: `KI-Telefonassistent für Unternehmen: nimmt Anrufe rund um die Uhr an, beantwortet Fragen und erfasst Anliegen${minMonthly(c) != null ? `. Pakete ab ${minMonthly(c)} € pro Monat` : ''}. Beispielgespräche anhören, selbst einrichten.`, path: '/', totop: true, phone: true },
);

const wizard = page(wizardPage(c), {
  title: 'Telefonassistent selbst einrichten – Telvo',
  description: 'Richten Sie Ihren Telvo-KI-Telefonassistenten in sechs kurzen Schritten selbst ein – oder übergeben Sie die Einrichtung an Telvo.',
  path: '/einrichtung.html', css: 'onboarding.css', js: 'onboarding.js', pre: 'telvo-model.js', cover: true,
});

const legal = (file, title, c2 = c) => page(
  `<main id="main" class="legal container"><h1 class="h2">${title}</h1>
  <div class="legal__notice" role="note"><strong>Hinweis zur Konfiguration:</strong> Dieser Text wurde noch nicht hinterlegt. Bitte hier die rechtlich geprüfte Fassung ergänzen oder in <code>site.config.mjs</code> unter <code>legal</code> eine externe URL eintragen. Es werden bewusst keine Angaben erfunden.</div>
  ${file === 'impressum' ? `<p>Anbieter: ${esc(c.company.legalName || '[Firmenname fehlt]')}<br>Anschrift: ${c.company.address ? esc(`${c.company.address.street}, ${c.company.address.zip} ${c.company.address.city}`) : '[Anschrift fehlt]'}<br>E-Mail: ${esc(c.company.email || '[E-Mail fehlt]')}</p>` : ''}
  <p><a href="/">← Zurück zur Startseite</a></p></main>`,
  { title: `${title} – Telvo`, description: `${title} von Telvo`, path: `/${file}.html`, noindex: true, og: false },
);

await rm(dist, { recursive: true, force: true });
await mkdir(dist, { recursive: true });
await cp(path.join(root, 'public'), dist, { recursive: true });
const css = [];
for (const f of ['tokens', 'base', 'components', 'sections', 'hero', 'responsive', 'motion']) css.push(await readFile(path.join(root, 'src/styles', `${f}.css`), 'utf8'));
await writeFile(path.join(dist, 'styles.css'), css.join('\n').replaceAll('url(/fonts/', `url(${base}/fonts/`));
await cp(path.join(root, 'src/js/main.js'), path.join(dist, 'main.js'));
await cp(path.join(root, 'src/js/motion.js'), path.join(dist, 'motion.js'));
await cp(path.join(root, 'src/js/onboarding.js'), path.join(dist, 'onboarding.js'));
await cp(path.join(root, 'src/js/telvo-model.js'), path.join(dist, 'telvo-model.js'));
for (const f of ['telvo-phone.js', 'callback.js', 'hero-demo.js']) await cp(path.join(root, 'src/js', f), path.join(dist, f));
await cp(path.join(root, 'src/styles/onboarding.css'), path.join(dist, 'onboarding.css'));
// Cache-Busting: Inhalts-Hash an CSS/JS, damit neue Deployments sofort greifen.
const js = (await readFile(path.join(root, 'src/js/main.js'), 'utf8')) + (await readFile(path.join(root, 'src/js/motion.js'), 'utf8')) + (await readFile(path.join(root, 'src/js/onboarding.js'), 'utf8')) + (await readFile(path.join(root, 'src/js/telvo-model.js'), 'utf8')) + (await readFile(path.join(root, 'src/js/telvo-phone.js'), 'utf8')) + (await readFile(path.join(root, 'src/js/callback.js'), 'utf8')) + (await readFile(path.join(root, 'src/js/hero-demo.js'), 'utf8')) + (await readFile(path.join(root, 'src/styles/onboarding.css'), 'utf8'));
const v = createHash('sha1').update(css.join('') + js).digest('hex').slice(0, 8);
const ver = (html) => html.replace(/(href|src)="\/([\w.-]+\.(?:css|js))"/g, `$1="/$2?v=${v}"`);
await writeFile(path.join(dist, 'index.html'), rebase(ver(home)));
await writeFile(path.join(dist, 'einrichtung.html'), rebase(ver(wizard)));
await writeFile(path.join(dist, 'impressum.html'), rebase(ver(legal('impressum', 'Impressum'))));
await writeFile(path.join(dist, 'datenschutz.html'), rebase(ver(legal('datenschutz', 'Datenschutzerklärung'))));
await writeFile(path.join(dist, 'agb.html'), rebase(ver(legal('agb', 'Allgemeine Geschäftsbedingungen'))));
if (c.siteUrl) await writeFile(path.join(dist, 'sitemap.xml'), `<?xml version="1.0" encoding="UTF-8"?>\n<urlset xmlns="http://www.sitemaps.org/schemas/sitemap/0.9">\n${['/', '/einrichtung.html'].map((u) => `  <url><loc>${esc(abs(u))}</loc></url>`).join('\n')}\n</urlset>\n`);
await writeFile(path.join(dist, 'robots.txt'), `User-agent: *\nAllow: /\n${c.siteUrl ? `Sitemap: ${c.siteUrl}/sitemap.xml\n` : ''}`);
console.log('Build fertig →', path.relative(root, dist), '| Bilder:', c.images.hero ? 'Hero ok' : 'Hero fehlt');
