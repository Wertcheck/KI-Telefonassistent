/* Minimaler, abhängigkeitsfreier CSS-Verkleinerer für den Build (nur dist/, die Quellen bleiben lesbar):
   entfernt Kommentare, kürzt Leerraum um { } ; , > und das letzte ; vor }; Zeichenketten und url(...) bleiben unverändert. */
export function minifyCss(css) {
  let out = '', i = 0; const n = css.length;
  const push = (s) => { out += s; };
  while (i < n) {
    const c = css[i];
    if (c === '/' && css[i + 1] === '*') { const j = css.indexOf('*/', i + 2); i = j < 0 ? n : j + 2; continue; }
    if (c === '"' || c === "'") { let j = i + 1; while (j < n && css[j] !== c) j += css[j] === '\\' ? 2 : 1; push(css.slice(i, j + 1)); i = j + 1; continue; }
    if (c === 'u' && css.startsWith('url(', i)) { const j = css.indexOf(')', i); push(css.slice(i, j + 1)); i = j + 1; continue; }
    if (/\s/.test(c)) { let j = i; while (j < n && /\s/.test(css[j])) j++; const prev = out[out.length - 1], next = css[j]; if (prev !== undefined && !'{};,>'.includes(prev) && next !== undefined && !'{};,>'.includes(next) && !(next === '/' && css[j + 1] === '*')) push(' '); i = j; continue; }
    if (c === '}' && out.endsWith(';')) out = out.slice(0, -1);
    push(c); i++;
  }
  return out.trim() + '\n';
}
