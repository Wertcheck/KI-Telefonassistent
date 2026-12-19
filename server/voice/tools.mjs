/* Tool-Ausführung für Client-Delegation. Allowlist je Mandant, Argumente schema-geprüft, Mandant ausschließlich aus dem
   (serverseitig gebundenen) Repository – nie aus Modellausgabe oder Anrufertext. Ergebnisse sind klein und enthalten nur Daten dieses Mandanten.
   [OFFEN] Wie GPT-Live Tool-Name und Argumente einer Client-Delegation übermittelt, ist in der gelesenen Doku nur teilweise belegt
   (Ereignis session.delegation.created trägt delegation.id und delegation.target, keinen Aufgabentext). Die Zuordnung target → Tool ist
   hier eine dokumentierte Annahme und wird vor dem echten Smoke-Test gegen die API-Referenz geprüft. */
export const NO_ANSWER = 'Dazu liegt mir keine Information vor.';

const TOOLS = {
  wissen_suchen: {
    description: 'Sucht in der Wissensbasis des Unternehmens.',
    parameters: { frage: { type: 'string', min: 2, max: 200 } },
    async run(repo, { frage }) {
      const hits = await repo.knowledge.search(frage, 3);
      if (!hits.length) return NO_ANSWER;
      return hits.map((h) => `${h.title}: ${h.body}`).join('\n').slice(0, 1200);
    },
  },
};

function validate(spec, args) {
  if (!args || typeof args !== 'object' || Array.isArray(args)) return null;
  const out = {};
  for (const [k, rule] of Object.entries(spec)) {
    const v = args[k];
    if (rule.type === 'string') { if (typeof v !== 'string') return null; const t = v.trim(); if (t.length < rule.min || t.length > rule.max) return null; out[k] = t; }
  }
  return out;                                     // unbekannte Felder werden verworfen
}

export function createToolRunner({ repo, allow = ['wissen_suchen'], timeoutMs = 5000, logger = { warn() {} } } = {}) {
  const allowed = new Set(allow.filter((n) => TOOLS[n]));
  return {
    names: () => [...allowed],
    /** Gibt immer Text zurück: bei Fehler, Zeitüberschreitung, unbekanntem Tool oder ungültigen Argumenten eine neutrale Antwort. */
    async run(name, args, { callId } = {}) {
      if (!allowed.has(name)) { logger.warn('tool.nicht_erlaubt', { tool: String(name).slice(0, 40) }); return NO_ANSWER; }
      const tool = TOOLS[name], clean = validate(tool.parameters, args);
      if (!clean) { logger.warn('tool.argumente_ungueltig', { tool: name }); return NO_ANSWER; }
      let timer;
      try {
        const out = await Promise.race([tool.run(repo, clean), new Promise((_, rej) => { timer = setTimeout(() => rej(new Error('timeout')), timeoutMs); })]);
        if (callId) repo.usage.add(callId, 'tool_call', 1).catch(() => {});
        return out;
      } catch (e) { logger.warn('tool.fehler', { tool: name, error: e.message }); return NO_ANSWER; }
      finally { clearTimeout(timer); }
    },
  };
}
