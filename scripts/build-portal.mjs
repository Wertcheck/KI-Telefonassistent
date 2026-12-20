/* Baut das Kundenportal nach dist/portal/ (ohne dist/ zu leeren – nach `node scripts/build.mjs` ausführen).
   Kopiert portal/**, die Design-Tokens, das gemeinsame Konfigurationsmodell und die Schrift (relative Pfade, damit das Portal auch auf einem eigenen Host läuft). */
import { cp, mkdir, readFile, rm, writeFile } from 'node:fs/promises';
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
await cp(path.join(root, 'public/fonts'), path.join(out, 'fonts'), { recursive: true });
console.log('Portal gebaut →', path.relative(root, out));
