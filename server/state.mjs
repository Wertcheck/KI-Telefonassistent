/* Statusautomat der Rückruf-Anfrage. Interne Schlüssel ASCII, Anzeigetexte deutsch. */
export const STATUS = Object.freeze({
  angefordert: 'angefordert', validiert: 'validiert', wartend: 'wartend',
  wird_angerufen: 'wird_angerufen', verbunden: 'verbunden', abgeschlossen: 'abgeschlossen', fehlgeschlagen: 'fehlgeschlagen',
});
export const LABEL = Object.freeze({
  angefordert: 'Angefordert', validiert: 'Validiert', wartend: 'Wartend', wird_angerufen: 'Wird angerufen',
  verbunden: 'Verbunden', abgeschlossen: 'Abgeschlossen', fehlgeschlagen: 'Fehlgeschlagen',
});
const NEXT = {
  angefordert: ['validiert', 'fehlgeschlagen'],
  validiert: ['wartend', 'fehlgeschlagen'],
  wartend: ['wird_angerufen', 'verbunden', 'abgeschlossen', 'fehlgeschlagen'],
  wird_angerufen: ['verbunden', 'abgeschlossen', 'fehlgeschlagen'],
  verbunden: ['abgeschlossen', 'fehlgeschlagen'],
  abgeschlossen: [], fehlgeschlagen: [],
};
export const isFinal = (s) => NEXT[s]?.length === 0;
export const canTransition = (from, to) => from === to ? false : !!NEXT[from]?.includes(to);

/** Wendet eine Transition an; Rückwärtsschritte und Wiederholungen werden verworfen (idempotent). */
export function transition(rec, to, now = Date.now(), reason) {
  if (!canTransition(rec.status, to)) return false;
  rec.status = to; rec.updatedAt = now;
  rec.history.push({ s: to, t: now, ...(reason ? { reason } : {}) });
  return true;
}
