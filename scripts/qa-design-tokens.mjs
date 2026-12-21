/* Kontrastprüfung aller Token-Paare (Text auf Hintergrund ≥ 4.5:1, UI/große Schrift ≥ 3:1) direkt aus src/styles/tokens.css.
   Aufruf: node scripts/qa-design-tokens.mjs [--md]   (--md gibt die Markdown-Tabelle für docs/design-system.md aus; Exit 1 bei Verstoß) */
import { readFileSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const css = readFileSync(path.join(root, 'src/styles/tokens.css'), 'utf8');
const raw = {};
for (const m of css.matchAll(/(--[a-z0-9-]+)\s*:\s*([^;]+);/g)) raw[m[1]] = m[2].trim();
const val = (n, d = 0) => { let v = raw[n]; if (v == null || d > 8) throw new Error('Token fehlt: ' + n); const r = v.match(/^var\((--[a-z0-9-]+)\)$/); return r ? val(r[1], d + 1) : v; };
const rgb = (h) => { if (h.startsWith('rgba')) { const [r, g, b, a] = h.match(/[\d.]+/g).map(Number); return { r, g, b, a }; } const x = h.replace('#', ''); return { r: parseInt(x.slice(0, 2), 16), g: parseInt(x.slice(2, 4), 16), b: parseInt(x.slice(4, 6), 16), a: 1 }; };
const lum = ({ r, g, b }) => { const f = (v) => { v /= 255; return v <= .03928 ? v / 12.92 : ((v + .055) / 1.055) ** 2.4; }; return .2126 * f(r) + .7152 * f(g) + .0722 * f(b); };
const over = (fg, bg) => ({ r: fg.r * fg.a + bg.r * (1 - fg.a), g: fg.g * fg.a + bg.g * (1 - fg.a), b: fg.b * fg.a + bg.b * (1 - fg.a), a: 1 });
const ratio = (fgN, bgN) => { const bg = rgb(val(bgN)); const fg = over(rgb(val(fgN)), bg); const a = lum(fg), b = lum(bg); return (Math.max(a, b) + .05) / (Math.min(a, b) + .05); };

/* [Vordergrund, Hintergrund, Mindestwert, Verwendung] – 4.5 = Text, 3 = UI-Element / große Schrift */
const T = 4.5, U = 3;
const surfaces = ['--bg', '--bg-subtle', '--bg-muted', '--bg-tint'];
const P = [];
for (const s of surfaces) {
  P.push(['--fg', s, T, 'Fließtext, Überschriften']);
  P.push(['--fg-muted', s, T, 'sekundärer Text']);
  P.push(['--fg-subtle', s, T, 'Metazeilen, Platzhalter']);
  P.push(['--fg-brand', s, T, 'Links, Marken-Text']);
  P.push(['--focus', s, U, 'Fokusring']);
  P.push(['--border-input', s, U, 'Eingabefeld-Rahmen / Checkbox']);
}
P.push(['--fg-on-inverse', '--bg-inverse', T, 'Text auf Marken-Fläche (Primärbutton)']);
P.push(['--fg-on-inverse-muted', '--bg-inverse', T, 'sekundärer Text auf Marken-Fläche']);
P.push(['--focus-inverse', '--bg-inverse', U, 'Fokusring auf Dunkel']);
P.push(['--fg-on-inverse', '--bg-inverse-2', T, 'Text auf Dunkel (Toast)']);
P.push(['--fg-on-inverse', '--brand-600', T, 'Weiß auf Brand-600 (Button „green“)']);
P.push(['--brand-500', '--bg', U, 'Brand-500 nur für Icons/Grafik/große Schrift']);
for (const k of ['success', 'warning', 'error', 'info']) {
  P.push([`--${k}-fg`, `--${k}-bg`, T, `${k}: Text auf Fläche (Alert, Badge)`]);
  P.push([`--${k}-fg`, '--bg', T, `${k}: Text auf Weiß (Fehlermeldung)`]);
  P.push([`--${k}-border`, `--${k}-bg`, 1.0, `${k}: Rahmen (dekorativ, kein Mindestwert)`]);
  P.push(['--fg-on-inverse', `--${k}-solid`, T, `${k}: Weiß auf Vollfläche (Danger-Button, Badge solid)`]);
  P.push([`--${k}-solid`, '--bg', U, `${k}: Vollfarbe als Icon/Rahmen auf Weiß`]);
}
const rows = P.map(([f, b, min, use]) => { const r = ratio(f, b); return { f, b, min, use, r, ok: r >= min }; });
const fail = rows.filter((x) => !x.ok);
if (process.argv.includes('--md')) {
  console.log('| Vordergrund | Hintergrund | Verwendung | Kontrast | Soll | Ergebnis |\n|---|---|---|---|---|---|');
  for (const x of rows) console.log(`| \`${x.f}\` ${val(x.f)} | \`${x.b}\` ${val(x.b)} | ${x.use} | ${x.r.toFixed(2)}:1 | ${x.min > 1 ? '≥ ' + x.min : '–'} | ${x.ok ? 'bestanden' : '**FEHLER**'} |`);
} else {
  for (const x of rows) if (!x.ok) console.log(`FEHLER ${x.f} auf ${x.b}: ${x.r.toFixed(2)} < ${x.min} (${x.use})`);
  console.log(`Token-Kontrast: ${rows.length - fail.length}/${rows.length} Paare bestanden`);
}
process.exit(fail.length ? 1 : 0);
