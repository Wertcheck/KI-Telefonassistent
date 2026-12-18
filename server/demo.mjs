/* Demo-Assistent: bewusst getrennt von Kundenkonfigurationen. Fiktiver Mandant, keine echten Daten.
   Nutzt das gemeinsame Modell (TelvoModel) – keine branchenspezifische Sonderlogik außer Beispieltexten. */
import '../src/js/telvo-model.js';
const M = globalThis.TelvoModel;

const BRANCH = { handwerk: 'handwerk', praxis: 'praxis', kanzlei: 'kanzlei', immobilien: 'immobilien', onlineshop: 'onlineshop', allgemein: 'andere' };
const DEMO_FIRMA = { handwerk: 'Muster Haustechnik (fiktiv)', praxis: 'Praxis Beispiel (fiktiv)', kanzlei: 'Kanzlei Beispiel (fiktiv)',
  immobilien: 'Beispiel Immobilien (fiktiv)', onlineshop: 'Beispiel-Shop (fiktiv)', allgemein: 'Beispiel GmbH (fiktiv)' };
const CASE = {
  handwerk: 'Schadensmeldung (z. B. tropfender Wasserhahn), Rückrufwunsch und Terminwunsch aufnehmen. Fragen: Was ist passiert, wie dringend, Adresse (nur Ort/PLZ nennen lassen), Wunschzeitraum.',
  praxis: 'Organisatorische Anfrage (Rezept, Termin) und Terminwunsch aufnehmen. Keine medizinische Beratung, keine Diagnosen. Bei Notfall auf 112 verweisen.',
  kanzlei: 'Erstkontakt und Mandatsanfrage aufnehmen: Rechtsgebiet, Kurzbeschreibung, Dringlichkeit, Rückrufzeit. Keine Rechtsberatung.',
  immobilien: 'Besichtigungsanfrage aufnehmen: Objekt, Wunschtermin, Personenzahl, Rückrufweg.',
  onlineshop: 'Bestell- oder Lieferstatus-Anfrage aufnehmen: Anliegen, Bestellnummer (Beispiel), gewünschte Rückmeldung. Keine echten Bestelldaten abrufen.',
  allgemein: 'Allgemeines Anliegen aufnehmen: Worum geht es, wie dringend, Rückrufwunsch.',
};
export const SCENARIO_IDS = Object.keys(BRANCH);

/** Tools, die der Demo-Assistent aufrufen darf (nur strukturierte Erfassung, keine Aktionen nach außen). */
export const TOOLS = [
  { name: 'rueckruf_notieren', description: 'Rückrufwunsch strukturiert festhalten.', parameters: { type: 'object', properties: { anliegen: { type: 'string' }, wunschzeit: { type: 'string' }, dringlichkeit: { enum: ['normal', 'hoch'] } }, required: ['anliegen'] } },
  { name: 'gespraech_zusammenfassen', description: 'Kurze Zusammenfassung am Gesprächsende.', parameters: { type: 'object', properties: { zusammenfassung: { type: 'string' } }, required: ['zusammenfassung'] } },
];

export function buildDemoAssistant(scenario) {
  const id = SCENARIO_IDS.includes(scenario) ? scenario : 'allgemein';
  const model = M.create({ branche: BRANCH[id] });
  model.unternehmen.name = DEMO_FIRMA[id];
  model.verhalten.aufgaben = M.BRANCHEN[BRANCH[id]]?.aufgaben || ['anliegen'];
  model.verhalten.begruessung = `Guten Tag, hier ist der KI-Telefonassistent von Telvo. Ich bin eine künstliche Intelligenz und rufe Sie wie gewünscht für einen kurzen Testanruf an. Haben Sie zwei Minuten?`;
  const instructions = [
    'Du bist der Demo-Assistent von Telvo (KI-Telefonassistent) in einem vom Besucher selbst angeforderten Testanruf.',
    'Stelle dich gleich zu Beginn transparent als KI vor. Behaupte nie, ein Mensch zu sein. Antworte kurz, freundlich, in der Sie-Form, auf Deutsch.',
    `Zeige als Beispiel ein realistisches Anliegen für den fiktiven Betrieb „${model.unternehmen.name}“: ${CASE[id]}`,
    'Stelle Rückfragen, fasse Erfasstes zusammen, schließe sinnvoll ab und biete an, dass sich ein Mensch aus dem Telvo-Team meldet.',
    'Frage nie nach sensiblen Daten (Gesundheit, Zahlungsdaten, Ausweisnummern). Nutze keine echten Kundendaten. Das Gespräch wird nicht aufgezeichnet.',
    'Beende das Gespräch spätestens nach etwa drei Minuten höflich.',
  ].join('\n');
  return { scenario: id, branche: BRANCH[id], model, instructions, tools: TOOLS, disclosure: model.verhalten.begruessung };
}
