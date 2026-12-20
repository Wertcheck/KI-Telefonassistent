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

// Betreiber (operator) – Pflichtangaben, nie erfinden; alles kommt aus site.config.mjs → operator
const o = c.operator;
check(['einzelunternehmen', 'ug'].includes(o.rechtsform), 'B', `operator.rechtsform gültig (${o.rechtsform})`, "muss 'einzelunternehmen' oder 'ug' sein");
check(!!o.name, 'B', 'operator.name gesetzt', 'Name/Firma laut Impressum fehlt');
check(!!o.vertretung, 'B', `operator.vertretung (${o.rechtsform === 'ug' ? 'Geschäftsführer:in' : 'Inhaber:in'}) gesetzt`, 'vertretungsberechtigte Person fehlt');
check(!!o.anschrift?.street && !!o.anschrift?.zip && !!o.anschrift?.city, 'B', 'operator.anschrift vollständig', 'ladungsfähige Anschrift fehlt (Impressumspflicht, § 5 DDG)');
check(!!(o.email?.info || o.email?.kundenservice), 'B', 'operator.email (info@ oder kundenservice@) gesetzt', 'Kontakt-E-Mail fehlt (Impressum, Kontaktformular-Fallback, E-Mail-Vorlage)');
check(!!o.email?.info && !!o.email?.kundenservice, 'W', 'operator.email.info und .kundenservice gesetzt', 'beide Adressen werden auf Kontakt-/Rechtsseiten genannt');
check(!!o.datenschutzKontakt?.email, 'B', 'operator.datenschutzKontakt gesetzt', 'Datenschutz-Kontakt fehlt (Datenschutzerklärung)');
check(!!o.gueltigAb, 'B', 'operator.gueltigAb gesetzt', 'Gültigkeitsdatum der Textfassung fehlt');
if (o.rechtsform === 'ug') check(!!o.register?.gericht && !!o.register?.nummer, 'B', 'operator.register (Gericht, HRB) gesetzt', 'Registerangaben der UG fehlen');
check(!!o.ustIdNr, 'W', 'operator.ustIdNr gesetzt', 'USt-IdNr. fehlt (oder Entfall im Impressum bestätigen)');
check(!!o.telefon, 'W', 'operator.telefon gesetzt', 'ohne Demo-/Kontaktnummer bleibt „Demo anrufen“ ein Kontaktformular');
check(o.rechtstexteFreigegeben === true, 'B', 'operator.rechtstexteFreigegeben = true', 'Rechtstexte sind nicht fachlich geprüft/freigegeben (Version ' + o.textVersion + ')');
check(c.pricing.confirmed === true, 'B', 'Preise vom Inhaber bestätigt (pricing.confirmed)', 'Preisbestätigung ausstehend (Preise stehen aus site.config.mjs; nicht öffentlich vermerkt)');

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
check(!!c.portal?.url, 'B', 'portal.url gesetzt (Kundenportal erreichbar)', 'Portal nicht angebunden: der Wizard kann nicht zur Registrierung weiterleiten (Env TELVO_PORTAL_URL oder site.config.mjs → portal.url)');
check(!!c.portal?.apiUrl, 'B', 'portal.apiUrl gesetzt (Übergabe-API erreichbar)', 'Server nicht angebunden: der Wizard kann die Angaben nicht übergeben (Env TELVO_API_URL oder site.config.mjs → portal.apiUrl)');
{ const hits = ['index.html', 'einrichtung.html', 'datenschutz.html', 'agb.html', 'avv.html', 'kontakt.html'].filter((f) => /\bZIP\b|Einrichtungspaket|Paket an Telvo|an Telvo senden|Telvo richtet[^<]{0,40}für (?:mich|Sie) ein|a\[download\]|data-download|mailto:/i.test((dist(f) || '').replace(/<script[\s\S]*?<\/script>/g, '')));
  check(hits.length === 0, 'B', 'Kein Text/Element zum alten ZIP-/Paket-Ablauf im Build', `Reste in: ${hits.join(', ')}`); }
