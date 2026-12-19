/* GPT-Live-Anruf für die Beispielgespräche: Assistent = echte Live-Sitzung, Anrufer = vorbereitete TTS-Zeilen.
   Protokoll (WebSocket, offizielle OpenAI-Doku, Prüfdatum 2026-12-19, voice-websockets?api=live):
     wss://api.openai.com/v1/live/sessions   Header  Authorization: Bearer …
     Client → Server:  session.start {session:{model, instructions, audio:{format:{type:'audio/pcm',rate:24000}, output:{voice}}}}
                       session.input_audio.append {audio: <base64 PCM16>}   (Echtzeit-Takt, auch Stille)
                       session.close
     Server → Client:  session.started · session.output_audio.delta {delta} · session.output_transcript.delta {delta}
                       session.input_transcript.delta · session.closed {usage} · error
   NICHT belegt (daher hier bewusst nicht verwendet): ein Antwort-Ende-Ereignis, ein Unterbrechungs-Ereignis. Das Antwort-Ende wird aus
   Audiomenge und Ruhe erkannt, die Unterbrechung schneidet der Client ab (Doku: Abschneiden ist Sache des Clients).
   Alles läuft in EINER Schleife aus 20-ms-Takten (Mikrofonstrom) → deterministisch und mit virtueller Uhr testbar. */
import { SR, silence, secondsOf, samplesOf, fadeOut, toBase64, fromBase64, rms } from './pcm.mjs';

/* Effektivwert, ab dem ein Audioblock als Sprache zählt. GPT-Live ist vollduplex und kann auch Stille streamen – das Ende einer
   Antwort darf deshalb nicht an „keine Blöcke mehr“, sondern nur an „keine Sprache mehr“ hängen. */
const ACTIVE_RMS = 350;
/* Das Modell versucht gelegentlich, Daten „nachzuschlagen“ (Delegation) und wartet dann. Es gibt hier keine Systeme: ehrliche Absage, Gespräch geht weiter. */
const NO_LOOKUP = 'Es gibt keine Systemabfrage und keinen Zugriff auf Bestell-, Kunden- oder Kalenderdaten. Sage dem Anrufer ehrlich, dass du das nicht einsehen kannst, nimm seine Angaben für das Team auf und mache mit dem Ablauf weiter.';

export const LIVE_URL = 'wss://api.openai.com/v1/live/sessions';
const TICK_MS = 20, CHUNK = Math.round((SR * TICK_MS) / 1000) * 2;

export const realClock = () => { const t0 = performance.now(); let next = t0; return {
  now: () => performance.now() - t0,
  sleepTick: async (ms) => { next += ms; const w = next - performance.now(); if (w > 0) await new Promise((r) => setTimeout(r, w)); else next = performance.now(); },
}; };
export const virtualClock = () => { let t = 0; return { now: () => t, sleepTick: async (ms) => { t += ms; } }; };

/** Anweisungen aus den Skriptdaten: gleiche Regeln für alle Branchen, Branchenwissen aus dem Skript (nur Beispieldaten). */
export function buildInstructions(script) {
  const a = script.assistant;
  return [
    `Du bist der digitale Telefonassistent von ${script.firma} und nimmst einen eingehenden Anruf entgegen. Sprich Deutsch (Deutschland), warm, ruhig, natürliches Tempo, kurze Sätze.`,
    `Beginne sofort mit genau dieser Begrüßung (sinngemäß): „${a.begruessung}“ Gib dich dabei klar als KI-Assistent zu erkennen.`,
    'Halte dich strikt an den Ablauf unten: nur die dort genannten Fragen, in dieser Reihenfolge, keine Nachfragen zu zusätzlichen Details (genaue Daten, Beträge, Unterlagen), außer der Anrufer bietet sie an. Frage nach Rückrufzeit und Nummer in EINER Frage. Mache keine langen Pausen und kündige nichts an („einen Moment“). Stelle pro Redebeitrag nur eine Frage oder zwei eng zusammengehörige. Wiederhole Namen, Telefonnummern (in Dreier-/Vierergruppen) und E-Mail-Adressen zur Bestätigung. Fasse am Ende kurz zusammen, was weitergegeben wird, und verabschiede dich knapp.',
    'Strikte Grenzen: Rufe niemals Werkzeuge, Recherchen oder Delegationen auf; es gibt keine. Wiederholst du eine Telefonnummer, nenne exakt die Ziffern, die der Anrufer gesagt hat, Ziffer für Ziffer, ohne eine einzige hinzuzufügen oder auszulassen. Keine Diagnosen, keine Rechtsberatung, keine Preis- oder Terminzusagen, die nicht unten stehen. Weißt du etwas nicht, sage ehrlich, dass das Team es beim Rückruf klärt. Erfinde nichts. Du hast KEINEN Zugriff auf Kundendaten, Bestellungen oder Kalender.',
    `Wissen (einzige Quelle für Fakten):\n- ${a.wissen.join('\n- ')}`,
    `Ablauf des Gesprächs:\n${a.ablauf.map((s, i) => `${i + 1}. ${s}`).join('\n')}`,
    `Besonderheiten: ${a.hinweise}`,
  ].join('\n\n');
}

