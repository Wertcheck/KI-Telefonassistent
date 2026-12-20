/* Kleiner JSON-Schema-Prüfer (Teilmenge) für Tool-Argumente und strukturierte Modellausgaben. Keine Fremdabhängigkeit.
   Unterstützt: type (auch Liste), enum, properties/required/additionalProperties:false, items, minItems/maxItems, minLength/maxLength, minimum/maximum, pattern.
   Gibt eine Fehlerliste zurück (leer = gültig). Unbekannte Felder sind bei additionalProperties:false ein Fehler (nie stillschweigend durchgereicht). */
const typeOf = (v) => (v === null ? 'null' : Array.isArray(v) ? 'array' : Number.isInteger(v) ? 'integer' : typeof v);
const isType = (v, t) => (t === 'number' ? typeof v === 'number' && Number.isFinite(v) : t === 'integer' ? Number.isInteger(v) : typeOf(v) === t);

export function validate(value, schema, path = '$', errors = []) {
  if (errors.length > 20) return errors;
  const types = schema.type ? [].concat(schema.type) : null;
  if (types && !types.some((t) => isType(value, t))) { errors.push(`${path}: Typ ${typeOf(value)} statt ${types.join('|')}`); return errors; }
  if (schema.enum && !schema.enum.includes(value)) errors.push(`${path}: Wert nicht erlaubt`);
  if (typeof value === 'string') {
    if (schema.minLength != null && value.length < schema.minLength) errors.push(`${path}: zu kurz`);
    if (schema.maxLength != null && value.length > schema.maxLength) errors.push(`${path}: zu lang`);
    if (schema.pattern && !new RegExp(schema.pattern).test(value)) errors.push(`${path}: Format`);
  }
  if (typeof value === 'number') {
    if (schema.minimum != null && value < schema.minimum) errors.push(`${path}: zu klein`);
    if (schema.maximum != null && value > schema.maximum) errors.push(`${path}: zu groß`);
  }
  if (Array.isArray(value)) {
    if (schema.minItems != null && value.length < schema.minItems) errors.push(`${path}: zu wenige Einträge`);
    if (schema.maxItems != null && value.length > schema.maxItems) errors.push(`${path}: zu viele Einträge`);
    if (schema.items) value.slice(0, 100).forEach((v, i) => validate(v, schema.items, `${path}[${i}]`, errors));
  }
  if (value && typeof value === 'object' && !Array.isArray(value) && (schema.properties || schema.additionalProperties === false)) {
    const props = schema.properties || {};
    for (const k of schema.required || []) if (!Object.hasOwn(value, k)) errors.push(`${path}.${k}: fehlt`);
    for (const [k, v] of Object.entries(value)) {
      if (Object.hasOwn(props, k)) validate(v, props[k], `${path}.${k}`, errors);
      else if (schema.additionalProperties === false) errors.push(`${path}.${k}: unbekanntes Feld`);
    }
  }
  return errors;
}
export const isValid = (value, schema) => validate(value, schema).length === 0;
