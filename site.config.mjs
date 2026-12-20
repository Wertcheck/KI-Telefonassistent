/**
 * Zentrale Konfiguration der Telvo-Website.
 * Alles, was `null` ist, ist noch nicht festgelegt. Die Website verhält sich dann
 * ehrlich: Es werden keine Werte erfunden, betroffene Elemente weichen auf den
 * Kontaktdialog aus oder werden ausgeblendet.
 */
import { readFileSync, existsSync, readdirSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { createHash } from 'node:crypto';

/* Beispielgespräche: volle Skripte aus audio/scripts/*.json; Aufnahmen nur, wenn public/audio/manifest.json
   echte Produktion ausweist (FAKE-Testtöne werden nie eingebunden). */
const here = fileURLToPath(new URL('.', import.meta.url));
const manifest = (() => {
  try {
    const m = JSON.parse(readFileSync(here + 'public/audio/manifest.json', 'utf8'));
    if (String(m.modell).startsWith('FAKE')) return process.env.TELVO_QA_FAKE_AUDIO === '1' ? m : null;      // Testtöne nie ausliefern
    return ['freigegeben', 'technisch-geprueft', 'teilweise-technisch-geprueft'].includes(m.review) || process.env.TELVO_PREVIEW_AUDIO === '1' ? m : null;   // echte Takes erst nach automatischer Prüfung (Hörprüfung durch Menschen: 'freigegeben')
  } catch { return null; }
})();
/* V1 (audio/scripts) = Fassung der veröffentlichten Aufnahmen. V2 (audio/scripts-v2) wird nur verwendet, wenn der Manifest-Eintrag ausdrücklich skript.version 'v2' und den passenden SHA-256 der V2-Datei ausweist –
   so werden V2-Texte nie mit einer V1-Aufnahme (oder umgekehrt) kombiniert. */
const scriptFile = (id, v) => here + `audio/${v === 'v2' ? 'scripts-v2' : 'scripts'}/${id}.json`;
const scriptOf = (id, v = 'v1') => { try { return JSON.parse(readFileSync(scriptFile(id, v), 'utf8')); } catch { return null; } };
const scriptHash = (id, v) => { try { return createHash('sha256').update(JSON.stringify(JSON.parse(readFileSync(scriptFile(id, v), 'utf8')))).digest('hex'); } catch { return null; } };   // kanonisiertes JSON, unabhängig von Zeilenenden
const scriptMatches = (id, g) => { if (!g?.skript) return true; const v = g.skript.version; return (v === 'v1' || v === 'v2') && scriptHash(id, v) === g.skript.sha256; };
const withAudio = (e) => {
  const g = manifest?.gespraeche?.[e.id];
  const sc = scriptOf(e.id, g?.skript?.version === 'v2' ? 'v2' : 'v1');
  const ok = g && existsSync(here + `public/audio/${g.datei}`) && scriptMatches(e.id, g);   // Aufnahme nur, wenn sie zur Skriptfassung gehört
  /* Mit Aufnahme: Transkript = was tatsächlich gesprochen wurde (Assistent live erzeugt), samt Zeitmarken für das Mitlesen. */
  const turns = ok && g.turns?.length ? g.turns : null;
  return { ...e, script: turns ? turns.map((t) => [t.who, t.text]) : sc ? sc.turns.map((t) => [t.who, t.text]) : null,
    times: turns ? turns.map((t) => [t.start, t.end]) : null, peaks: ok ? g.peaks || null : null, ergebnis: sc?.ergebnis || null,
    audioUrl: ok ? `audio/${g.datei}` : null, duration: ok ? g.dauerSekunden : null };
};

const config = {
  siteUrl: process.env.TELVO_SITE_URL || null, // z. B. "https://www.telvo.de" – für Canonical & Open-Graph-Bild
  lang: 'de',
  brand: {
    name: 'Telvo',
    claim: 'KI-Telefonassistent',
    description:
      'Telvo ist Ihr KI-Telefonassistent: Er nimmt Anrufe entgegen, beantwortet Fragen, koordiniert Termine und erfasst Kundenanliegen.',
  },

  /**
   * BETREIBER – einzige Quelle für alle Angaben zum Anbieter (Impressum, Footer, Kontakt, Rechtstexte, spätere Verträge).
   * Aktuell Einzelunternehmen; Wechsel auf UG: `rechtsform` auf 'ug' stellen und die Felder ergänzen (docs/betreiberwechsel.md).
   * `null` = nicht vorhanden/nicht freigegeben. Es werden NIE Werte erfunden: Fehlendes erscheint als „[PLATZHALTER: …]“.
   */
  operator: {
    rechtsform: 'einzelunternehmen',      // 'einzelunternehmen' | 'ug'
    name: null,                           // Einzelunternehmen: vollständiger Name der Inhaberin/des Inhabers (ggf. mit Handelsname); UG: Firma inkl. „(haftungsbeschränkt)“
    handelsname: null,                    // optional: Geschäftsbezeichnung (z. B. „Telvo“), nur wenn rechtlich zulässig/eingetragen
    vertretung: null,                     // Einzelunternehmen: Inhaber:in (Name); UG: vertretungsberechtigte Geschäftsführer:in (Name)
    anschrift: null,                      // { street, zip, city } – ladungsfähige Anschrift
    standort: null,                       // Kurzform für Footer, z. B. „Berlin, Deutschland“
    email: { info: null, kundenservice: null },   // z. B. info@…, kundenservice@… (Adressen erst eintragen, wenn Postfächer existieren)
    telefon: null,                        // { display: '+49 …', tel: '+49…' }
    ustIdNr: null,                        // USt-IdNr. nach § 27a UStG (falls vorhanden)
    register: { gericht: null, nummer: null },    // nur UG: Handelsregister (Registergericht, HRB-Nummer)
    aufsicht: null,                       // zuständige Aufsichtsbehörde bzw. Kammer/Berufsrecht, falls zutreffend
    verantwortlichMStV: null,             // { name, anschrift } nach § 18 Abs. 2 MStV, falls journalistisch-redaktionelle Inhalte angeboten werden
    datenschutzKontakt: null,             // { name, email } – Datenschutzbeauftragte:r oder Ansprechperson für Datenschutz
    gueltigAb: null,                      // ISO-Datum, ab dem diese Betreiberangaben/Textfassung gelten (z. B. '2027-01-01')
    rechtstexteFreigegeben: false,        // erst true, wenn Impressum/Datenschutz/AGB/AVV/KI-Hinweise fachlich geprüft UND alle Platzhalter ersetzt sind
    textVersion: '0.1-entwurf',           // Versionsnummer der Rechtstexte (bei jedem Betreiber- oder Textwechsel erhöhen)
    social: [],                           // [{ label: 'LinkedIn', href: 'https://…' }]
  },

  /** Abgeleitete Sicht auf `operator` (Kompatibilität). Hier nichts pflegen – nur `operator` ändern. */
  company: null,

  /**
   * Kundenportal und Server. PLATZHALTER: leer = nicht konfiguriert (nichts erfinden).
   * Beispiele nur zur Orientierung: url "https://portal.telvo.de/", apiUrl "https://api.telvo.de/api/v1".
   *  - Leer: Der Wizard übergibt nichts, sagt das ehrlich und behält den Entwurf im Browser; es gibt keine Konto-/Login-Links.
   *  - Gesetzt: Der Wizard übergibt die Erstaufnahme anonym an {apiUrl}/onboarding/handover und leitet auf
   *    {url}#/register?handover=<Token> weiter. Der Server muss die Website-Origin per CORS erlauben.
   * Env-Overrides (nur lokale Tests): TELVO_PORTAL_URL, TELVO_API_URL.
   */
  portal: { url: process.env.TELVO_PORTAL_URL || '', apiUrl: process.env.TELVO_API_URL || '' },
  portalUrl: null,   // wird unten aus portal.url abgeleitet (Kompatibilität für Links)
  signupPath: '#/register',
  loginPath: '#/login',

  /** Konto-Login – optional eigene URL; sonst portalUrl + loginPath. Nur anzeigen, wenn es ihn wirklich gibt. */
  loginUrl: null,

  /** Formular-Versand: bevorzugt Endpoint (z. B. Formspree/eigene API), sonst mailto an company.email. */
  contact: { formEndpoint: null },

  /** Einrichtungsassistent (einrichtung.html): reine Erstaufnahme im Browser; Übergabe nur über `portal` (siehe oben). Keine Dateien, kein ZIP. */
  onboarding: {},

  demo: {
    /** Pfad/URL einer echten Aufnahme, z. B. "/audio/beispielgespraech.mp3" (Datei in public/audio/ ablegen). */
    audioUrl: null,
    /** Textalternative/Transkript zur Aufnahme (Barrierefreiheit). */
    transcript: null,
    /** Beispielgespräche als Skript (KEINE Aufnahmen). Echte Aufnahmen später über audioUrl + transcript ersetzen. */
    examples: [
      { id: 'handwerk', label: 'Handwerk', turns: [
        ['ki', 'Guten Tag, Müller Haustechnik, Sie sprechen mit dem digitalen Assistenten. Wie kann ich helfen?'],
        ['an', 'Bei mir tropft der Wasserhahn in der Küche.'],
        ['ki', 'Das klären wir. Wie lautet Ihre Adresse und ist es dringend?'],
        ['an', 'Nicht dringend, Lindenweg 4.'],
        ['ki', 'Danke. Ich notiere Ihr Anliegen und ein Mitarbeiter ruft Sie zurück.'],
      ] },
      { id: 'praxis', label: 'Arztpraxis', turns: [
        ['ki', 'Praxis Dr. Beispiel, digitaler Assistent. Was kann ich für Sie tun?'],
        ['an', 'Ich brauche einen Termin für nächste Woche.'],
        ['ki', 'Gern. Geht es um eine Kontrolle oder ein akutes Anliegen?'],
        ['an', 'Eine Kontrolle.'],
        ['ki', 'Ich nehme Ihren Wunsch auf, die Praxis bestätigt den Termin telefonisch.'],
      ] },
      { id: 'kanzlei', label: 'Kanzlei', turns: [
        ['ki', 'Kanzlei Beispiel, Sie sprechen mit dem digitalen Assistenten. Worum geht es?'],
        ['an', 'Ich möchte eine Erstberatung zu einem Mietrechtsfall.'],
        ['ki', 'Gern. Worum geht es kurz, und wie dringend ist es?'],
        ['an', 'Eine Mieterhöhung, die Frist läuft in zwei Wochen.'],
        ['ki', 'Ich notiere Ihre Anfrage als dringend, die Kanzlei ruft Sie zurück. Eine Rechtsberatung gebe ich nicht.'],
      ] },
      { id: 'immobilien', label: 'Immobilien', turns: [
        ['ki', 'Beispiel Immobilien, digitaler Assistent. Wie kann ich helfen?'],
        ['an', 'Ich würde mir gern die Wohnung in der Gartenstraße ansehen.'],
        ['ki', 'Gern. Wann passt es Ihnen, und mit wie vielen Personen kommen Sie?'],
        ['an', 'Samstagvormittag, zu zweit.'],
        ['ki', 'Danke. Ich gebe den Besichtigungswunsch weiter, das Team bestätigt den Termin.'],
      ] },
      { id: 'onlineshop', label: 'Onlineshop', turns: [
        ['ki', 'Beispiel-Shop, digitaler Assistent. Wie kann ich helfen?'],
        ['an', 'Wo ist meine Bestellung? Sie sollte schon da sein.'],
        ['ki', 'Das schaue ich mir an. Wie lautet Ihre Bestellnummer?'],
        ['an', 'Die liegt mir gerade nicht vor.'],
        ['ki', 'Kein Problem. Ich notiere Ihre Anfrage, der Kundenservice meldet sich mit dem Lieferstatus.'],
      ] },
    ],
  },

  /**
   * Testanruf („Jetzt Anruf erhalten“). Die Seite enthält KEINE Zugangsdaten; sie ruft nur den getrennt
   * betriebenen Rückruf-Dienst (server/) auf. Ohne endpoint ist die Funktion sichtbar, aber deaktiviert.
   */
  callback: {
    endpoint: process.env.TELVO_CALLBACK_ENDPOINT || '',
    consentVersion: '2026-1',   // muss server/config.mjs CONSENT_VERSION entsprechen
    countries: ['DE'],
    scenarios: [['handwerk', 'Handwerk'], ['praxis', 'Arztpraxis'], ['kanzlei', 'Kanzlei'], ['immobilien', 'Immobilien'], ['onlineshop', 'Onlineshop'], ['allgemein', 'Allgemein']],
  },

  /** Rechtstexte: URLs auf externe, rechtlich geprüfte Seiten – sonst werden Platzhalterseiten erzeugt. */
  legal: { imprintUrl: null, privacyUrl: null, termsUrl: null, reviewed: false /* abgeleitet aus operator.rechtstexteFreigegeben */ },
  links: { about: null },

  trust: [
    'Rund um die Uhr einsetzbar',
    'Individuell auf Ihre Abläufe eingerichtet',
    'Datenschutz nach DSGVO',
  ],

  /** Bilder in public/images/. `null` = Bild folgt, es wird ein neutraler Platzhalter gerendert. */
  images: {
    hero: {
      src: '/images/hero-callcenter.webp',
      srcset: '/images/hero-callcenter-800.webp 800w, /images/hero-callcenter.webp 1600w',
      width: 1600,
      height: 899,
      alt: 'Freundliche Mitarbeiterin mit Headset an einem modernen Arbeitsplatz im Callcenter, auf den Monitoren Telvo-Gesprächs- und Kundeninformationen',
    },
    /** Eigener Hochformat-Ausschnitt für Smartphones (nicht das skalierte Desktopbild). */
    heroMobile: { src: '/images/hero-mobile.webp', srcset: '/images/hero-mobile-480.webp 480w, /images/hero-mobile.webp 720w', width: 720, height: 774 },
    howto: {
      src: '/images/hero-callcenter.webp',
      width: 1600,
      height: 899,
      alt: 'Callcenter-Arbeitsplatz mit Telvo-Oberfläche',
      position: '12% 50%',
    },
    industries: {
      handwerk: { src: '/images/branche-handwerk.webp', width: 900, height: 600, alt: 'Handwerker telefoniert gut gelaunt vor seinem Transporter', position: '38% 30%' },
      praxen: null,
      kanzleien: null,
      immobilien: null,
      onlineshops: null,
      dienstleister: null,
    },
  },

  /** Preise zentral. `annual: null` => kein Abrechnungs-Umschalter. */
  pricing: {
    currency: '€',
    annual: null,
    /** Vertragslaufzeit/Kündigung: erst setzen, wenn vom Inhaber festgelegt (z. B. 'Monatlich kündbar.'). null = keine Aussage auf der Seite. */
    contractNote: null,
    /** Interner Status (nie öffentlich angezeigt): erst true, wenn der Inhaber die Preise ausdrücklich bestätigt hat (Release-Check). */
    confirmed: false,
    extraCostsNote:
      'Nicht enthalten sind Telefonie- und KI-Nutzungskosten über das Inklusivvolumen hinaus sowie Kosten für Drittsysteme. Was bei Ihrem Anrufvolumen anfällt, nennen wir Ihnen vorab im Angebot. Alle Preise netto zzgl. gesetzlicher USt., sofern nicht anders angegeben.',
    plans: [
      {
        id: 'starter', name: 'Starter', tagline: 'Für kleine Unternehmen',
        monthly: '99', setup: '499 € einmalig', from: false, limit: 'Bis zu 500 Gesprächsminuten / Monat',
        features: ['Grundlegende Gesprächsführung', 'Eine Standardintegration', 'Basis-Auswertungen (sofern verfügbar)', 'E-Mail-Support'],
        cta: 'Starter anfragen', icon: 'sprout',
      },
      {
        id: 'business', name: 'Business', tagline: 'Für wachsende Unternehmen', featured: true, badge: 'Beliebteste Wahl',
        monthly: '299', setup: '999 € einmalig', from: false, limit: 'Bis zu 2.500 Gesprächsminuten / Monat',
        features: ['Erweiterte Gesprächsabläufe', 'Terminprozesse', 'Bis zu zwei Standardintegrationen', 'Individuelle Wissensbasis', 'Erweiterte Auswertungen', 'Priorisierter Support'],
        cta: 'Business anfragen', icon: 'chart',
      },
      {
        id: 'enterprise', name: 'Enterprise', tagline: 'Für komplexe Anforderungen',
        monthly: '599', setup: 'ab 2.500 € einmalig', from: true, limit: 'Individuelles Gesprächsvolumen',
        features: ['Individuelle Gesprächsabläufe', 'Komplexere Systemintegrationen', 'Mehrere Abteilungen oder Standorte', 'Individuelle Konfiguration', 'Optionale Service-Level-Vereinbarungen', 'Persönliche Betreuung'],
        cta: 'Individuelles Angebot', icon: 'building',
      },
    ],
  },

  /** Nur Einträge in `verified` dürfen als bestehende Integration gelten. Aktuell: keine bestätigt. */
  integrations: {
    verified: [],
    categories: [
      { icon: 'calendar', name: 'Kalender', examples: ['Google Calendar', 'Microsoft Outlook'] },
      { icon: 'users', name: 'CRM', examples: ['HubSpot'] },
      { icon: 'cart', name: 'Shopsysteme', examples: ['Shopify'] },
      { icon: 'calculator', name: 'Buchhaltung', examples: ['Lexoffice', 'DATEV'] },
      { icon: 'layers', name: 'Branchensoftware', examples: ['Praxis-, Kanzlei- und Handwerkssoftware'] },
      { icon: 'code', name: 'Individuelle APIs', examples: ['Eigene Schnittstellen'] },
    ],
  },
};
config.demo.examples = config.demo.examples.map(withAudio);

/* company = abgeleitete Sicht auf operator (nichts doppelt pflegen). */
{
  const o = config.operator;
  const email = o.email?.info || o.email?.kundenservice || null;
  config.company = {
    legalName: o.name || null,
    address: o.anschrift || null,
    location: o.standort || null,
    email,
    phone: o.telefon || null,
    social: o.social || [],
  };
  config.legal.reviewed = o.rechtstexteFreigegeben === true;
  config.portalUrl = config.portal.url || null;
}
export default config;