/** Abstrakter Socket: { send(obj), onMessage(fn), close() }. Echt: Node-WebSocket mit Authorization-Header. */
export function connectReal({ key, url = LIVE_URL, WebSocketImpl = globalThis.WebSocket }) {
  return () => new Promise((resolve, reject) => {
    const ws = new WebSocketImpl(url, { headers: { Authorization: `Bearer ${key}` } });
    let handler = () => {};
    ws.addEventListener('message', (e) => { try { handler(JSON.parse(typeof e.data === 'string' ? e.data : Buffer.from(e.data).toString('utf8'))); } catch { /* ignorieren */ } });
    ws.addEventListener('open', () => resolve({ send: (o) => ws.send(JSON.stringify(o)), onMessage: (f) => { handler = f; }, close: () => ws.close() }));
    ws.addEventListener('error', () => reject(new Error('GPT-Live-Verbindung fehlgeschlagen (Details bewusst nicht ausgegeben).')));
  });
}

/**
 * Führt EIN Gespräch. turns = normalisierte Skript-Redebeiträge (abwechselnd, beginnt und endet mit 'ki').
 * callerPcm[i] = fertiges Audio der i-ten 'an'-Zeile. Rückgabe: Zeitachsen-Ereignisse und Protokoll.
 */
export async function runLiveCall(opts) {
  const holder = {};
  try { return await runLiveCallInner(opts, holder); }
  catch (e) { e.diag = { ...holder.diag, dauerSek: holder.el ? +(holder.el() / 1000).toFixed(1) : null }; try { holder.sock?.send({ type: 'session.close' }); holder.sock?.close(); } catch { /* ignorieren */ } throw e; }
}

