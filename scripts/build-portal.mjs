/* Baut das Kundenportal nach dist/portal/ (ohne dist/ zu leeren – nach `node scripts/build.mjs` ausführen).
   Kopiert portal/**, die Design-Tokens, das gemeinsame Konfigurationsmodell und die Schrift (relative Pfade, damit das Portal auch auf einem eigenen Host läuft). */
import { cp, mkdir, readFile, rm, writeFile } from 'node:fs/promises';
import { existsSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const out = path.join(root, 'dist', 'portal');
await rm(out, { recursive: true, force: true });   // nur dist/portal, nie dist/
await mkdir(out, { recursive: true });
await cp(path.join(root, 'portal'), out, { recursive: true });
const tokens = (await readFile(path.join(root, 'src/styles/tokens.css'), 'utf8')).replaceAll('url(/fonts/', 'url(fonts/');
await writeFile(path.join(out, 'tokens.css'), tokens);
await cp(path.join(root, 'src/js/telvo-model.js'), path.join(out, 'telvo-model.js'));
// Telvo Assist: gleicher Quelltext wie die Website (src/assist), Modus „portal“ wird in js/main.js gemountet
for (const f of ['assist-core.js', 'assist-widget.js', 'assist-widget.css']) await cp(path.join(root, 'src/assist', f), path.join(out, f));
if (existsSync(path.join(root, 'src/assist/assist-voice.js'))) await cp(path.join(root, 'src/assist/assist-voice.js'), path.join(out, 'assist-voice.js'));
{ const idx = path.join(out, 'index.html'); const html = await readFile(idx, 'utf8'); await writeFile(idx, html.replace('<!--ASSIST-VOICE-->', existsSync(path.join(out, 'assist-voice.js')) ? '<script src="assist-voice.js"></script>' : '')); }
await cp(path.join(root, 'public/fonts'), path.join(out, 'fonts'), { recursive: true });
console.log('Portal gebaut →', path.relative(root, out));
