// Link-Crawler (ohne Browser, ohne Abhängigkeiten): prüft in dist/*.html alle href/src/action: interne Dateien (404), Anker (#id), mailto:/tel:-Syntax, leere/tote Links (href="#", javascript:).
// Aufruf: node scripts/qa-links.mjs [dist]   (nach node scripts/build.mjs). Exit 1 bei Fund.
import { readdir, readFile, stat } from 'node:fs/promises';
import path from 'node:path';
const dist = path.resolve(process.argv[2] || 'dist');
const pages = (await readdir(dist)).filter((f) => f.endsWith('.html'));
const ids = new Map(); const htmls = new Map();
for (const p of pages) { const h = await readFile(path.join(dist, p), 'utf8'); htmls.set(p, h); ids.set(p, new Set([...h.matchAll(/\sid="([^"]+)"/g)].map((m) => m[1]))); }
const problems = []; let checked = 0, mails = 0, anchors = 0, files = 0;
const exists = async (f) => { try { return (await stat(f)).isFile(); } catch { return false; } };
for (const [p, h] of htmls) {
  const stripped = h.replace(/<script[\s\S]*?<\/script>/g, (m) => (/type="application\/ld\+json"/.test(m) ? '' : m.replace(/[\s\S]*/, '')));
  for (const m of stripped.matchAll(/<(a|link|script|img|source|form|audio|video)\b[^>]*?\s(href|src|action|srcset)="([^"]*)"[^>]*>/g)) {
    const [, tag, attr, raw] = m; const val = raw.split(/\s+/)[0]; checked++;
    if (attr === 'action' && !val) continue;
    if (!val || val === '#') { problems.push(`${p}: leerer/toter Link <${tag} ${attr}="${raw}">`); continue; }
    if (/^javascript:/i.test(val)) { problems.push(`${p}: javascript:-Link`); continue; }
    if (/^mailto:/i.test(val)) { mails++; if (!/^mailto:[^@\s?]+@[^@\s?]+\.[^@\s?]{2,}(\?.*)?$/i.test(val)) problems.push(`${p}: ungültiger mailto-Link ${val}`); continue; }
    if (/^tel:/i.test(val)) { mails++; if (!/^tel:\+?[\d\s()-]{5,}$/i.test(val)) problems.push(`${p}: ungültiger tel-Link ${val}`); continue; }
    if (/^(https?:)?\/\//i.test(val) || /^data:/i.test(val)) continue;   // extern: offline nicht geprüft
    const [pathPart, hash] = val.split('#'); const target = pathPart ? pathPart.split('?')[0] : p;
    const rel = target.startsWith('/') ? target.slice(1) : target; const file = path.join(dist, rel === '' ? 'index.html' : decodeURIComponent(rel));
    if (pathPart) { files++; const ok = (await exists(file)) || (await exists(path.join(file, 'index.html'))); if (!ok) { problems.push(`${p}: Ziel fehlt (404): ${val}`); continue; } }
    if (hash) { anchors++; const tp = !pathPart ? p : rel === '' ? 'index.html' : (rel.endsWith('/') ? rel + 'index.html' : rel); const set = ids.get(path.basename(tp)); if (set && !set.has(hash)) problems.push(`${p}: Anker fehlt: ${val}`); }
  }
}
console.log(`Seiten: ${pages.length}, Links geprüft: ${checked} (Dateien ${files}, Anker ${anchors}, mailto/tel ${mails})`);
if (problems.length) { console.log('PROBLEME:\n' + [...new Set(problems)].join('\n')); process.exit(1); }
console.log('Keine toten Links, alle Anker und Dateien vorhanden.');
