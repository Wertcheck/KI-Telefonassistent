/* Lädt das gemeinsame Konfigurationsmodell (src/js/telvo-model.js, UMD) für den Server. Die Validierung auf dem Server ist verbindlich;
   Web (und später die App) nutzen denselben Code bzw. das daraus abgeleitete Schema nur zur Vorab-Rückmeldung. */
import { readFileSync } from 'node:fs';
import vm from 'node:vm';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const file = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../../src/js/telvo-model.js');
const ctx = { }; vm.createContext(ctx); vm.runInContext(readFileSync(file, 'utf8'), ctx, { filename: file });
export const TelvoModel = ctx.TelvoModel;
if (!TelvoModel) throw new Error('TelvoModel konnte nicht geladen werden.');

const clone = (o) => JSON.parse(JSON.stringify(o));

/** Normalisiert beliebige Eingaben zu einem gültigen Modell (nie werfen) – tiefe Kopie, damit Ergebnisse unabhängig vom VM-Kontext sind. */
export const normalizeModel = (input) => clone(TelvoModel.normalize(input));
/** Alle Schritte prüfen; `{ ok, errors }`. */
export function validateModel(model) {
  const m = TelvoModel.normalize(model), errors = clone(TelvoModel.validate(m, 'all'));
  return { ok: Object.keys(errors).length === 0, errors, model: clone(m) };
}
/** Neues Modell mit Vorgaben aus Registrierungsdaten und Branchenvorlage (nur wenn der Entwurf leer ist). */
export function initialModel(draft, { email = '', name = '', company = '' } = {}) {
  const m = normalizeModel(draft && typeof draft === 'object' ? draft : TelvoModel.create());
  if (!m.unternehmen.email) m.unternehmen.email = email;
  if (!m.unternehmen.ansprechpartner) m.unternehmen.ansprechpartner = name;
  if (!m.unternehmen.name) m.unternehmen.name = company;
  return m;
}
export const previewScript = (model) => clone(TelvoModel.previewScript(TelvoModel.normalize(model)));
export const hoursText = (model) => TelvoModel.hoursText(TelvoModel.normalize(model));
export const SCHEMA_VERSION = TelvoModel.SCHEMA_VERSION;
