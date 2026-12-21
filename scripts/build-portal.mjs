/* Baut das Kundenportal nach dist/portal/ (ohne dist/ zu leeren – nach `node scripts/build.mjs` ausführen).
   Kopiert portal/**, die Design-Tokens, das gemeinsame Konfigurationsmodell und die Schrift (relative Pfade, damit das Portal auch auf einem eigenen Host läuft). */
import { cp, mkdir, readFile, rm, writeFile } from 'node:fs/promises';
import { existsSync } from 'node:fs';
import path from 'node:path';
import { minifyCss } from './css-min.mjs';
import { fileURLToPath } from 'node:url';
const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const out = path.join(root, 'dist', 'portal');
await rm(out, { recursive: true, force: true });   // nur dist/portal, nie dist/
await mkdir(out, { recursive: true });
await cp(path.join(root, 'portal'), out, { recursive: true });
const tokens = (await readFile(path.join(root, 'src/styles/tokens.css'), 'utf8')).replaceAll('url(/fonts/', 'url(fonts/');
await writeFile(path.join(out, 'tokens.css'), minifyCss(tokens));
await cp(path.join(root, 'src/js/telvo-model.js'), path.join(out, 'telvo-model.js'));
// Gemeinsame UI-Komponenten (tv-*) und Icon-Satz (eine Quelle mit der Website: src/components/icons.mjs)
for (const f of ['ui.css', 'ui-app.css']) await writeFile(path.join(out, f), minifyCss(await readFile(path.join(root, 'src/styles', f), 'utf8')));
await writeFile(path.join(out, 'app.css'), minifyCss(await readFile(path.join(root, 'portal/app.css'), 'utf8')));   // Quellen bleiben lesbar, dist ist verkleinert
await cp(path.join(root, 'src/components/icons.mjs'), path.join(out, 'js', 'icons.js'));
await writeFile(path.join(out, 'icons.svg'), (await import('../src/components/icons.mjs')).spriteSvg());
// Telvo Assist: gleicher Quelltext wie die Website (src/assist), Modus „portal“ wird in js/main.js gemountet
for (const f of ['assist-core.js', 'assist-widget.js', 'assist-widget.css']) await cp(path.join(root, 'src/assist', f), path.join(out, f));
if (existsSync(path.join(root, 'src/assist/assist-voice.js'))) await cp(path.join(root, 'src/assist/assist-voice.js'), path.join(out, 'assist-voice.js'));
{ const idx = path.join(out, 'index.html'); const html = await readFile(idx, 'utf8'); await writeFile(idx, html.replace('<!--ASSIST-VOICE-->', existsSync(path.join(out, 'assist-voice.js')) ? '<meta name="telvo-assist-voice" content="1">' : '')); }   // js/main.js lädt Telvo Assist (core, widget, voice) erst nach der Anmeldung nach
await cp(path.join(root, 'public/fonts'), path.join(out, 'fonts'), { recursive: true });
/* config.js aus der Umgebung: TELVO_API_URL (https:// oder http://localhost) überschreibt die API-Adresse; TELVO_DEMO=1 aktiviert Demo-Banner, Kaltstart-Wiederholung und die Bearer-Geräte-Sitzung
   (Portal und API liegen in der Demo auf verschiedenen Sites; siehe docs/online-vorschau.md). Ohne Variablen bleibt portal/config.js unverändert (Produktion/lokal). */
if (process.env.TELVO_API_URL) {
  const api = process.env.TELVO_API_URL.replace(/\/+$/, ''); let u; try { u = new URL(api); } catch { throw new Error('TELVO_API_URL ist keine gültige URL.'); }
  if (!(u.protocol === 'https:' || (u.protocol === 'http:' && /^(localhost|127(\.\d{1,3}){3}|\[::1\])$/i.test(u.hostname)))) throw new Error('TELVO_API_URL: nur https:// (oder http://localhost).');
  const demo = process.env.TELVO_DEMO === '1';
  await writeFile(path.join(out, 'config.js'), '/* Erzeugt von scripts/build-portal.mjs */\nwindow.TELVO_PORTAL = ' + JSON.stringify({ api, ...(demo ? { demo: true, bearer: true } : {}) }) + ';\n');
}
console.log('Portal gebaut →', path.relative(root, out));
