/**
 * Release-Check: listet alles, was einer echten Veröffentlichung unter telvo.de noch im Weg steht.
 * Exit-Code 1, solange mindestens ein BLOCKER offen ist – es gibt bewusst keine Option, das zu unterdrücken.
 * Aufruf: node scripts/release-check.mjs   (nach `node scripts/build.mjs`; prüft Konfiguration und dist/)
 */
import { readFileSync, existsSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import path from 'node:path';
import config from '../site.config.mjs';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const c = config;
const blockers = [], warnings = [], ok = [];
const check = (cond, level, msg, hint = '') => { (cond ? ok : level === 'B' ? blockers : warnings).push(cond ? msg : hint ? `${msg} → ${hint}` : msg); };
const dist = (f) => { try { return readFileSync(path.join(root, 'dist', f), 'utf8'); } catch { return null; } };

// Firmendaten / Pflichtangaben (nie erfinden – müssen vom Inhaber kommen)
check(!!c.company.legalName, 'B', 'company.legalName gesetzt', 'Firmenname laut Impressum fehlt');
check(!!c.company.address?.street && !!c.company.address?.zip && !!c.company.address?.city, 'B', 'company.address vollständig', 'ladungsfähige Anschrift fehlt (Impressumspflicht, § 5 DDG)');
check(!!c.company.email, 'B', 'company.email gesetzt', 'Kontakt-E-Mail fehlt (Impressum, Kontaktformular-Fallback, E-Mail-Vorlage)');
check(!!c.company.phone, 'W', 'company.phone gesetzt', 'ohne Demo-/Kontaktnummer bleibt „Demo anrufen“ ein Kontaktformular');

// Domain / SEO
check(!!c.siteUrl, 'B', 'siteUrl gesetzt', 'ohne siteUrl: kein Canonical, kein og:image, keine sitemap.xml, keine Offer-/Organization-Daten (z. B. https://www.telvo.de)');
if (c.siteUrl) {
  check(/^https:\/\//.test(c.siteUrl), 'B', 'siteUrl nutzt HTTPS', `siteUrl ist ${c.siteUrl}`);
  check(existsSync(path.join(root, 'dist/sitemap.xml')), 'B', 'dist/sitemap.xml vorhanden', 'Build mit gesetzter siteUrl ausführen');
}
const hero = c.images.hero;
check(!!hero && existsSync(path.join(root, 'public', hero.src)), 'B', 'OG-/Hero-Bilddatei vorhanden', 'public' + (hero?.src || '/images/…') + ' fehlt');
check(existsSync(path.join(root, 'public/images/og-telvo.jpg')) || existsSync(path.join(root, 'public/images/og-telvo.png')), 'W', 'dediziertes Social-Vorschaubild (1200×630, JPG/PNG) vorhanden', 'aktuell wird das WebP-Heldenbild als og:image genutzt; manche Netzwerke zeigen WebP nicht an');
const missingInd = Object.entries(c.images.industries).filter(([, v]) => !v || !existsSync(path.join(root, 'public', v.src))).map(([k]) => k);
check(missingInd.length === 0, 'W', 'Branchenbilder vollständig', `Platzhalter statt Bild bei: ${missingInd.join(', ')}`);

// Produktfunktionen
check(!!c.portalUrl, 'B', 'portalUrl gesetzt (Registrierung/Login/Kundenportal erreichbar)', 'Portal nicht angebunden: Website zeigt nur den Wizard-Einstieg, kein Konto/Login');
check(!!(c.contact.formEndpoint || c.company.email), 'B', 'Kontaktformular hat ein Ziel (formEndpoint oder company.email)', 'Anfragen aus dem Kontaktdialog kämen nirgends an');
check(!!c.onboarding.endpoint, 'W', 'Wizard sendet direkt (onboarding.endpoint)', 'derzeit nur Download-Paket + E-Mail-Vorlage');
check(!!c.callback.endpoint, 'W', 'Testanruf-Dienst angebunden (callback.endpoint)', 'Hero zeigt statt „Anruf erhalten“ das Beispielgespräch; Testanruf nicht aktiv');
check(c.integrations.verified.length > 0, 'W', 'Mindestens eine Integration verifiziert', 'Integrationen werden korrekt nur als „mögliche Ziele“ dargestellt');
check(!!c.pricing.contractNote, 'W', 'pricing.contractNote (Laufzeit/Kündigung) festgelegt', 'Seite macht keine Aussage zu Vertragslaufzeit/Kündigung; AGB nötig');

// Rechtstexte
check(!!c.legal.reviewed, 'B', 'Rechtstexte als rechtlich geprüft markiert (legal.reviewed)', 'Impressum, Datenschutzerklärung und AGB sind nicht rechtlich geprüft');
for (const [k, label, file] of [['imprintUrl', 'Impressum', 'impressum.html'], ['privacyUrl', 'Datenschutzerklärung', 'datenschutz.html'], ['termsUrl', 'AGB', 'agb.html']]) {
  const html = dist(file);
  const placeholder = !c.legal[k] && (!html || html.includes('noch nicht hinterlegt'));
  check(!placeholder, 'B', `${label}: echter Text hinterlegt`, `${file} ist nur eine Platzhalterseite (legal.${k} nicht gesetzt)`);
}
const imp = dist('impressum.html');
check(!!imp && !/\[(Firmenname|Anschrift|E-Mail) fehlt\]/.test(imp), 'B', 'Impressum ohne fehlende Pflichtangaben', 'Platzhalter „[… fehlt]“ im gebauten Impressum');

// Audio-Hinweise
try {
  const m = JSON.parse(readFileSync(path.join(root, 'public/audio/manifest.json'), 'utf8'));
  check(m.review === 'freigegeben', 'W', 'Beispielaufnahmen von Menschen freigegeben', `Manifest-Status: ${m.review} (Hörprüfung durch Menschen steht aus)`);
} catch { check(false, 'W', 'public/audio/manifest.json lesbar'); }

// Build-Ausgabe
check(!!dist('index.html'), 'B', 'dist/index.html vorhanden', 'zuerst `node scripts/build.mjs` ausführen');
const idx = dist('index.html') || '';
check(!/data-open-callback/.test(idx) || !!c.callback.endpoint, 'W', 'Kein toter „Anruf erhalten“-Button', '');
check(/<h1[ >]/.test(idx) && /<main /.test(idx) && /class="skip"/.test(idx), 'B', 'Grundstruktur: h1, main, Skip-Link', '');

const line = (t, a) => a.forEach((x) => console.log(`  ${t} ${x}`));
console.log('Telvo Release-Check\n');
if (ok.length) { console.log(`Erfüllt (${ok.length}):`); line('[ok]     ', ok); console.log(''); }
if (warnings.length) { console.log(`Warnungen (${warnings.length}):`); line('[WARNUNG]', warnings); console.log(''); }
if (blockers.length) { console.log(`BLOCKER (${blockers.length}):`); line('[BLOCKER] ', blockers); console.log(`\nNICHT FREIGEGEBEN: ${blockers.length} Blocker offen. Keine Veröffentlichung als „fertig“ melden.`); process.exit(1); }
console.log('Keine Blocker. (Warnungen und rechtliche Prüfung außerhalb dieses Checks bleiben zu bewerten.)');