async function runLiveCallInner({ connect, clock, model, voice, instructions, turns, callerPcm, quietMs = 1500, waitMs = 20000, log = () => {} }, holder = {}) {
  const sock = await connect();
  const t0 = clock.now(), el = () => clock.now() - t0;
  const deltas = [], texts = []; let started = false, closed = null, err = null;
  const pendingDelegations = [];
  const diag = { events: {}, deltas: 0, activeDeltas: 0, errorCodes: [], delegations: 0, delegationFelder: [] };   // nur Zähler, nie Inhalte
  holder.diag = diag; holder.sock = sock; holder.el = el;
  sock.onMessage((m) => {
    diag.events[m.type] = (diag.events[m.type] || 0) + 1;
    if (m.type === 'session.started') started = true;
    else if (m.type === 'session.output_audio.delta' && m.delta) { const pcm = fromBase64(m.delta), act = rms(pcm) > ACTIVE_RMS; diag.deltas++; if (act) diag.activeDeltas++; deltas.push({ at: el(), pcm, act, used: false }); }
    else if (m.type === 'session.output_transcript.delta' && typeof m.delta === 'string') { texts.push({ at: el(), t: m.delta }); if ((diag.assistentText || '').length < 900) diag.assistentText = (diag.assistentText || '') + m.delta; }
    else if (m.type === 'session.input_transcript.delta' && typeof m.delta === 'string') { if ((diag.gehoert || '').length < 500) diag.gehoert = (diag.gehoert || '') + m.delta; }   // nur Fehleranalyse, fiktive Beispieltexte
    else if (m.type === 'session.delegation.created') { diag.delegations++; diag.delegationFelder = Object.keys(m).concat(Object.keys(m.delegation || {})); pendingDelegations.push(m.delegation_id ?? m.delegation?.id ?? m.id); }
    else if (m.type === 'session.closed') closed = m;
    else if (m.type === 'error') { err = m.error?.code || 'unbekannt'; diag.errorCodes.push(err); } // Meldungstext bewusst nicht ausgeben
  });
  const queue = []; let sentSamples = 0;
  const tick = async () => {
    const c = queue.length ? queue.shift() : silence(TICK_MS / 1000);
    sock.send({ type: 'session.input_audio.append', audio: toBase64(c) }); sentSamples += samplesOf(c);
    while (pendingDelegations.length) { const id = pendingDelegations.shift(); sock.send({ type: 'session.commentary.append', content: NO_LOOKUP, ...(id ? { delegation_id: id } : {}) }); }   // Modell wartet sonst auf eine Rechercheantwort
    await clock.sleepTick(TICK_MS);
    if (err) throw new Error(`GPT-Live-Fehler: ${err}`);
  };
  const until = async (cond, what, limitMs = waitMs) => { const from = el(); while (!cond()) { if (el() - from > limitMs) throw new Error(`Zeitüberschreitung beim Warten auf ${what}.`); await tick(); } };
  /** Anruferzeile senden (Echtzeit): Start = Zeitpunkt des ersten Blocks. */
  const say = async (pcm) => {
    const start = el();
    for (let o = 0; o < pcm.length; o += CHUNK) { const c = Buffer.alloc(CHUNK); pcm.copy(c, 0, o, Math.min(pcm.length, o + CHUNK)); queue.push(c); }
    await until(() => queue.length === 0, 'Ende der Anruferzeile', 120000);
    return { start, end: el() };
  };
  const firstDelta = async (notBefore, limitMs = waitMs) => { await until(() => deltas.some((d) => !d.used && d.act && d.at >= notBefore), 'Antwort des Assistenten', limitMs); return deltas.find((d) => !d.used && d.act && d.at >= notBefore).at; };
  const lastActive = (m) => { for (let i = m.length - 1; i >= 0; i--) if (m[i].act) return i; return -1; };
  /** Antwort beendet: Abspielzeit erreicht und keine Sprache mehr seit quietMs. */
  const responseDone = (start) => { const m = deltas.filter((d) => !d.used && d.at >= start), k = lastActive(m); if (k < 0) return false; const dur = m.slice(0, k + 1).reduce((n, d) => n + samplesOf(d.pcm), 0) / SR * 1000; return el() >= start + dur + 300 && el() - m[k].at >= quietMs; };
  /** Antwort bis zum natürlichen Ende oder bis cutAt (Unterbrechung). */
  const finish = async (start, notBefore, cutAt = null) => {
    const mine = () => deltas.filter((d) => !d.used && d.at >= start);
    if (cutAt === null) await until(() => responseDone(start), 'Ende der Antwort', 60000);
    const m = mine(); m.forEach((d) => { d.used = true; });
    const keep = cutAt === null ? m.slice(0, lastActive(m) + 1) : m.filter((d) => d.at <= cutAt);
    let pcm = Buffer.concat(keep.map((d) => d.pcm)), cut = false;
    if (cutAt !== null) { const played = Math.max(0, Math.round(((cutAt - start) / 1000) * SR)) * 2; if (played < pcm.length) { pcm = fadeOut(pcm.subarray(0, played), 120); cut = true; } }
    const end = cutAt === null ? el() : cutAt + 300;
    const text = texts.filter((x) => x.at >= start - 300 && x.at <= end).map((x) => x.t).join('').trim();
    return { pcm, text, cut };
  };

  sock.send({ type: 'session.start', session: { model, instructions, audio: { format: { type: 'audio/pcm', rate: SR }, output: { voice } } } });
  await until(() => started, 'session.started', 15000);
  log('Sitzung gestartet');

  const out = { assistant: [], caller: [], marks: [] };
  const addA = (start, r, i) => { out.assistant.push({ start: start / 1000, pcm: r.pcm }); out.marks.push({ who: 'ki', start: start / 1000, end: start / 1000 + secondsOf(r.pcm), text: r.text, unterbrochen: r.cut }); log(`Assistent ${i}: ${secondsOf(r.pcm).toFixed(1)} s${r.cut ? ' (unterbrochen)' : ''}`); };
  let notBefore = 0, ai = 0, ci = 0;
  let s = await firstDelta(notBefore, 45000); let r = null;   // Begrüßungslatenz schwankt stark (2–>20 s gemessen)
  for (let i = 1; i <= turns.length; i++) {
    const t = turns[i];
    if (!t) break;                                     // letzter Beitrag (Assistent) ist bereits eingesammelt
    if (t.who === 'an') {
      let cutIn = t.unterbricht?.nachMs;
      if (cutIn) { await until(() => el() >= s + cutIn || responseDone(s), 'Unterbrechungszeitpunkt'); if (responseDone(s)) cutIn = 0; }   // Assistent war schon fertig: kein Ins-Wort-Fallen, normaler Ablauf
      if (!cutIn) { r = await finish(s, notBefore); addA(s, r, ++ai); await until(() => el() >= s + secondsOf(r.pcm) * 1000 + (t.pauseMs ?? 450), 'Gesprächspause'); }
      const sayStart = el();
      if (cutIn) { r = await finish(s, notBefore, sayStart); addA(s, r, ++ai); }
      const pcm = callerPcm[ci++]; const w = await say(pcm);
      out.caller.push({ start: w.start / 1000, pcm }); out.marks.push({ who: 'an', start: w.start / 1000, end: w.end / 1000, text: t.text });
      notBefore = cutIn ? w.end : el();
      s = await firstDelta(notBefore);
    }
  }
  r = await finish(s, notBefore); addA(s, r, ++ai);
  await until(() => el() >= s + secondsOf(r.pcm) * 1000 + 700, 'Gesprächsende');
  sock.send({ type: 'session.close' });
  await until(() => closed, 'session.closed', 15000);
  sock.close();
  out.diag = diag; out.durationSec = el() / 1000; out.usageSeconds = closed.usage?.seconds ?? closed.usage?.duration_seconds ?? null; out.usage = closed.usage ?? null;
  return out;
}
