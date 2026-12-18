/**
 * Zentrale Konfiguration der Telvo-Website.
 * Alles, was `null` ist, ist noch nicht festgelegt. Die Website verhält sich dann
 * ehrlich: Es werden keine Werte erfunden, betroffene Elemente weichen auf den
 * Kontaktdialog aus oder werden ausgeblendet.
 */
export default {
  siteUrl: null, // z. B. "https://www.telvo.de" – für Canonical & Open-Graph-Bild
  lang: 'de',
  brand: {
    name: 'Telvo',
    claim: 'KI-Telefonassistent',
    description:
      'Telvo ist Ihr KI-Telefonassistent: Er nimmt Anrufe entgegen, beantwortet Fragen, koordiniert Termine und erfasst Kundenanliegen.',
  },

  company: {
    legalName: null, // Firmenname laut Impressum
    address: null, // { street, zip, city }
    location: null, // Kurzform für Footer, z. B. "Berlin, Deutschland"
    email: null, // Kontakt-E-Mail
    phone: null, // { display: '+49 30 …', tel: '+4930…' } – Demo- und Kontaktnummer
    social: [], // [{ label: 'LinkedIn', href: 'https://…' }]
  },

  /** Konto-Login – nur anzeigen, wenn es ihn wirklich gibt. */
  loginUrl: null,

  /** Formular-Versand: bevorzugt Endpoint (z. B. Formspree/eigene API), sonst mailto an company.email. */
  contact: { formEndpoint: null },

  /**
   * Selbsteinrichtung (einrichtung.html). `transport`:
   *  - 'download'  : Paket wird im Browser erzeugt und heruntergeladen (+ E-Mail-Vorlage, wenn company.email gesetzt)
   *  - 'endpoint'  : zusätzlich Direktversand (multipart POST) an `endpoint` – für den späteren eigenen Server
   */
  onboarding: { transport: 'download', endpoint: null, maxFileMB: 10, maxFiles: 10, maxTotalMB: 40 },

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
      { id: 'praxis', label: 'Praxis', turns: [
        ['ki', 'Praxis Dr. Beispiel, digitaler Assistent. Was kann ich für Sie tun?'],
        ['an', 'Ich brauche einen Termin für nächste Woche.'],
        ['ki', 'Gern. Geht es um eine Kontrolle oder ein akutes Anliegen?'],
        ['an', 'Eine Kontrolle.'],
        ['ki', 'Ich nehme Ihren Wunsch auf, die Praxis bestätigt den Termin telefonisch.'],
      ] },
    ],
  },

  /** Rechtstexte: URLs auf externe, rechtlich geprüfte Seiten – sonst werden Platzhalterseiten erzeugt. */
  legal: { imprintUrl: null, privacyUrl: null, termsUrl: null },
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
