// Moteur de résumé : Qwen3 (local, carte graphique si possible)
import { setupEnv, errText } from './engine-env.js';
const T = setupEnv();

let tok = null, model = null;
let chain = Promise.resolve();

self.onmessage = ({ data: m }) => {
  chain = chain.then(() => handle(m)).catch(() => {});
};

async function handle(m) {
  if (m.type === 'load') {
    try {
      tok = await T.AutoTokenizer.from_pretrained(m.id);
      model = await T.AutoModelForCausalLM.from_pretrained(m.id, { dtype: m.dtype, device: m.device });
      self.postMessage({ type: 'loaded' });
    } catch (e) {
      self.postMessage({ type: 'error', error: errText(e) });
    }
    return;
  }
  if (m.type === 'gen') {
    try {
      const inputs = tok.apply_chat_template(m.messages, { add_generation_prompt: true, return_dict: true, enable_thinking: false });
      const n = inputs.input_ids.dims[1];
      const streamer = new T.TextStreamer(tok, {
        skip_prompt: true, skip_special_tokens: true,
        callback_function: (t) => self.postMessage({ type: 'tok', id: m.id, text: t })
      });
      const out = await model.generate({ ...inputs, max_new_tokens: m.max || 1024, do_sample: false, repetition_penalty: 1.05, streamer });
      let text = tok.batch_decode(out.slice(null, [n, null]), { skip_special_tokens: true })[0] || '';
      text = text.replace(/<think>[\s\S]*?<\/think>/g, '').replace(/^\s*<\/?think>\s*/g, '').trim();
      self.postMessage({ type: 'done', id: m.id, text, inTokens: n });
    } catch (e) {
      self.postMessage({ type: 'done', id: m.id, text: '', error: errText(e) });
    }
  }
}
