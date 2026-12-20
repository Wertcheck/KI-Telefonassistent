/* Provider-Abstraktion von Telvo Assist.
   Schnittstelle: { id, capabilities, simulated, model, respond(req), stream(req, { onText }) }
     req = { instructions, input, tools, schema, maxOutputTokens, signal }
       input   Liste im Responses-Format: { role, content } | rohe Ausgabeelemente (function_call) | { type:'function_call_output', call_id, output }
       tools   [{ name, description, parameters }]   (Function-Tools; die Ausführung macht ausschließlich der Tool-Router)
       schema  { name, schema }   strukturierte Antwort (text.format json_schema)
     Ergebnis = { text, toolCalls: [{ callId, name, arguments }], output, usage: { inputTokens, outputTokens, cachedTokens }, model, latencyMs, attempts }
   Treiber: openai (Responses API, POST /v1/responses, SSE-Streaming), fake (deterministisch, regelbasiert über die Wissensbasis – SIMULIERT, nie Produktion), none.
   Sicherheitssperre wie server/voice/openai-live.mjs: gegen den echten Host api.openai.com wird nur mit allowReal gesendet. Schlüssel nie in Fehlern/Logs. */
import { setTimeout as sleep } from 'node:timers/promises';
import { classifyTarget } from './host.mjs';

/** Fehlerklassen: rate_limit (429), overloaded (5xx), timeout, network, auth (401/403), bad_request (sonstige 4xx), protocol (unlesbare Antwort), aborted (Client getrennt). */
export class AssistProviderError extends Error {
  constructor(kind, { status = null, retryAfterSec = null } = {}) { super(`Assist-Provider: ${kind}${status ? ' ' + status : ''}`); this.name = 'AssistProviderError'; this.kind = kind; this.status = status; this.retryAfterSec = retryAfterSec; }
  get retryable() { return ['rate_limit', 'overloaded', 'timeout', 'network'].includes(this.kind); }
}
/** Abbildung auf API-Fehler (Status, Code, Kundentext). Nie Details/Modelle/Schlüssel. */
export function customerError(e) {
  switch (e.kind) {
    case 'rate_limit': case 'overloaded': return { status: 503, code: 'anbieter_ausgelastet', message: 'Der Assistent ist gerade stark ausgelastet. Bitte versuchen Sie es in einem Moment erneut.', retryAfterSec: e.retryAfterSec || 10 };
    case 'timeout': return { status: 504, code: 'anbieter_zeitueberschreitung', message: 'Der Assistent hat zu lange für die Antwort gebraucht. Bitte versuchen Sie es erneut.' };
    case 'aborted': return { status: 499, code: 'abgebrochen', message: 'Abgebrochen.' };
    default: return { status: 502, code: 'anbieter_fehler', message: 'Der Assistent ist gerade nicht erreichbar. Bitte versuchen Sie es später erneut.' };
  }
}

const usageOf = (u) => ({ inputTokens: Number(u?.input_tokens) || 0, outputTokens: Number(u?.output_tokens) || 0, cachedTokens: Number(u?.input_tokens_details?.cached_tokens) || 0 });
function parseOutput(output) {
  let text = ''; const toolCalls = [];
  for (const it of Array.isArray(output) ? output : []) {
    if (it?.type === 'message') for (const c of it.content || []) { if (c.type === 'output_text' && typeof c.text === 'string') text += c.text; else if (c.type === 'refusal' && typeof c.refusal === 'string') text += ''; }
    else if (it?.type === 'function_call' && typeof it.name === 'string') toolCalls.push({ callId: String(it.call_id || it.id || ''), name: it.name, arguments: typeof it.arguments === 'string' ? it.arguments : JSON.stringify(it.arguments || {}) });
  }
  return { text, toolCalls };
}

