// Réglages communs du moteur d'IA : tout est local, rien n'est téléchargé ici.
import * as T from './vendor/transformers.min.js';

export function setupEnv() {
  T.env.allowRemoteModels = false;
  T.env.allowLocalModels = true;
  T.env.localModelPath = '/models/';
  T.env.useBrowserCache = false;
  const ort = T.env.backends?.onnx;
  if (ort?.wasm) {
    ort.wasm.wasmPaths = new URL('./vendor/ort/', import.meta.url).href;
    ort.wasm.numThreads = Math.max(1, Math.min(8, (navigator.hardwareConcurrency || 4) - 2));
  }
  return T;
}

export const errText = (e) => String(e?.message || e || 'erreur inconnue');
