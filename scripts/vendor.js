// Copie le moteur d'IA (transformers.js + onnxruntime) dans l'application,
// pour qu'il fonctionne sans Internet et sans CDN.
const fs = require('fs');
const path = require('path');

const root = path.join(__dirname, '..');
const out = path.join(root, 'app', 'vendor');
const ort = path.join(out, 'ort');
fs.mkdirSync(ort, { recursive: true });

const tjs = path.join(root, 'node_modules', '@huggingface', 'transformers', 'dist', 'transformers.min.js');
fs.copyFileSync(tjs, path.join(out, 'transformers.min.js'));

const ortDir = path.join(root, 'node_modules', 'onnxruntime-web', 'dist');
let n = 0;
for (const f of fs.readdirSync(ortDir)) {
  if (/^ort-wasm-simd-threaded\.(asyncify|jsep)\.(mjs|wasm)$/.test(f)) {
    fs.copyFileSync(path.join(ortDir, f), path.join(ort, f));
    n++;
  }
}
if (n < 2) throw new Error('Fichiers onnxruntime introuvables');
console.log(`Moteur copié dans app/vendor (${n} fichiers onnxruntime)`);
