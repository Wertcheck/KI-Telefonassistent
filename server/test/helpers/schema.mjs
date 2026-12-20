/* Kleiner JSON-Schema-Prüfer für die in docs/openapi.json verwendeten Merkmale (keine Abhängigkeit):
   $ref, allOf, oneOf, anyOf, type (auch Liste mit "null"), enum, properties, required, items, pattern, minimum/maximum, minLength/maxLength, format (date-time, uuid). */
export function makeValidator(doc) {
  const deref = (s) => { let n = 0; while (s && s.$ref) { if (++n > 20) throw new Error('$ref-Schleife'); const parts = s.$ref.replace(/^#\//, '').split('/'); s = parts.reduce((o, k) => o?.[k], doc); if (!s) throw new Error('$ref unbekannt'); } return s; };
  const typeOk = (t, v) => (t === 'null' ? v === null : t === 'array' ? Array.isArray(v) : t === 'object' ? v !== null && typeof v === 'object' && !Array.isArray(v) : t === 'integer' ? Number.isInteger(v) : t === 'number' ? typeof v === 'number' : typeof v === t);
  function check(schema, v, path, errs) {
    schema = deref(schema); if (!schema || typeof schema !== 'object') return;
    if (schema.allOf) for (const s of schema.allOf) check(s, v, path, errs);
    for (const k of ['oneOf', 'anyOf']) if (schema[k]) {
      const ok = schema[k].filter((s) => { const e = []; check(s, v, path, e); return e.length === 0; }).length;
      if (k === 'oneOf' ? ok !== 1 : ok < 1) errs.push(`${path}: passt nicht zu ${k}`);
    }
    if (schema.type) { const ts = [].concat(schema.type); if (!ts.some((t) => typeOk(t, v))) { errs.push(`${path}: Typ ${JSON.stringify(schema.type)} erwartet, erhalten ${v === null ? 'null' : Array.isArray(v) ? 'array' : typeof v}`); return; } }
    if (schema.enum && !schema.enum.includes(v)) errs.push(`${path}: Wert ${JSON.stringify(v)} nicht in enum`);
    if (typeof v === 'string') {
      if (schema.pattern && !new RegExp(schema.pattern).test(v)) errs.push(`${path}: pattern ${schema.pattern}`);
      if (schema.minLength !== undefined && v.length < schema.minLength) errs.push(`${path}: zu kurz`);
      if (schema.maxLength !== undefined && v.length > schema.maxLength) errs.push(`${path}: zu lang`);
      if (schema.format === 'date-time' && Number.isNaN(Date.parse(v))) errs.push(`${path}: kein Zeitpunkt`);
      if (schema.format === 'uuid' && !/^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i.test(v)) errs.push(`${path}: keine UUID`);
    }
    if (typeof v === 'number') { if (schema.minimum !== undefined && v < schema.minimum) errs.push(`${path}: < minimum`); if (schema.maximum !== undefined && v > schema.maximum) errs.push(`${path}: > maximum`); }
    if (Array.isArray(v) && schema.items) v.forEach((x, i) => check(schema.items, x, `${path}[${i}]`, errs));
    if (v && typeof v === 'object' && !Array.isArray(v)) {
      for (const k of schema.required || []) if (!(k in v)) errs.push(`${path}: Pflichtfeld ${k} fehlt`);
      for (const [k, s] of Object.entries(schema.properties || {})) if (k in v) check(s, v[k], `${path}.${k}`, errs);
    }
  }
  return { deref, validate: (schema, value) => { const errs = []; check(schema, value, '$', errs); return errs; } };
}
