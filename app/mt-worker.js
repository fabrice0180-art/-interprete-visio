// Moteur de traduction : NLLB-200 (local, processeur)
import { setupEnv, errText } from './engine-env.js';
const T = setupEnv();

const NLLB = {
  fr: 'fra_Latn', en: 'eng_Latn', uk: 'ukr_Cyrl', ru: 'rus_Cyrl', de: 'deu_Latn', es: 'spa_Latn',
  it: 'ita_Latn', pl: 'pol_Latn', pt: 'por_Latn', ro: 'ron_Latn', nl: 'nld_Latn', ar: 'arb_Arab',
  zh: 'zho_Hans', tr: 'tur_Latn'
};
let tr = null;
let chain = Promise.resolve();

self.onmessage = ({ data: m }) => {
  chain = chain.then(() => handle(m)).catch(() => {});
};

async function handle(m) {
  if (m.type === 'load') {
    try {
      tr = await T.pipeline('translation', m.id, { dtype: m.dtype, device: m.device || 'wasm' });
      await tr('Bonjour.', { src_lang: NLLB.fr, tgt_lang: NLLB.en, max_new_tokens: 8 });
      self.postMessage({ type: 'loaded' });
    } catch (e) {
      self.postMessage({ type: 'error', error: errText(e) });
    }
    return;
  }
  if (m.type === 'tr') {
    const t0 = performance.now();
    try {
      const s = NLLB[m.src], t = NLLB[m.tgt];
      if (!s || !t || !tr) { self.postMessage({ type: 'tr', id: m.id, text: null }); return; }
      const o = await tr(m.text, { src_lang: s, tgt_lang: t, max_new_tokens: 320 });
      self.postMessage({ type: 'tr', id: m.id, text: o?.[0]?.translation_text ?? null, ms: performance.now() - t0 });
    } catch (e) {
      self.postMessage({ type: 'tr', id: m.id, text: null, error: errText(e) });
    }
  }
}
