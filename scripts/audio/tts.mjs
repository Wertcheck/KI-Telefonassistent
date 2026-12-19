/* Anrufer-Stimme: OpenAI Text-to-Speech (/v1/audio/speech, response_format "pcm" = 24 kHz, 16 Bit, mono, little-endian).
   Antworten werden nie ausgegeben (nur HTTP-Status). Schlüssel nur im Speicher. */
const URL_SPEECH = 'https://api.openai.com/v1/audio/speech';

export function createTts({ key, model = 'gpt-4o-mini-tts', fetchImpl = globalThis.fetch }) {
  return async (text, { voice, instructions }) => {
    const r = await fetchImpl(URL_SPEECH, {
      method: 'POST', headers: { 'content-type': 'application/json', authorization: `Bearer ${key}` },
      body: JSON.stringify({ model, voice, input: text, instructions, response_format: 'pcm' }),
    });
    if (!r.ok) throw new Error(`TTS-Fehler ${r.status}`);
    const b = Buffer.from(await r.arrayBuffer());
    return b.length & 1 ? b.subarray(0, b.length - 1) : b;
  };
}
