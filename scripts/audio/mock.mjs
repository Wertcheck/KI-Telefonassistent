/* Testadapter (kein Netz, kein Schlüssel): ein Fake-GPT-Live-Server, der das dokumentierte Protokoll spricht, und ein Fake-TTS.
   Der Fake-Assistent antwortet mit den Soll-Texten des Skripts als Testton. NUR für QA – Ausgaben werden nie ausgeliefert. */
import { SR, mockSpeech, rms, toBase64, fromBase64, samplesOf } from './pcm.mjs';

export const mockTts = async (text, { who } = {}) => mockSpeech(text, { pitch: who === 'an' ? 310 : 220 });

/** Fake-Live-Server. `answers` = Soll-Texte des Assistenten (Begrüßung zuerst). Antwortet nach ≥ 700 ms Stille hinter Sprache. */
export function mockLiveConnect(answers, { onSend, continuous = false, delegateAt = -1 } = {}) {
  return async () => {
    let handler = () => {}, idx = 0, heard = false, quiet = 0, started = false, seconds = 0;
    const emit = (m) => handler(m);
    let held = null;                                            // Delegation: Antwort wird zurückgehalten, bis der Client per commentary antwortet
    const respond = (fromHold = false, heldText) => {
      const text = fromHold ? heldText : answers[idx++]; if (text === undefined) return;
      if (!fromHold && idx - 1 === delegateAt) { held = text; emit({ type: 'session.delegation.created', delegation_id: 'd1' }); return; }
      const pcm = mockSpeech(text, { pitch: 220 }), step = Math.round(SR * 0.4) * 2;
      emit({ type: 'session.output_transcript.delta', delta: text });
      for (let o = 0; o < pcm.length; o += step) emit({ type: 'session.output_audio.delta', delta: toBase64(pcm.subarray(o, Math.min(pcm.length, o + step))) });
    };
    return {
      send(m) {
        onSend?.(m);
        if (m.type === 'session.start') { started = true; emit({ type: 'session.started', session: { id: 'mock' } }); }
        else if (m.type === 'session.input_audio.append') {
          if (!started) throw new Error('Audio vor session.started gesendet');
          const c = fromBase64(m.audio), ms = (samplesOf(c) / SR) * 1000; seconds += ms / 1000;
          if (idx === 0 && !heard && seconds > 0.2) respond();                   // Begrüßung
          else if (rms(c) > 500) { heard = true; quiet = 0; }
          else if (heard && (quiet += ms) >= 700) { heard = false; respond(); }
          if (continuous) emit({ type: 'session.output_audio.delta', delta: toBase64(Buffer.alloc(c.length)) });   // vollduplex: Stille wird mitgestreamt
        } else if (m.type === 'session.commentary.append') { if (held !== null) { const h = held; held = null; respond(true, h); } }
        else if (m.type === 'session.close') emit({ type: 'session.closed', usage: { seconds: +seconds.toFixed(1) } });
      },
      onMessage: (f) => { handler = f; },
      close() {},
    };
  };
}