export function createOpenAiProvider({ apiKey, baseUrl = 'https://api.openai.com', allowReal = false, hostAllowlist = [], model, fetchImpl = globalThis.fetch, timeoutMs = 20000, retries = 1 } = {}) {
  const u = new URL(baseUrl);
  const t = classifyTarget(baseUrl, { allowlist: hostAllowlist }), real = Boolean(t.real);
  if (real && t.ok && !allowReal) throw new Error('Echter OpenAI-Host ohne Freigabe: TELVO_ALLOW_REAL_ASSIST=1 fehlt. Es wurde nichts gesendet.');
  if (!t.ok) throw new Error('OPENAI_BASE_URL ist nicht zulässig (nur api.openai.com mit Freigabe, localhost für Tests oder ein Host aus TELVO_ASSIST_HOST_ALLOWLIST über HTTPS). Es wurde nichts gesendet.');
  if (!apiKey) throw new Error('OPENAI_API_KEY fehlt.');
  if (!model) throw new Error('OPENAI_ASSIST_MODEL fehlt.');
  const url = new URL('/v1/responses', u).href;

  const body = (req, stream) => ({
    model, instructions: req.instructions, input: req.input, store: false, max_output_tokens: req.maxOutputTokens,
    ...(req.tools?.length ? { tools: req.tools.map((t) => ({ type: 'function', name: t.name, description: t.description, parameters: t.parameters, strict: false })), parallel_tool_calls: false } : {}),
    ...(req.schema ? { text: { format: { type: 'json_schema', name: req.schema.name, schema: req.schema.schema, strict: true } } } : {}),
    ...(stream ? { stream: true } : {}),
  });
  const classify = (status, headers) => {
    const ra = Number(headers.get?.('retry-after')); const retryAfterSec = Number.isFinite(ra) && ra > 0 ? Math.min(ra, 60) : null;
    if (status === 429) return new AssistProviderError('rate_limit', { status, retryAfterSec });
    if (status >= 500) return new AssistProviderError('overloaded', { status, retryAfterSec });
    if (status === 401 || status === 403) return new AssistProviderError('auth', { status });
    return new AssistProviderError('bad_request', { status });
  };
  async function once(req, stream, onText, remainingMs) {
    const signals = [AbortSignal.timeout(Math.max(500, remainingMs))]; if (req.signal) signals.push(req.signal);
    const signal = AbortSignal.any(signals);
    let res;
    try { res = await fetchImpl(url, { method: 'POST', headers: { authorization: `Bearer ${apiKey}`, 'content-type': 'application/json', ...(stream ? { accept: 'text/event-stream' } : {}) }, body: JSON.stringify(body(req, stream)), signal, redirect: 'error' }); }
    catch (e) { if (req.signal?.aborted) throw new AssistProviderError('aborted'); throw new AssistProviderError(e?.name === 'TimeoutError' || e?.name === 'AbortError' ? 'timeout' : 'network'); }
    if (!res.ok) { try { await res.body?.cancel(); } catch { /* ignorieren */ } throw classify(res.status, res.headers); }
    const st = { emitted: false }; let reader = null;
    try {
      if (!stream) {
        const j = await res.json();
        if (j?.status === 'failed' || j?.error) throw new AssistProviderError('overloaded', { status: 200 });
        return { ...parseOutput(j.output), output: j.output || [], usage: usageOf(j.usage), model: j.model || model, emitted: false };
      }
      reader = res.body.getReader(); const dec = new TextDecoder(); let buf = '', text = '', completed = null; const items = [];
      for (;;) {
        const { value, done } = await reader.read(); if (done) break;
        buf += dec.decode(value, { stream: true });
        let i; while ((i = buf.indexOf('\n\n')) >= 0) {
          const raw = buf.slice(0, i); buf = buf.slice(i + 2);
          const data = raw.split('\n').filter((l) => l.startsWith('data:')).map((l) => l.slice(5).trimStart()).join('\n'); if (!data || data === '[DONE]') continue;
          let ev; try { ev = JSON.parse(data); } catch { throw new AssistProviderError('protocol'); }
          if (ev.type === 'response.output_text.delta' && typeof ev.delta === 'string') { text += ev.delta; st.emitted = true; onText?.(ev.delta); }
          else if (ev.type === 'response.output_item.done' && ev.item) items.push(ev.item);
          else if (ev.type === 'response.completed') completed = ev.response;
          else if (ev.type === 'response.failed' || ev.type === 'error' || ev.type === 'response.incomplete') { const e = new AssistProviderError(ev.type === 'response.incomplete' ? 'protocol' : 'overloaded', { status: 200 }); e.emitted = st.emitted; throw e; }
        }
      }
      if (!completed) { const e = new AssistProviderError('network'); e.emitted = st.emitted; throw e; }
      const output = completed.output?.length ? completed.output : items; const parsed = parseOutput(output);
      return { text: parsed.text || text, toolCalls: parsed.toolCalls, output, usage: usageOf(completed.usage), model: completed.model || model, emitted: st.emitted };
    } catch (e) {
      try { await reader?.cancel(); } catch { /* Verbindung freigeben */ }
      try { if (!reader) await res.body?.cancel(); } catch { /* ignorieren */ }
      if (e instanceof AssistProviderError) throw e;
      if (req.signal?.aborted) throw new AssistProviderError('aborted');
      const t = new AssistProviderError(e?.name === 'TimeoutError' || e?.name === 'AbortError' ? 'timeout' : 'protocol'); t.emitted = st.emitted; throw t;
    }
  }
  /** Retry nur für lesende Aufrufe vor dem ersten Ausgabezeichen (429/5xx/Netz/Timeout), im Rahmen des Gesamtbudgets. */
  async function run(req, stream, onText) {
    const t0 = Date.now(); let attempt = 0, last;
    for (;;) {
      attempt++;
      try { const r = await once(req, stream, onText, timeoutMs - (Date.now() - t0)); return { ...r, latencyMs: Date.now() - t0, attempts: attempt }; }
      catch (e) {
        last = e;
        const left = timeoutMs - (Date.now() - t0);
        if (!e.retryable || e.emitted || attempt > retries || left < 1500 || req.signal?.aborted) throw e;
        await sleep(Math.min(250 * attempt, (e.retryAfterSec || 0) * 1000 || 250 * attempt, 1500));
      }
    }
  }
  return {
    id: 'openai', simulated: false, model, real, capabilities: { streaming: true, tools: true, structured: true },
    respond: (req) => run(req, false), stream: (req, { onText } = {}) => run(req, true, onText),
  };
}

