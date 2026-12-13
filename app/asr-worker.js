// Moteur de transcription : Whisper (carte graphique si possible)
import { setupEnv, errText } from './engine-env.js';
const T = setupEnv();

let asr = null;
let inv = {};

async function detectLang(audio) {
  const gc = asr.model.generation_config;
  const f = (await asr.processor(audio)).input_features;
  const out = await asr.model.generate({ inputs: f, decoder_input_ids: [gc.decoder_start_token_id], max_new_tokens: 1 });
  const ids = out.tolist()[0];
  return inv[Number(ids[ids.length - 1])] || null;
}

let chain = Promise.resolve();
self.onmessage = ({ data: m }) => {
  chain = chain.then(() => handle(m)).catch(() => {});
};

async function handle(m) {
  if (m.type === 'load') {
    try {
      asr = await T.pipeline('automatic-speech-recognition', m.id, { device: m.device, dtype: m.dtype });
      inv = {};
      for (const [k, v] of Object.entries(asr.model.generation_config?.lang_to_id || {})) inv[v] = k.slice(2, -2);
      await asr(new Float32Array(16000), { language: 'fr', task: 'transcribe' });
      self.postMessage({ type: 'loaded' });
    } catch (e) {
      self.postMessage({ type: 'error', error: errText(e) });
    }
    return;
  }
  if (m.type === 'asr') {
    const t0 = performance.now();
    try {
      let lang = m.lang;
      if (m.detect || !lang) {
        try { lang = (await detectLang(m.audio)) || lang || 'fr'; } catch { lang = lang || 'fr'; }
      }
      const r = await asr(m.audio, { language: lang, task: 'transcribe' });
      self.postMessage({ type: 'asr', id: m.id, text: r?.text || '', lang, ms: performance.now() - t0 });
    } catch (e) {
      self.postMessage({ type: 'asr', id: m.id, text: '', lang: m.lang, ms: performance.now() - t0, error: errText(e) });
    }
  }
}
