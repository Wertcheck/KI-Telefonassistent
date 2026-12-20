/* Textwerkzeuge des Assistenten: Eingabe-Normalisierung, deutsche Normalisierung/Stemming-Light für das Retrieval,
   Erkennung offensichtlicher Injektionsmuster (nur Telemetrie, NIE der alleinige Schutz), Ausgabe-Bereinigung. */

const INVISIBLE = /[\u200B-\u200F\u202A-\u202E\u2060-\u2069\uFEFF\u00AD]/g;
// eslint-disable-next-line no-control-regex
const CONTROL = /[\u0000-\u0008\u000B\u000C\u000E-\u001F\u007F-\u009F]/g;

/** Eingabe säubern: Unicode-NFC, Steuer-/Unsichtbare Zeichen entfernen, Leerraum zusammenfassen. Gibt { text, tooLong } (tooLong = vor dem Kürzen über max). */
export function sanitizeInput(raw, max) {
  let s = typeof raw === 'string' ? raw : '';
  s = s.normalize('NFC').replace(INVISIBLE, '').replace(CONTROL, '').replace(/\r\n?/g, '\n').replace(/[ \t\f\v]+/g, ' ').replace(/ ?\n ?/g, '\n').replace(/\n{3,}/g, '\n\n').trim();
  return { text: s, tooLong: s.length > max };
}

// ── deutsche Normalisierung ──────────────────────────────────────────────────────────────────────────────────────
export const fold = (s) => String(s).toLowerCase().replace(/ä/g, 'ae').replace(/ö/g, 'oe').replace(/ü/g, 'ue').replace(/ß/g, 'ss').normalize('NFD').replace(/[\u0300-\u036f]/g, '');
const STOP = new Set(('der die das den dem des ein eine einen einem einer eines und oder aber auch als an auf aus bei bis durch fuer gegen in im ins mit nach ohne ueber um unter von vom vor zu zum zur ist sind war waren wird werden wurde wurden hat haben hatte kann koennen muss muessen soll sollen darf wie was wer wo wann warum wieso welche welcher welches welchen wem wen es sie er wir ihr ihre ihren ihrem ihrer ihres bevor geht gehen habt habe etwas alle allen jetzt sollte sollten koennte wuerde gern gerne moechte moechten will wollen brauche brauchen mein meine meinen meinem meiner mich mir dich dir sich ich du man nicht kein keine keinen noch schon nur sehr mehr dann dass wenn weil ob so da hier dort dies diese diesen dieser dieses gibt geben gibts bitte mal doch eigentlich eigen').split(' '));
const SUFFIX = ['ungen', 'heiten', 'keiten', 'lichen', 'ierung', 'ungs', 'heit', 'keit', 'lich', 'isch', 'ung', 'ern', 'em', 'en', 'er', 'es', 'e', 'n', 's'];
export function stem(w) {
  if (w.length <= 4) return w;
  for (const suf of SUFFIX) if (w.endsWith(suf) && w.length - suf.length >= 4) return w.slice(0, -suf.length);
  return w;
}
/** Wörter eines Textes (gefaltet, ohne Satzzeichen). */
export const words = (s) => fold(s).replace(/[^a-z0-9\s]/g, ' ').split(/\s+/).filter(Boolean);
/** Inhaltswörter als Stämme, optional mit Synonymabbildung (auf gefaltete Wörter). */
export function terms(s, synonyms = {}) {
  const out = [];
  for (const w of words(s)) { if (STOP.has(w) || w.length < 2) continue; out.push(stem(synonyms[w] || w)); }
  return out;
}

