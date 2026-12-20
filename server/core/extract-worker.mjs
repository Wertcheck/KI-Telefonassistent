/* Worker-Thread für die Textextraktion (siehe extract.mjs): isoliert Speicher und Laufzeit von der Hauptanwendung. */
import { parentPort, workerData } from 'node:worker_threads';
import { extractSync } from './extract.mjs';
try { parentPort.postMessage({ ok: true, result: extractSync(workerData.ext, Buffer.from(workerData.buf)) }); }
catch (e) { parentPort.postMessage({ ok: false, code: e?.code || 'beschaedigt', message: e?.name === 'ExtractError' ? e.message : 'Die Datei konnte nicht gelesen werden.' }); }
