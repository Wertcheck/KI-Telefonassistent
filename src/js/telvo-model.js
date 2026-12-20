'use strict';
/**
 * Telvo-Konfigurationsmodell (Schema v3).
 * Gemeinsame Basis für den Einrichtungsassistenten und den geplanten KI-Berater.
 * Reine Funktionen ohne DOM-Zugriff: im Browser als `TelvoModel`, in Node per Import testbar.
 */
(function (root) {
  const SCHEMA_VERSION = 4;   // v3: + unternehmen.einzugsgebiet, Branche „gastronomie“ (additiv zu v2); v4: + verhalten.verabschiedung, verhalten.regeln.{konflikt,rueckruf,ablaeufe} (additiv zu v3)
  const LIMITS = { short: 160, greet: 400, text: 4000, faqs: 30, integr: 12, list: 20, konflikt: 10, ablaeufe: 8, schritte: 8, name: 80, schritt: 240 };
  const DAYS = ['Montag', 'Dienstag', 'Mittwoch', 'Donnerstag', 'Freitag', 'Samstag', 'Sonntag'];

  /** Branchenkatalog: steuert Vorschläge im Assistenten und später den KI-Berater. */
  const BRANCHEN = {
    handwerk: { label: 'Handwerk', icon: 'hammer', vorschlaege: ['Reparatur', 'Wartung', 'Installation', 'Notdienst', 'Kostenvoranschlag'], aufgaben: ['anliegen', 'termine', 'rueckruf'], integr: ['kalender', 'branchensoftware'], leistungen: 'z. B. Elektroinstallation, Heizungswartung, Notdienst: ja/nein', faqs: ['Wie schnell können Sie einen Termin anbieten?', 'Erstellen Sie kostenlose Kostenvoranschläge?', 'In welchem Umkreis sind Sie tätig?', 'Bieten Sie einen Notdienst an?'] },
    praxis: { label: 'Arztpraxis', icon: 'pulse', vorschlaege: ['Terminvergabe', 'Rezeptbestellung', 'Überweisungen', 'Vorsorge', 'Sprechstunden'], aufgaben: ['anliegen', 'fragen', 'termine', 'rueckruf'], integr: ['kalender', 'branchensoftware'], leistungen: 'z. B. Fachgebiete, Sprechstunden, Kassen- und Privatpatienten', faqs: ['Wie vereinbare ich einen Termin?', 'Wie bestelle ich ein Rezept?', 'Welche Unterlagen soll ich mitbringen?', 'Behandeln Sie auch Privatpatienten?'] },
    kanzlei: { label: 'Kanzlei', icon: 'scale', vorschlaege: ['Erstberatung', 'Mandatsanfrage', 'Rechtsgebiete', 'Terminvereinbarung'], aufgaben: ['anliegen', 'fragen', 'termine'], integr: ['kalender', 'crm'], leistungen: 'z. B. Rechtsgebiete, Erstberatung, Honorar', faqs: ['Wie läuft eine Erstberatung ab?', 'Was kostet eine Erstberatung?', 'Auf welche Rechtsgebiete sind Sie spezialisiert?', 'Welche Unterlagen soll ich mitbringen?'] },
    immobilien: { label: 'Immobilien', icon: 'home', vorschlaege: ['Vermietung', 'Verkauf', 'Bewertung', 'Besichtigung'], aufgaben: ['anliegen', 'termine', 'rueckruf'], integr: ['kalender', 'crm'], leistungen: 'z. B. Vermietung, Verkauf, Bewertung, Gebiet', faqs: ['Wie vereinbare ich eine Besichtigung?', 'Welche Objekte haben Sie aktuell?', 'Was kostet Ihre Vermittlung?', 'Welche Unterlagen brauche ich als Interessent?'] },
    onlineshop: { label: 'Onlineshop', icon: 'cart', vorschlaege: ['Bestellstatus', 'Versand', 'Rückgabe', 'Zahlungsarten'], aufgaben: ['fragen', 'anliegen'], integr: ['shop', 'buchhaltung'], leistungen: 'z. B. Sortiment, Versand, Rückgabe, Zahlungsarten', faqs: ['Wo ist meine Bestellung?', 'Wie läuft eine Rückgabe ab?', 'Welche Versandkosten fallen an?', 'Welche Zahlungsarten gibt es?'] },
    gastronomie: { label: 'Gastronomie', icon: 'building', vorschlaege: ['Tischreservierung','Speisekarte','Allergene','Catering'], aufgaben: ['anliegen','fragen','termine'], integr: ['kalender'], leistungen: 'z. B. Küche, Reservierung, Lieferung, Veranstaltungen', faqs: ['Kann ich einen Tisch reservieren?', 'Welche Öffnungszeiten haben Sie?', 'Gibt es vegetarische oder vegane Gerichte?', 'Bieten Sie Catering an?'] },
    dienstleister: { label: 'Dienstleistungen', icon: 'briefcase', vorschlaege: ['Beratung', 'Angebot', 'Projektumsetzung', 'Terminvereinbarung'], aufgaben: ['anliegen', 'fragen', 'termine'], integr: ['kalender', 'crm'], leistungen: 'z. B. Angebote, Ablauf, Preise, Einzugsgebiet', faqs: ['Welche Leistungen bieten Sie an?', 'Wie läuft die Zusammenarbeit ab?', 'Was kostet eine Beauftragung?', 'Wie schnell antworten Sie auf Anfragen?'] },
    andere: { label: 'Weitere Branchen', icon: 'layers', vorschlaege: ['Beratung', 'Terminvereinbarung', 'Auskunft'], aufgaben: ['anliegen', 'fragen'], integr: [], leistungen: 'Was bieten Sie an? Was nicht?', faqs: ['Wie sind Ihre Öffnungszeiten?', 'Wo finde ich Sie?', 'Wie erreiche ich einen Ansprechpartner?', 'Wie läuft eine Anfrage bei Ihnen ab?'] },
  };
  const AUFGABEN = {
    anliegen: 'Anliegen aufnehmen', fragen: 'Fragen beantworten', termine: 'Termine vereinbaren', rueckruf: 'Rückrufe vereinbaren',
  };
  const ESKALATION = { rueckruf: 'Rückruf anbieten', weiterleiten: 'An eine Nummer weiterleiten', mail: 'E-Mail an uns' };
  const TON = { freundlich: 'Freundlich', sachlich: 'Sachlich', locker: 'Locker' };
  const NUMMER = { weiterleitung: 'Bestehende Nummer weiterleiten', neu: 'Neue Nummer', unklar: 'Noch unklar' };
  const INTEGR = { kalender: 'Kalender', crm: 'CRM', shop: 'Shopsystem', buchhaltung: 'Buchhaltung', branchensoftware: 'Branchensoftware', api: 'Eigene Schnittstelle' };
  const RUECKRUF = { nie: 'Keine Rückrufe zusagen', auf_wunsch: 'Rückruf nur auf Wunsch des Anrufers', immer: 'Immer einen Rückruf anbieten' };

  /**
   * Pfade, die ein Berater-Vorschlag ändern darf. `critical` = braucht ausdrückliche Bestätigung
   * des Kunden (Datenschutz, Erreichbarkeit, Weitergabe von Gesprächen).
   */
  const PATCH_PATHS = {
    'unternehmen.adresse': { type: 'text' },
    'unternehmen.einzugsgebiet': { type: 'short' },
    'leistungen': { type: 'text' },
    'verhalten.begruessung': { type: 'greet' },
    'verhalten.verabschiedung': { type: 'greet' },
    // Konfliktregeln: Einträge mit „eskalieren“ führen zur bestehenden Eskalation (verhalten.eskalation) und brauchen deshalb Bestätigung.
    'verhalten.regeln.konflikt': { type: 'konfliktList', criticalIf: (v) => Array.isArray(v) && v.some((x) => x.eskalieren) },
    'verhalten.regeln.rueckruf.modus': { type: 'enum', values: Object.keys(RUECKRUF), critical: true },
    'verhalten.regeln.rueckruf.fenster': { type: 'short' },
    'verhalten.regeln.rueckruf.hinweis': { type: 'greet' },
    'verhalten.regeln.ablaeufe': { type: 'ablaufList' },
    'verhalten.ton': { type: 'enum', values: Object.keys(TON) },
    'verhalten.anrede': { type: 'enum', values: ['sie', 'du'] },
    'verhalten.aufgaben': { type: 'enumList', values: Object.keys(AUFGABEN) },
    'faqs': { type: 'faqList' },
    'integrationenWunsch': { type: 'enumList', values: Object.keys(INTEGR) },
    'verhalten.eskalation.modus': { type: 'enum', values: Object.keys(ESKALATION), critical: true },
    'verhalten.eskalation.ziel': { type: 'short', critical: true },
    'verhalten.aufzeichnung': { type: 'bool', critical: true },
    'rufnummer.variante': { type: 'enum', values: Object.keys(NUMMER), critical: true },
    'rufnummer.bestehendeNummer': { type: 'short', critical: true },
  };

  const str = (v, max) => (typeof v === 'string' ? v.replace(/\u0000/g, '').slice(0, max) : '');
  /** Einzeiliger Text für Regelfelder (v4): Steuerzeichen und Zeilenumbrüche werden zu Leerzeichen, Mehrfach-Leerraum zusammengezogen. Kein HTML-Escaping nötig: Ausgabe immer als Text bzw. als JSON-String. */
  const line = (v, max) => (typeof v === 'string' ? v.replace(/[\u0000-\u001f\u007f-\u009f\u2028\u2029\u202a-\u202e\u2066-\u2069]/g, ' ').replace(/\s+/g, ' ').trim().slice(0, max) : '');
  const konfliktListOf = (v) => (Array.isArray(v) ? v : []).slice(0, LIMITS.konflikt * 3).map((x) => ({ situation: line(x && x.situation, LIMITS.short), reaktion: line(x && x.reaktion, LIMITS.greet), eskalieren: !!x && x.eskalieren === true })).filter((x) => x.situation).slice(0, LIMITS.konflikt);
  const ablaufListOf = (v) => (Array.isArray(v) ? v : []).slice(0, LIMITS.ablaeufe * 3).map((x) => ({ name: line(x && x.name, LIMITS.name), schritte: (Array.isArray(x && x.schritte) ? x.schritte : []).slice(0, LIMITS.schritte * 3).map((s) => line(s, LIMITS.schritt)).filter(Boolean).slice(0, LIMITS.schritte) })).filter((x) => x.name).slice(0, LIMITS.ablaeufe);
  const pick = (v, allowed, fallback) => (allowed.includes(v) ? v : fallback);
  const pickList = (v, allowed) => (Array.isArray(v) ? [...new Set(v.filter((x) => allowed.includes(x)))].slice(0, LIMITS.list) : []);
  const timeOk = (t) => /^([01]\d|2[0-3]):[0-5]\d$/.test(t);

  function create() {
    return {
      schemaVersion: SCHEMA_VERSION,
      erstelltAm: '',
      betreuung: 'selbst',
      unternehmen: { name: '', branche: '', ansprechpartner: '', email: '', telefon: '', website: '', adresse: '', einzugsgebiet: '' },
      leistungen: '',
      oeffnungszeiten: DAYS.map((tag, i) => ({ tag, geoeffnet: i < 5, von: '09:00', bis: '17:00' })),
      faqs: [],
      verhalten: { begruessung: '', verabschiedung: '', ton: 'freundlich', anrede: 'sie', aufgaben: ['anliegen', 'fragen'], eskalation: { modus: 'rueckruf', ziel: '' }, regeln: { konflikt: [], rueckruf: { modus: 'auf_wunsch', fenster: '', hinweis: '' }, ablaeufe: [] }, aufzeichnung: false },
      rufnummer: { variante: 'weiterleitung', bestehendeNummer: '' },
      integrationenWunsch: [],
      integrationenSonstige: '',
      uebergabe: { anliegen: '', wunschzeit: '' },
      dokumente: [],
    };
  }

  /** Bringt beliebige (auch ältere oder manipulierte) Daten in ein gültiges v2-Modell. Nie werfen, nie HTML ausgeben. */
  function normalize(input) {
    const d = input && typeof input === 'object' ? input : {};
    const m = create();
    const u = d.unternehmen || {};
    m.erstelltAm = str(d.erstelltAm, 40);
    m.betreuung = pick(d.betreuung, ['selbst', 'telvo'], 'selbst');
    ['name', 'ansprechpartner', 'email', 'telefon', 'website'].forEach((k) => (m.unternehmen[k] = str(u[k], LIMITS.short)));
    m.unternehmen.adresse = str(u.adresse, LIMITS.text);
    m.unternehmen.einzugsgebiet = str(u.einzugsgebiet, LIMITS.short);
    m.unternehmen.branche = pick(u.branche, Object.keys(BRANCHEN), '');
    m.leistungen = str(d.leistungen, LIMITS.text);
    if (Array.isArray(d.oeffnungszeiten) && d.oeffnungszeiten.length === 7)
      m.oeffnungszeiten = DAYS.map((tag, i) => { const o = d.oeffnungszeiten[i] || {}; return { tag, geoeffnet: !!o.geoeffnet, von: timeOk(o.von) ? o.von : '09:00', bis: timeOk(o.bis) ? o.bis : '17:00' }; });
    m.faqs = (Array.isArray(d.faqs) ? d.faqs : []).slice(0, LIMITS.faqs).map((f) => ({ frage: str(f && f.frage, LIMITS.short), antwort: str(f && f.antwort, LIMITS.text) })).filter((f) => f.frage);
    const v = d.verhalten || {};
    m.verhalten.begruessung = str(v.begruessung, 400);
    m.verhalten.ton = pick(v.ton, Object.keys(TON), 'freundlich');
    m.verhalten.anrede = pick(v.anrede, ['sie', 'du'], 'sie');
    m.verhalten.aufgaben = Array.isArray(v.aufgaben) ? pickList(v.aufgaben, Object.keys(AUFGABEN)) : m.verhalten.aufgaben;
    const e = v.eskalation || {};
    m.verhalten.eskalation = { modus: pick(e.modus, Object.keys(ESKALATION), 'rueckruf'), ziel: str(e.ziel, LIMITS.short) };
    m.verhalten.aufzeichnung = v.aufzeichnung === true;
    m.verhalten.verabschiedung = line(v.verabschiedung, LIMITS.greet);
    const rg = v.regeln && typeof v.regeln === 'object' ? v.regeln : {}, rr = rg.rueckruf && typeof rg.rueckruf === 'object' ? rg.rueckruf : {};
    m.verhalten.regeln = { konflikt: konfliktListOf(rg.konflikt), rueckruf: { modus: pick(rr.modus, Object.keys(RUECKRUF), 'auf_wunsch'), fenster: line(rr.fenster, LIMITS.short), hinweis: line(rr.hinweis, LIMITS.greet) }, ablaeufe: ablaufListOf(rg.ablaeufe) };
    const r = d.rufnummer || {};
    m.rufnummer = { variante: pick(r.variante, Object.keys(NUMMER), 'weiterleitung'), bestehendeNummer: str(r.bestehendeNummer, LIMITS.short) };
    m.integrationenWunsch = pickList(d.integrationenWunsch, Object.keys(INTEGR));
    m.integrationenSonstige = str(d.integrationenSonstige, LIMITS.short);
    const ue = d.uebergabe || {};
    m.uebergabe = { anliegen: str(ue.anliegen, LIMITS.text), wunschzeit: str(ue.wunschzeit, LIMITS.short) };
    m.dokumente = (Array.isArray(d.dokumente) ? d.dokumente : []).slice(0, LIMITS.list).map((x) => ({ datei: str(x && x.datei, 160), groesseBytes: Number(x && x.groesseBytes) > 0 ? Math.floor(Number(x.groesseBytes)) : 0 })).filter((x) => x.datei);
    return m;
  }

  /** Migration: v1 (erste Wizard-Version, Freitext-Felder) -> v2. Unbekannte/neuere Versionen werden normalisiert, nicht geglaubt. */
  function migrate(input) {
    const d = input && typeof input === 'object' ? input : {};
    if (d.schemaVersion === SCHEMA_VERSION) return normalize(d);
    if (d.schemaVersion === 3 || d.schemaVersion === 2) return normalize({ ...d, schemaVersion: SCHEMA_VERSION });   // v2 → v3 → v4 sind rein additiv: neue Felder erhalten Standardwerte, bestehende bleiben unverändert
    if (d.schemaVersion === 1) {
      const labelToId = (obj, label, fb) => Object.keys(obj).find((k) => obj[k] === label || label.indexOf(obj[k]) === 0 || (k === 'rueckruf' && /^Rückruf/.test(label))) || fb;
      const b = Object.keys(BRANCHEN).find((k) => BRANCHEN[k].label === (d.unternehmen || {}).branche || ({ Dienstleister: 'dienstleister', 'Andere Branche': 'andere' })[(d.unternehmen || {}).branche] === k) || '';
      const v = d.verhalten || {};
      const tonText = str(v.tonalitaet, 80);
      return normalize({
        ...d,
        schemaVersion: SCHEMA_VERSION,
        unternehmen: { ...(d.unternehmen || {}), branche: b },
        verhalten: {
          begruessung: v.begruessung, ton: /sachlich/i.test(tonText) ? 'sachlich' : /locker|\(Du\)/i.test(tonText) ? 'locker' : 'freundlich', anrede: /\(Du\)/.test(tonText) ? 'du' : 'sie',
          aufgaben: (Array.isArray(v.aufgaben) ? v.aufgaben : []).map((a) => labelToId(AUFGABEN, String(a), null)).filter(Boolean),
          eskalation: { modus: /weiterleit/i.test((v.eskalation || {}).modus || '') ? 'weiterleiten' : /E-Mail/i.test((v.eskalation || {}).modus || '') ? 'mail' : 'rueckruf', ziel: (v.eskalation || {}).ziel },
          aufzeichnung: v.aufzeichnung,
        },
        rufnummer: { variante: /neue/i.test((d.rufnummer || {}).variante || '') ? 'neu' : /unklar/i.test((d.rufnummer || {}).variante || '') ? 'unklar' : 'weiterleitung', bestehendeNummer: (d.rufnummer || {}).bestehendeNummer },
        integrationenWunsch: [],
        integrationenSonstige: (Array.isArray(d.integrationenWunsch) ? d.integrationenWunsch.join(', ') : ''),
      });
    }
    return normalize(d);
  }

  /** Validierung je Schritt (1-6). Gibt { feld: Meldung } zurück. */
  function validate(m, stepOrAll) {
    const err = {};
    const all = stepOrAll === 'all';
    const mailOk = /^[^@\s]+@[^@\s]+\.[^@\s]+$/.test(m.unternehmen.email);
    if (all || stepOrAll === 1) {
      if (!m.unternehmen.name.trim()) err.firma = 'Bitte geben Sie Ihren Firmennamen an.';
      if (!m.unternehmen.branche) err.branche = 'Bitte wählen Sie eine Branche.';
      if (!m.unternehmen.ansprechpartner.trim()) err.kontakt_name = 'Bitte nennen Sie einen Ansprechpartner.';
      if (!mailOk) err.kontakt_email = 'Bitte geben Sie eine gültige E-Mail-Adresse an.';
      if (m.unternehmen.website && !/^https?:\/\/[^\s]+\.[^\s]+$/i.test(m.unternehmen.website)) err.website = 'Bitte mit https:// beginnen.';
    }
    if (m.betreuung === 'telvo') return err;
    if (all || stepOrAll === 2) {
      if (!m.leistungen.trim()) err.leistungen = 'Bitte beschreiben Sie kurz Ihre Leistungen.';
      m.oeffnungszeiten.forEach((o, i) => { if (o.geoeffnet && o.von >= o.bis) err[`h${i}_to`] = `${o.tag}: Ende muss nach dem Beginn liegen.`; });
    }
    if (all || stepOrAll === 3) { if (!m.verhalten.begruessung.trim()) err.begruessung = 'Bitte legen Sie eine Begrüßung fest.'; }
    if (all || stepOrAll === 4) {
      if (!m.verhalten.aufgaben.length) err.aufgaben = 'Bitte wählen Sie mindestens eine Aufgabe.';
      if (m.verhalten.eskalation.modus !== 'rueckruf' && !m.verhalten.eskalation.ziel.trim()) err.eskal_ziel = 'Bitte geben Sie ein Ziel für die Eskalation an.';
      m.verhalten.regeln.konflikt.forEach((k, i) => { if (!k.reaktion && !k.eskalieren) err[`konflikt_${i}`] = `Konfliktregel ${i + 1}: Bitte beschreiben Sie die Reaktion oder wählen Sie „An die Eskalation übergeben“.`; });
      m.verhalten.regeln.ablaeufe.forEach((a, i) => { if (!a.schritte.length) err[`ablauf_${i}`] = `Ablauf ${i + 1}: Bitte ergänzen Sie mindestens einen Schritt.`; });
    }
    if (all || stepOrAll === 5) { if (m.rufnummer.variante === 'weiterleitung' && !m.rufnummer.bestehendeNummer.trim()) err.nummer_wert = 'Bitte geben Sie Ihre bestehende Nummer an.'; }
    return err;
  }

  const defaultGreeting = (m) => {
    const n = m.unternehmen.name.trim() || 'Ihrem Unternehmen';
    return m.verhalten.anrede === 'du' ? `Hallo, hier ist der digitale Assistent von ${n}. Wie kann ich dir helfen?` : `Guten Tag, hier ist der digitale Assistent von ${n}. Wie kann ich Ihnen helfen?`;
  };

  /** Gruppiert Öffnungszeiten lesbar: "Montag bis Freitag 09:00–17:00 Uhr". */
  function hoursText(m) {
    const groups = [];
    m.oeffnungszeiten.forEach((o, i) => {
      if (!o.geoeffnet) return;
      const g = groups[groups.length - 1];
      if (g && g.von === o.von && g.bis === o.bis && g.last === i - 1) { g.last = i; g.to = o.tag; } else groups.push({ from: o.tag, to: o.tag, von: o.von, bis: o.bis, last: i });
    });
    if (!groups.length) return '';
    return groups.map((g) => `${g.from === g.to ? g.from : `${g.from} bis ${g.to}`} ${g.von} bis ${g.bis} Uhr`).join(', ');
  }

  /**
   * Gesprächsvorschau aus der Konfiguration. SIMULATION: Textbausteine, keine KI, keine Sprachausgabe.
   * Gibt [{ wer: 'assistent'|'anrufer', text }] zurück.
   */
  function previewScript(m) {
    const sie = m.verhalten.anrede !== 'du';
    const t = (a, b) => (sie ? a : b);
    const out = [];
    out.push({ wer: 'assistent', text: m.verhalten.begruessung.trim() || defaultGreeting(m) });
    const hours = hoursText(m);
    if (m.verhalten.aufgaben.includes('fragen')) {
      out.push({ wer: 'anrufer', text: 'Wie sind Ihre Öffnungszeiten?' });
      out.push({ wer: 'assistent', text: hours ? `Wir sind ${hours} für Sie da.` : t('Dazu liegen mir keine Angaben vor. Ich notiere Ihre Frage gern.', 'Dazu habe ich keine Angaben. Ich notiere deine Frage gern.') });
      const faq = m.faqs.find((f) => f.antwort.trim());
      if (faq) { out.push({ wer: 'anrufer', text: faq.frage }); out.push({ wer: 'assistent', text: faq.antwort.trim().slice(0, 300) }); }
      else if (m.leistungen.trim()) { out.push({ wer: 'anrufer', text: 'Was bieten Sie an?' }); out.push({ wer: 'assistent', text: m.leistungen.trim().split(/\n+/).slice(0, 2).join('. ').slice(0, 300) }); }
    }
    if (m.verhalten.aufgaben.includes('termine')) {
      out.push({ wer: 'anrufer', text: 'Ich möchte einen Termin vereinbaren.' });
      out.push({ wer: 'assistent', text: t('Gern. Wie lautet Ihr Name, und wann passt es Ihnen?', 'Gern. Wie heißt du, und wann passt es dir?') + ' Ich gebe Ihren Wunsch weiter.'.replace('Ihren', t('Ihren', 'deinen')) });
    }
    const kf = m.verhalten.regeln.konflikt.find((k) => k.reaktion);
    if (kf) { out.push({ wer: 'anrufer', text: `Situation: ${kf.situation}` }); out.push({ wer: 'assistent', text: kf.reaktion }); }
    const rc = m.verhalten.regeln.rueckruf;
    if (rc.modus === 'immer' || rc.hinweis) { out.push({ wer: 'anrufer', text: 'Kann mich jemand zurückrufen?' }); out.push({ wer: 'assistent', text: rc.hinweis || t('Gern, ich notiere Ihre Rufnummer und Ihr Anliegen.', 'Gern, ich notiere deine Rufnummer und dein Anliegen.') }); }
    out.push({ wer: 'anrufer', text: 'Können Sie mir bei einem Sonderfall helfen?' });
    const z = m.verhalten.eskalation;
    out.push({ wer: 'assistent', text: z.modus === 'weiterleiten' ? t('Das kann ich nicht sicher beantworten. Ich verbinde Sie weiter.', 'Das kann ich nicht sicher beantworten. Ich verbinde dich weiter.') : z.modus === 'mail' ? t('Das kann ich nicht sicher beantworten. Ich informiere das Team per E-Mail, Sie hören von uns.', 'Das kann ich nicht sicher beantworten. Ich informiere das Team per E-Mail, du hörst von uns.') : t('Das kann ich nicht sicher beantworten. Ich notiere Ihr Anliegen und wir rufen Sie zurück.', 'Das kann ich nicht sicher beantworten. Ich notiere dein Anliegen und wir rufen dich zurück.') });
    if (m.verhalten.verabschiedung) { out.push({ wer: 'anrufer', text: 'Danke, das war alles.' }); out.push({ wer: 'assistent', text: m.verhalten.verabschiedung }); }
    return out;
  }

  function wissensbasis(m) {
    const L = [`# Wissensbasis ${m.unternehmen.name}`, '', `Branche: ${(BRANCHEN[m.unternehmen.branche] || {}).label || ''}`, ''];
    if (m.unternehmen.adresse) L.push('## Standort', m.unternehmen.adresse, '');
    if (m.unternehmen.einzugsgebiet) L.push('## Einzugsgebiet', m.unternehmen.einzugsgebiet, '');
    L.push('## Leistungen und Produkte', m.leistungen, '', '## Öffnungszeiten');
    m.oeffnungszeiten.forEach((o) => L.push(`- ${o.tag}: ${o.geoeffnet ? `${o.von} – ${o.bis} Uhr` : 'geschlossen'}`));
    L.push('');
    if (m.faqs.length) { L.push('## Häufige Fragen', ''); m.faqs.forEach((f) => L.push(`**${f.frage}**`, f.antwort || '(Antwort fehlt noch)', '')); }
    const rg = m.verhalten.regeln;
    if (rg.konflikt.length) { L.push('## Konfliktregeln', ''); rg.konflikt.forEach((k) => L.push(`- Situation: ${k.situation} → ${k.eskalieren ? 'Übergabe an die Eskalation' : k.reaktion}${k.eskalieren && k.reaktion ? ` (${k.reaktion})` : ''}`)); L.push(''); }
    if (rg.ablaeufe.length) { L.push('## Abläufe', ''); rg.ablaeufe.forEach((a) => { L.push(`**${a.name}**`); a.schritte.forEach((s, i) => L.push(`${i + 1}. ${s}`)); L.push(''); }); }
    if (m.unternehmen.website) L.push('## Website', m.unternehmen.website, '');
    if (m.dokumente.length) L.push('## Hochgeladene Dokumente', ...m.dokumente.map((d) => `- ${d.datei}`), '');
    return L.join('\n');
  }

  /* ---------- Berater-Vorschläge (Patch-Schnittstelle) ---------- */
  const getAt = (m, path) => path.split('.').reduce((o, k) => (o == null ? o : o[k]), m);
  const setAt = (m, path, val) => { const k = path.split('.'); const last = k.pop(); const o = k.reduce((x, p) => x[p], m); o[last] = val; };
  const coerce = (rule, value) => {
    switch (rule.type) {
      case 'text': return typeof value === 'string' ? str(value, LIMITS.text) : undefined;
      case 'greet': return typeof value === 'string' ? str(value, LIMITS.greet) : undefined;
      case 'short': return typeof value === 'string' ? str(value, LIMITS.short) : undefined;
      case 'bool': return typeof value === 'boolean' ? value : undefined;
      case 'enum': return rule.values.includes(value) ? value : undefined;
      case 'enumList': return Array.isArray(value) ? pickList(value, rule.values) : undefined;
      case 'konfliktList': return Array.isArray(value) ? konfliktListOf(value) : undefined;
      case 'ablaufList': return Array.isArray(value) ? ablaufListOf(value) : undefined;
      case 'faqList': return Array.isArray(value) ? value.slice(0, LIMITS.faqs).map((f) => ({ frage: str(f && f.frage, LIMITS.short), antwort: str(f && f.antwort, LIMITS.text) })).filter((f) => f.frage) : undefined;
      default: return undefined;
    }
  };
  /** Prüft Vorschläge: erlaubte Pfade, gültige Werte. Gibt Vorschläge mit `ok`, `critical`, `alt` (aktueller Wert) zurück. Ändert nichts. */
  function reviewPatch(m, ops) {
    return (Array.isArray(ops) ? ops : []).slice(0, 50).map((op, i) => {
      const rule = op && typeof op.path === 'string' && Object.hasOwn(PATCH_PATHS, op.path) ? PATCH_PATHS[op.path] : undefined;
      const value = rule ? coerce(rule, op.wert) : undefined;
      return { index: i, path: op && op.path, wert: value, alt: rule ? getAt(m, op.path) : undefined, grund: str(op && op.grund, 300), ok: !!rule && value !== undefined, critical: !!(rule && (rule.critical || (value !== undefined && rule.criticalIf && rule.criticalIf(value)))) };
    });
  }
  /** Wendet nur bestätigte Vorschläge an. Kritische Pfade brauchen `bestaetigt` (Set von Indizes) – sonst werden sie übersprungen. */
  function applyPatch(m, ops, bestaetigt) {
    const ok = bestaetigt instanceof Set ? bestaetigt : new Set(bestaetigt || []);
    const next = normalize(JSON.parse(JSON.stringify(m)));
    const log = [];
    reviewPatch(m, ops).forEach((r) => {
      if (!r.ok) return log.push({ index: r.index, angewendet: false, grund: 'ungültig' });
      if (!ok.has(r.index)) return log.push({ index: r.index, angewendet: false, grund: 'nicht bestätigt' });
      setAt(next, r.path, r.wert); log.push({ index: r.index, angewendet: true });
    });
    return { modell: normalize(next), log };
  }

  const api = { SCHEMA_VERSION, LIMITS, DAYS, BRANCHEN, AUFGABEN, ESKALATION, TON, NUMMER, INTEGR, RUECKRUF, PATCH_PATHS, create, normalize, migrate, validate, defaultGreeting, hoursText, previewScript, wissensbasis, reviewPatch, applyPatch };
  root.TelvoModel = api;
})(typeof globalThis !== 'undefined' ? globalThis : this);
