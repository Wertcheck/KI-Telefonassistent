/* Wissensbasis von Telvo Assist: lädt server/assist/knowledge/*.json beim Start, validiert, versioniert (Inhalts-Hash + Versionsstring) und indexiert.
   Retrieval: lokales, deterministisches BM25 über Abschnitte (deutsche Normalisierung, Stemming-Light, Synonyme, Teilwort-Treffer für Komposita). Keine Fremdabhängigkeit.
   Jeder Eintrag trägt Quelle und Status {verfügbar|vorläufig|nicht verfügbar|geplant}. Öffentliche Sitzungen sehen NUR Einträge mit sichtbarkeit "public". */
import { readFileSync, readdirSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { createHash } from 'node:crypto';
import { terms, fold } from './text.mjs';

export const STATUS = ['verfügbar', 'vorläufig', 'nicht verfügbar', 'geplant'];
export const SICHTBARKEIT = ['public', 'portal'];
const DIR = path.resolve(path.dirname(fileURLToPath(import.meta.url)), 'knowledge');
/** Mindest-Trefferqualität (BM25-Punkte); darunter gilt die Frage als „nicht in der Wissensbasis“. Kalibriert über die Goldfragen (server/test/assist-knowledge.test.mjs). */
export const MIN_SCORE = 1.6;
/** Anteil der Abfragebegriffe, der im Eintrag vorkommen muss (verhindert Zufallstreffer auf einzelne Allerweltswörter). */
export const MIN_COVERAGE = 0.5;
const K1 = 1.4, B = 0.75, PARTIAL = 0.55;

function validateEntry(e, file) {
  const bad = (m) => { throw new Error(`Wissensbasis ${file}: Eintrag „${e?.id}“: ${m}`); };
  if (!e || typeof e !== 'object') bad('kein Objekt');
  if (!/^[a-z0-9-]{3,60}$/.test(e.id || '')) bad('id ungültig');
  if (typeof e.titel !== 'string' || !e.titel) bad('titel fehlt');
  if (typeof e.text !== 'string' || e.text.length < 20 || e.text.length > 2500) bad('text fehlt oder zu lang');
  if (!STATUS.includes(e.status)) bad('status ungültig');
  if (!SICHTBARKEIT.includes(e.sichtbarkeit)) bad('sichtbarkeit ungültig');
  if (typeof e.quelle !== 'string' || !e.quelle) bad('quelle fehlt');
  if (!Array.isArray(e.schluessel) || !e.schluessel.length) bad('schluessel fehlen');
  // „geplant“/„nicht verfügbar“ darf nie als verfügbar formuliert sein: der Text muss die Einschränkung selbst aussprechen.
  if ((e.status === 'geplant' || e.status === 'nicht verfügbar') && !/geplant|nicht verfügbar|nicht angebunden|noch nicht|nicht produktiv|nicht freigegeben|keine|nicht festgelegt|nicht zugesagt|nicht vorgesehen/i.test(e.text)) bad('Status geplant/nicht verfügbar, Text sagt es aber nicht');
}

/** @param {{dir?: string}} [o] */
export function loadKnowledge({ dir = DIR } = {}) {
  const meta = JSON.parse(readFileSync(path.join(dir, 'meta.json'), 'utf8'));
  const entries = [];
  for (const f of readdirSync(dir).filter((x) => x.endsWith('.json') && x !== 'meta.json').sort()) {
    const arr = JSON.parse(readFileSync(path.join(dir, f), 'utf8'));
    if (!Array.isArray(arr)) throw new Error(`Wissensbasis ${f}: Array erwartet`);
    for (const e of arr) { validateEntry(e, f); entries.push(e); }
  }
  const ids = new Set(); for (const e of entries) { if (ids.has(e.id)) throw new Error(`Wissensbasis: doppelte id ${e.id}`); ids.add(e.id); }
  const synonyms = meta.synonyme || {};
  const hash = createHash('sha256').update(JSON.stringify({ meta, entries })).digest('hex');

  // Index
  const docs = entries.map((e) => {
    const body = [e.text, ...(e.rueckfragen || []), ...Object.values(e.beispiele || {})].join(' ');
    const tf = new Map(); let len = 0;
    const add = (list, w) => { for (const t of list) { tf.set(t, (tf.get(t) || 0) + w); len += w; } };
    add(terms(e.titel, synonyms), 3); add(terms(e.schluessel.join(' '), synonyms), 3); add(terms(body, synonyms), 1);
    return { e, tf, len };
  });
  const avg = docs.reduce((a, d) => a + d.len, 0) / Math.max(1, docs.length);
  const df = new Map(); for (const d of docs) for (const t of d.tf.keys()) df.set(t, (df.get(t) || 0) + 1);
  const vocab = [...df.keys()];
  const N = docs.length;
  const idf = (t) => Math.log(1 + (N - (df.get(t) || 0) + 0.5) / ((df.get(t) || 0) + 0.5));
  // Teilwort-Zuordnung: Abfragestamm → passende Vokabelstämme (Komposita, z. B. „regel“ ↔ „konfliktregel“)
  const partial = (q) => (q.length >= 5 ? vocab.filter((t) => t !== q && t.length >= 5 && (t.includes(q) || q.includes(t))) : []);

  function search(query, { visibility = 'public', k = 4, minScore = MIN_SCORE, area = null } = {}) {
    const q = [...new Set(terms(query, synonyms))];
    if (!q.length) return [];
    const scored = [];
    for (const d of docs) {
      if (visibility === 'public' && d.e.sichtbarkeit !== 'public') continue;
      let score = 0, matched = 0;
      for (const t of q) {
        let s = 0;
        const f = d.tf.get(t);
        if (f) s = idf(t) * ((f * (K1 + 1)) / (f + K1 * (1 - B + B * (d.len / avg))));
        else { for (const p of partial(t)) { const fp = d.tf.get(p); if (fp) s = Math.max(s, PARTIAL * idf(p) * ((fp * (K1 + 1)) / (fp + K1 * (1 - B + B * (d.len / avg))))); } }
        if (s > 0) { score += s; matched++; }
      }
      if (area && d.e.area === area) score += 0.8;   // gleicher Bereich: leichter Vorrang, ersetzt keine Textübereinstimmung
      if (matched && matched >= Math.ceil(q.length * MIN_COVERAGE) && score >= minScore) scored.push({ e: d.e, score, matched });
    }
    scored.sort((a, b) => b.score - a.score || a.e.id.localeCompare(b.e.id));
    return scored.slice(0, k).map(({ e, score }) => ({ ...pub(e), score: Math.round(score * 100) / 100 }));
  }
  const pub = (e) => ({ id: e.id, titel: e.titel, status: e.status, quelle: e.quelle, sichtbarkeit: e.sichtbarkeit, text: e.text, ...(e.area ? { area: e.area } : {}), ...(e.rueckfragen ? { rueckfragen: e.rueckfragen } : {}), ...(e.beispiele && Object.keys(e.beispiele).length ? { beispiele: e.beispiele } : {}) });
  const byId = new Map(entries.map((e) => [e.id, e]));
  return {
    version: meta.version, hash, size: entries.length, meta,
    supportText: meta.support?.text || '',
    search,
    get: (id, visibility = 'portal') => { const e = byId.get(id); return e && (visibility === 'portal' || e.sichtbarkeit === 'public') ? pub(e) : null; },
    /** Alle Einträge eines Portalbereichs (Feldbeschreibungen, Hilfe, Beispiele). */
    areaEntries: (area) => entries.filter((e) => e.area === area).map(pub),
    /** Vorlage für einen Vorschlag (Bereich + Branche), nur für den simulierten Treiber und Tests. */
    template: (area, branche) => { const e = entries.find((x) => x.area === area && x.vorlagen); return e ? (e.vorlagen[branche] || e.vorlagen['*'] || null) : null; },
    entries: () => entries.map(pub),
    publicIds: () => entries.filter((e) => e.sichtbarkeit === 'public').map((e) => e.id),
    fold,
  };
}