/** Regelbasierter, deterministischer Treiber für Entwicklung/Tests. Antwortet NUR aus den mitgelieferten Wissens-Auszügen; kein Sprachmodell. Immer SIMULIERT. */
export function createFakeProvider({ knowledge } = {}) {
  const LABEL = { 'vorläufig': 'Stand: vorläufig. ', 'geplant': 'Geplant, noch nicht verfügbar: ', 'nicht verfügbar': 'Derzeit nicht verfügbar: ' };
  const ctxOf = (input) => {
    for (let i = input.length - 1; i >= 0; i--) { const c = input[i]; if (c?.role === 'user' && typeof c.content === 'string' && c.content.startsWith('Kontextdaten')) { const m = /<<<DATEN\n([\s\S]*?)\nDATEN>>>/.exec(c.content); if (m) { try { return JSON.parse(m[1]); } catch { /* leer */ } } } }
    return {};
  };
  const lastUser = (input) => { for (let i = input.length - 1; i >= 0; i--) if (input[i]?.role === 'user' && !String(input[i].content).startsWith('Kontextdaten')) return String(input[i].content); return ''; };
  const answer = (text, extra = {}) => JSON.stringify({ antwort: text, unsicher: false, folgefragen: [], quellen: [], ...extra });
  function decide(req) {
    const input = req.input || [], ctx = ctxOf(input), msg = lastUser(input);
    const outputs = input.filter((x) => x?.type === 'function_call_output');
    const toolNames = new Set((req.tools || []).map((t) => t.name));
    // 1. Nach einem Tool-Ergebnis: Vorschlag erläutern
    const proposalOut = outputs.map((o) => { try { return JSON.parse(o.output); } catch { return null; } }).find((o) => o?.data?.proposal || o?.proposal);
    if (proposalOut) {
      const p = (proposalOut.data || proposalOut).proposal;
      return { text: answer(`Simulierte Antwort (kein KI-Modell): Ich habe einen Vorschlag vorbereitet. ${p.reason || ''} Bitte prüfen Sie die Vorschau; erst nach Ihrer ausdrücklichen Bestätigung wird er als Entwurf übernommen.`, { quellen: (ctx.passages || []).slice(0, 2).map((x) => x.id) }) };
    }
    if (outputs.length) return { text: answer('Simulierte Antwort (kein KI-Modell): Das Werkzeug lieferte kein verwertbares Ergebnis.', { unsicher: true }) };
    // 2. Vorschlag auslösen (nur portal mit Schreibrecht, passender Bereich, passende Absicht)
    if (toolNames.has('propose_config_change') && ctx.canPropose && /vorschlag|vorschlagen|hinterleg|eintrag|empfehl|sollte ich|sollten wir|welche .*(regel|frage)|formulier|erstell/i.test(msg)) {
      const tpl = knowledge?.template(ctx.area, ctx.branche);
      if (tpl) {
        const ops = tpl.ops.map((op) => {
          if (op.append) { const cur = Array.isArray(ctx.config?.faqs) ? ctx.config.faqs : []; const seen = new Set(cur.map((f) => f.frage)); return { path: op.path, wert: [...cur, ...op.append.filter((f) => !seen.has(f.frage))], grund: op.grund }; }
          return { path: op.path, wert: typeof op.wert === 'string' ? op.wert.replace('{firma}', ctx.config?.firma || 'Ihrem Unternehmen') : op.wert, grund: op.grund };
        });
        return { toolCalls: [{ callId: 'fake_call_1', name: 'propose_config_change', arguments: JSON.stringify({ area: ctx.area, reason: tpl.reason, ops }) }] };
      }
    }
    // 3. Antwort aus den Wissensauszügen
    const ps = ctx.passages || [];
    if (!ps.length) return { text: answer('Simulierte Antwort (kein KI-Modell): Dazu habe ich keine gesicherte Information.', { unsicher: true }) };
    const top = ps[0];
    const body = String(top.text).slice(0, 600).replace(/\s+\S*$/, top.text.length > 600 ? ' …' : '');
    return { text: answer(`Simulierte Antwort (kein KI-Modell): ${LABEL[top.status] || ''}${body}`, { folgefragen: ps.slice(1, 3).map((x) => `Mehr zu: ${x.titel}`), quellen: ps.slice(0, 2).map((x) => x.id) }) };
  }
  const result = (d, req) => {
    const text = d.text || '', toolCalls = d.toolCalls || [];
    const output = toolCalls.length ? toolCalls.map((c) => ({ type: 'function_call', call_id: c.callId, name: c.name, arguments: c.arguments })) : [{ type: 'message', role: 'assistant', content: [{ type: 'output_text', text }] }];
    return { text, toolCalls, output, usage: { inputTokens: Math.ceil(JSON.stringify(req.input || []).length / 4), outputTokens: Math.ceil((text.length || 40) / 4), cachedTokens: 0 }, model: 'fake', latencyMs: 1, attempts: 1 };
  };
  return {
    id: 'fake', simulated: true, model: 'fake', capabilities: { streaming: false, tools: true, structured: true },
    async respond(req) { return result(decide(req), req); },
    async stream(req, { onText } = {}) { const r = result(decide(req), req); if (r.text) onText?.(r.text); return r; },
  };
}

export function createNoneProvider() {
  const fail = async () => { throw new AssistProviderError('bad_request', { status: 0 }); };
  return { id: 'none', simulated: false, model: null, capabilities: { streaming: false, tools: false, structured: false }, respond: fail, stream: fail };
}

/** Wählt den Treiber aus der Konfiguration. Wirft bei unzulässiger Kombination (z. B. echter Host ohne Freigabe) – der Aufrufer meldet dann „nicht freigegeben“, es wurde nichts gesendet. */
export function createProvider({ config, knowledge, fetchImpl }) {
  const c = config.assist;
  if (c.provider === 'fake') return createFakeProvider({ knowledge });
  if (c.provider === 'openai') return createOpenAiProvider({ apiKey: c.apiKey, baseUrl: c.baseUrl, allowReal: c.allowReal, hostAllowlist: c.hostAllowlist || [], model: c.model, timeoutMs: c.timeoutMs, retries: c.retries, ...(fetchImpl ? { fetchImpl } : {}) });
  return createNoneProvider();
}
