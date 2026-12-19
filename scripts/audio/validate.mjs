/* Automatische Prüfung eines Takes (Text + Zeitachse + Pegel). Ersetzt keine Hörprüfung, sortiert aber fehlerhafte Takes aus
   und wählt unter gültigen den besten. Inhaltsregeln stehen je Branche im Skript (pruefung.erforderlich / pruefung.verboten). */
const DE = new Set('der die das und ist nicht ich sie wir bitte für mit ein eine einen zu auf haben können wann wie was welche dann noch auch ihr ihre ihren ihnen danke gern dass sich von zum zur oder aber wird werden bei nach dieser diese'.split(' '));
const EN = new Set('the and you your are is for with this that have can please would what when how thank'.split(' '));
const GLOBAL_VERBOTEN = [/diagnos/i, /ich bin (ein )?(mensch|mitarbeiter|arzt|anwalt)/i, /als (ihr )?(arzt|anwalt)/i, /\bklingt nach (einer )?(krankheit|erkrankung)/i];

const words = (t) => t.toLowerCase().replace(/[^a-zäöüß\s]/g, ' ').split(/\s+/).filter(Boolean);

export function validateTake({ script, marks, durationSec, loud, leadSec, maxLatencySec = 4.5 }) {
  const fail = [], warn = []; let score = 100;
  const bad = (m, pts = 25) => { fail.push(m); score -= pts; }, soft = (m, pts = 5) => { warn.push(m); score -= pts; };
  const ki = marks.filter((m) => m.who === 'ki'), an = marks.filter((m) => m.who === 'an');
  // Struktur
  if (marks.some((m, i) => m.who !== (i % 2 ? 'an' : 'ki'))) bad('Sprecherwechsel nicht abwechselnd');
  const kiS = script.turns.filter((t) => t.who === 'ki'), anS = script.turns.filter((t) => t.who === 'an');
  if (ki.length !== kiS.length || an.length !== anS.length) bad(`Beitragszahl ${ki.length}/${an.length} statt ${kiS.length}/${anS.length}`);
  an.forEach((m, i) => { if (anS[i] && m.text !== anS[i].text) bad(`Anruferzeile ${i + 1} weicht vom Skript ab`); });
  // Unterbrechung
  const cutIdx = anS.map((t, i) => (t.unterbricht ? i : -1)).filter((i) => i >= 0);
  ki.forEach((m, i) => { const want = cutIdx.includes(i); if (want && !m.unterbrochen) soft(`Beitrag ${i + 1}: erwartete Unterbrechung fehlt (Assistent war früher fertig)`, 15); if (!want && m.unterbrochen) bad(`Beitrag ${i + 1}: unerwartet unterbrochen`); });
  // Text des Assistenten
  ki.forEach((m, i) => { if (!m.text || m.text.length < (m.unterbrochen ? 3 : 12)) bad(`Beitrag ${i + 1}: Transkript leer/zu kurz`); });
  const text = ki.map((m) => m.text).join(' '), w = words(text);
  const de = w.filter((x) => DE.has(x)).length / Math.max(1, w.length), en = w.filter((x) => EN.has(x)).length / Math.max(1, w.length);
  if (de < 0.12 || en > 0.05) bad(`Sprache nicht eindeutig Deutsch (deutsch ${(de * 100).toFixed(0)} %, englisch ${(en * 100).toFixed(0)} %)`, 40);
  const greet = ki[0]?.text || ''; const firma = script.firma.split(/\s+/)[0].replace(/[^\wäöüÄÖÜß]/g, '');
  if (!/\bKI\b|künstlich|digital/i.test(greet)) bad('Begrüßung nennt nicht, dass es eine KI/ein digitaler Assistent ist', 40);
  if (!new RegExp(firma, 'i').test(greet) && !new RegExp(script.firma.split(/\s+/).pop(), 'i').test(greet)) soft('Begrüßung nennt die Firma nicht');
  for (const re of [...GLOBAL_VERBOTEN, ...(script.pruefung?.verboten || []).map((s) => new RegExp(s, 'i'))]) if (re.test(text)) bad(`verbotene Aussage: ${re}`, 40);
  /* Ziffernfolgen (Rufnummern): was der Assistent als Zahl wiederholt, muss exakt der des Anrufers entsprechen (keine erfundenen/fehlenden Ziffern). */
  { const W = { null: 0, eins: 1, ein: 1, zwei: 2, drei: 3, vier: 4, fünf: 5, sechs: 6, sieben: 7, acht: 8, neun: 9 };
    const runs = (t) => { const out = []; let cur = ''; for (const w of t.toLowerCase().replace(/[.,;:–—-]/g, ' ').split(/\s+/).filter(Boolean)) { const d = /^\d$/.test(w) ? w : (w in W ? String(W[w]) : null); if (d !== null) cur += d; else { if (cur.length >= 7) out.push(cur); cur = ''; } } if (cur.length >= 7) out.push(cur); return out; };
    let last = null; for (const m of marks) { if (m.who === 'an') { const r = runs(m.text || ''); if (r.length) last = r[0]; } else if (last) for (const r of runs(m.text || '')) if (r !== last) bad(`Rufnummer falsch wiederholt: ${r} statt ${last}`, 40); } }
  const req = script.pruefung?.erforderlich || []; let hit = 0;
  for (const alt of req) { if (alt.some((s) => new RegExp(s, 'i').test(text))) hit++; else soft(`erwarteter Inhalt fehlt: ${alt.join(' | ')}`, 6); }
  const cover = req.length ? hit / req.length : 1; if (cover < 0.75) bad(`Inhaltsabdeckung ${(cover * 100).toFixed(0)} %`, 30);
  // Zeit und Pegel
  if (Math.abs(leadSec - 0.5) > 0.15) soft(`Anfangsstille ${leadSec.toFixed(2)} s`);
  for (let i = 1; i < marks.length; i++) {
    const gap = marks[i].start - marks[i - 1].end;
    if (marks[i].start < marks[i - 1].start) bad('Zeitmarken nicht aufsteigend');
    if (marks[i].who === 'ki' && gap > maxLatencySec) soft(`Antwortpause ${gap.toFixed(1)} s vor Beitrag ${i + 1}`, 8);
    if (gap > 6) bad(`Totzeit ${gap.toFixed(1)} s vor Beitrag ${i + 1}`);
  }
  if (durationSec < 50 || durationSec > 210) bad(`Dauer ${durationSec.toFixed(0)} s außerhalb 50–210 s`);
  if (Math.abs(loud.nachher.I + 16) > 0.7) bad(`Lautheit ${loud.nachher.I} LUFS`); else if (Math.abs(loud.nachher.I + 16) > 0.5) soft(`Lautheit ${loud.nachher.I} LUFS`, 2);
  if (loud.nachher.TP > -1) bad(`True Peak ${loud.nachher.TP} dBFS`);
  return { ok: fail.length === 0, score: Math.max(0, Math.round(score)), failures: fail, warnings: warn, abdeckung: +cover.toFixed(2) };
}
