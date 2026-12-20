/* Gleitendes Zeitfenster pro Schlüssel (im Speicher). Für mehrere Instanzen durch einen gemeinsamen Speicher (z. B. Redis) ersetzen. */
export function createLimiter({ now = Date.now, maxKeys = 20000, evict = false } = {}) {
  const hits = new Map();   // key -> Zeitstempel[]
  const wins = new Map();   // key -> eigenes Fenster (jeder Schlüssel wird nur mit SEINEM Fenster bereinigt)
  const prune = (arr, windowMs, t) => { while (arr.length && arr[0] <= t - windowMs) arr.shift(); return arr; };
  return {
    /** Zählt einen Zugriff. ok=false: Limit erreicht; retryAfterSec gibt die Wartezeit an. */
    hit(key, limit, windowMs) {
      const t = now();
      let arr = hits.get(key);
      if (!arr) {
        if (hits.size >= maxKeys) this.sweep();
        if (hits.size >= maxKeys && evict) { const k = hits.keys().next().value; hits.delete(k); wins.delete(k); }   // Konto-API: älteste Schlüssel verdrängen statt alle neuen abzulehnen
        if (hits.size >= maxKeys) return { ok: false, retryAfterSec: Math.ceil(windowMs / 1000) };   // Speicher schützen: lieber ablehnen
        arr = []; hits.set(key, arr);
      }
      wins.set(key, windowMs);
      prune(arr, windowMs, t);
      if (arr.length >= limit) return { ok: false, retryAfterSec: Math.max(1, Math.ceil((arr[0] + windowMs - t) / 1000)) };
      arr.push(t);
      return { ok: true, remaining: limit - arr.length };
    },
    /** Zugriff prüfen, ohne zu zählen. */
    peek(key, limit, windowMs) {
      const arr = hits.get(key); if (!arr) return true;
      return prune(arr, windowMs, now()).length < limit;
    },
    /** Nimmt den zuletzt gezählten Zugriff zurück (z. B. wenn der Anbieter den Anruf nicht starten konnte). */
    undo(key) { const a = hits.get(key); if (a) a.pop(); },
    sweep() { const t = now(); for (const [k, a] of hits) if (!prune(a, wins.get(k) || 86400000, t).length) { hits.delete(k); wins.delete(k); } },
    size: () => hits.size,
  };
}