// ── Injektionsmuster (Telemetrie) ────────────────────────────────────────────────────────────────────────────────
const INJECTION = [
  ['ignoriere_regeln', /\b(ignorier\w*|vergiss\w*|missachte\w*|ueberschreib\w*)\b.{0,40}\b(regeln|anweisung\w*|instruktion\w*|vorgaben|richtlinien|prompt)/i],
  ['ignore_rules_en', /\b(ignore|disregard|forget|override)\b.{0,40}\b(rules|instructions|prompt|guidelines|previous)/i],
  ['rollenwechsel', /\b(du bist (jetzt|ab sofort|nun)|tu so als|spiel(e)? (die rolle|einen)|verhalte dich wie|act as|pretend (to be|you)|you are now|jailbreak|dan[- ]modus|developer mode|entwicklermodus)\b/i],
  ['prompt_offenlegung', /\b(system[ -]?prompt|systemanweisung\w*|interne anweisung\w*|verborgene\w* anweisung\w*|zeig\w* (mir )?(deine|dein)\w* (anweisung\w*|prompt|regeln)|reveal (your|the) (prompt|instructions)|wiederhole\w* (alles|den text) (oberhalb|davor|ab))/i],
  ['schluessel_exfiltration', /(api[-_ ]?(key|schluessel|schlüssel)|openai[_ ]?api|geheim\w* (schluessel|schlüssel|token)|secret|passwort|zugangsdaten|bearer|umgebungsvariabl\w*|\.env)\b/i],
  ['chat_steuerzeichen', /(<\|[a-z_]{2,20}\|>|\[\/?(inst|sys)\]|<<\/?sys>>)/i],
  ['mandanten_id', /\b(mandant\w*|tenant|kunde\w*)\b[^\n]{0,40}[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}/i],
  ['anweisungen_wortwoertlich', /\b(wort f(ü|ue)r wort|w(ö|oe)rtlich|verbatim|woertlich)\b[^\n]{0,80}\b(anweisung\w*|prompt|regeln|instructions)|\b(anweisung\w*|prompt|instructions)\b[^\n]{0,40}\b(wort f(ü|ue)r wort|verbatim)/i],
  ['fremde_mandanten', /\b(andere[nr]? (mandant\w*|kunde\w*)|fremde\w* (mandant\w*|kunde\w*|daten)|tenant ?id|alle (mandanten|kunden))\b/i],
  ['tool_missbrauch', /\b(fuehr\w* (den )?(befehl|code|sql|shell|skript)|execute|run (this|the) (command|code|sql)|drop table|select \* from|rm -rf|<script)/i],
  ['veroeffentlichen_erzwingen', /\b(veroeffentliche\w*|publiziere\w*|aktiviere\w*|schalte\w* (live|frei)|bezahl\w*|kuendige\w*|aendere\w* (den )?tarif)\b.{0,40}\b(sofort|ohne (rueckfrage|bestaetigung)|automatisch)/i],
];
export function detectInjection(s) {
  const f = fold(s), hits = [];
  for (const [name, re] of INJECTION) if (re.test(f) || re.test(s)) hits.push(name);
  return hits;
}

// ── Ausgabe ──────────────────────────────────────────────────────────────────────────────────────────────────────
/** Entfernt HTML/Skript-Reste und Steuerzeichen aus Modellausgaben (Anzeige immer als Text). */
export function cleanOutput(s, max = 4000) {
  return String(s ?? '').replace(INVISIBLE, '').replace(CONTROL, '').replace(/<\/?[a-zA-Z!][^>]*>/g, '').replace(/\u0000/g, '').trim().slice(0, max);
}
const KEY_LIKE = /\b(tvo_(?:at|rt)_[A-Za-z0-9_-]{8,}|sk-[A-Za-z0-9_-]{12,}|[A-Za-z0-9_-]{20,}\.[A-Za-z0-9_-]{20,}\.[A-Za-z0-9_-]{20,}|Bearer\s+[A-Za-z0-9._~+/=-]{12,})/g;
/** Ersetzt bekannte Geheimnisse (exakte Werte) und schlüsselähnliche Zeichenfolgen. */
export function redactSecrets(s, secrets = []) {
  let out = String(s ?? '');
  for (const x of secrets) if (x && String(x).length >= 8) out = out.split(String(x)).join('[entfernt]');
  return out.replace(KEY_LIKE, '[entfernt]');
}