check(!!(c.contact.formEndpoint || c.company.email), 'B', 'Kontaktformular hat ein Ziel (formEndpoint oder company.email)', 'Anfragen aus dem Kontaktdialog kämen nirgends an');
check(!!c.callback.endpoint, 'W', 'Testanruf-Dienst angebunden (callback.endpoint)', '„Jetzt Anruf erhalten“ öffnet einen Dialog, der die Nichtverfügbarkeit offen nennt; Testanruf nicht aktiv');
check(c.integrations.verified.length > 0, 'W', 'Mindestens eine Integration verifiziert', 'Integrationen werden korrekt nur als „mögliche Ziele“ dargestellt');
check(!!c.pricing.contractNote, 'W', 'pricing.contractNote (Laufzeit/Kündigung) festgelegt', 'Seite macht keine Aussage zu Vertragslaufzeit/Kündigung; AGB nötig');

// Rechtstexte: alle Seiten müssen existieren, frei von Platzhaltern und ohne Entwurfsblock sein
check(!!c.legal.reviewed, 'B', 'Rechtstexte als rechtlich geprüft markiert (operator.rechtstexteFreigegeben)', 'Impressum, Datenschutz, AGB, AVV und KI-Hinweise sind nicht rechtlich geprüft');
for (const [label, file] of [['Impressum', 'impressum.html'], ['Datenschutzerklärung', 'datenschutz.html'], ['AGB', 'agb.html'], ['AVV', 'avv.html'], ['KI und Aufzeichnung', 'ki-und-aufzeichnung.html'], ['Kontakt', 'kontakt.html'], ['Einrichtungsassistent (Einwilligungstext)', 'einrichtung.html']]) {
  const html = dist(file);
  const n = html ? (html.match(/data-placeholder/g) || []).length : -1;
  const draft = html ? /data-legal-draft/.test(html) : true;
  check(!!html && n === 0 && !draft, 'B', `${label}: vollständig, ohne Platzhalter und Entwurfsstatus`, !html ? `${file} fehlt im Build` : `${file}: ${n} offene Platzhalter${draft ? ', Entwurfsblock sichtbar' : ''}`);
}
check(!!dist('index.html') && /href="\/impressum\.html"/.test(dist('index.html')) && /href="\/ki-und-aufzeichnung\.html"/.test(dist('index.html')) && /href="\/avv\.html"/.test(dist('index.html')), 'B', 'Footer verlinkt alle Rechtsseiten', '');

// Audio-Hinweise
try {
  const m = JSON.parse(readFileSync(path.join(root, 'public/audio/manifest.json'), 'utf8'));
  check(m.review === 'freigegeben', 'W', 'Beispielaufnahmen von Menschen freigegeben', `Manifest-Status: ${m.review} (Hörprüfung durch Menschen steht aus)`);
} catch { check(false, 'W', 'public/audio/manifest.json lesbar'); }

// Build-Ausgabe
const isPreview = /data-preview-banner/.test(dist('index.html') || '');
check(!isPreview, 'B', 'Build ist ein Produktionsbuild (ohne TELVO_PREVIEW)', 'dist/ ist ein Vorschau-Build: nicht produktiv, noindex, Vorschau-Banner');
check(!!dist('index.html'), 'B', 'dist/index.html vorhanden', 'zuerst `node scripts/build.mjs` ausführen');
const idx = dist('index.html') || '';
check(!/data-open-callback/.test(idx) || !!c.callback.endpoint, 'W', 'Kein toter „Anruf erhalten“-Button', 'Button sichtbar, aber ohne callback.endpoint nur mit Hinweisdialog');
check(/<h1[ >]/.test(idx) && /<main /.test(idx) && /class="skip"/.test(idx), 'B', 'Grundstruktur: h1, main, Skip-Link', '');

const line = (t, a) => a.forEach((x) => console.log(`  ${t} ${x}`));
console.log('Telvo Release-Check\n');
if (ok.length) { console.log(`Erfüllt (${ok.length}):`); line('[ok]     ', ok); console.log(''); }
if (warnings.length) { console.log(`Warnungen (${warnings.length}):`); line('[WARNUNG]', warnings); console.log(''); }
if (blockers.length) { console.log(`BLOCKER (${blockers.length}):`); line('[BLOCKER] ', blockers); console.log(`\nNICHT FREIGEGEBEN: ${blockers.length} Blocker offen. Keine Veröffentlichung als „fertig“ melden.`); process.exit(1); }
console.log('Keine Blocker. (Warnungen und rechtliche Prüfung außerhalb dieses Checks bleiben zu bewerten.)');
