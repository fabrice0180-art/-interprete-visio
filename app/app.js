// Interprète visio — interface et logique du cours
const api = window.api;
const $ = (s) => document.querySelector(s);

const LANGS = { fr: 'Français', en: 'Anglais', uk: 'Ukrainien', ru: 'Russe', de: 'Allemand', es: 'Espagnol', it: 'Italien', pl: 'Polonais', pt: 'Portugais', ro: 'Roumain', nl: 'Néerlandais', ar: 'Arabe', zh: 'Chinois', tr: 'Turc' };
const LANG_NATIVE = { fr: 'français', en: 'anglais', uk: 'ukrainien', ru: 'russe', de: 'allemand', es: 'espagnol', it: 'italien', pl: 'polonais', pt: 'portugais', ro: 'roumain', nl: 'néerlandais', ar: 'arabe', zh: 'chinois', tr: 'turc' };
const DEF = { src: 'auto', tgt: 'ru', sum: 'fr', mic: true, fs: 34, mode: 'visio', url: '', sourceId: null, sourceName: '', deepl: true, theme: 'blanc' };
let S = { ...DEF };
let INFO = null;

const opt = (o, sel) => Object.entries(o).map(([k, v]) => `<option value="${k}"${k === sel ? ' selected' : ''}>${v}</option>`).join('');
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const fmt = (s) => { s = Math.max(0, Math.floor(s)); const h = Math.floor(s / 3600), m = Math.floor(s % 3600 / 60), x = s % 60; return (h ? String(h).padStart(2, '0') + ':' : '') + String(m).padStart(2, '0') + ':' + String(x).padStart(2, '0'); };
const fmtH = (s) => { s = Math.max(0, Math.floor(s)); return [Math.floor(s / 3600), Math.floor(s % 3600 / 60), s % 60].map((n) => String(n).padStart(2, '0')).join(':'); };
const gb = (b) => b > 1e9 ? (b / 1e9).toFixed(2).replace('.', ',') + ' Go' : Math.round(b / 1e6) + ' Mo';
const setPill = (t, c) => { $('#pilltxt').textContent = t; $('#pill').className = c || ''; };
const livest = (t) => { $('#livest').textContent = t || ''; if (typeof pushOverlay === 'function') pushOverlay(); };
const saveS = () => api.setSettings({ ui: S });
const errMsg = (e) => String(e?.message || e).replace(/^Error invoking remote method '[^']+': (Error: )?/, '');

/* =================== Moteurs =================== */
let GPU = { ok: false, f16: false, name: '' };
let PLAN = null, CHOSEN = null;
let asrW = null, mtW = null, llmW = null;
let asrReady = false, mtReady = false;

async function gpuInfo() {
  try {
    const a = await navigator.gpu?.requestAdapter({ powerPreference: 'high-performance' });
    if (!a) return { ok: false, f16: false, name: '' };
    return { ok: true, f16: a.features.has('shader-f16'), name: a.info?.description || a.info?.vendor || 'carte graphique' };
  } catch { return { ok: false, f16: false, name: '' }; }
}
const M = (id, dtype, device) => ({ id, dtype, device, files: typeof dtype === 'string' ? null : Object.entries(dtype) });
function buildPlan(g) {
  const asr = g.f16
    ? [M('onnx-community/whisper-large-v3-turbo', { encoder_model: 'fp16', decoder_model_merged: 'q4' }, 'webgpu'),
       M('onnx-community/whisper-small', { encoder_model: 'fp32', decoder_model_merged: 'q4' }, 'webgpu')]
    : g.ok
      ? [M('onnx-community/whisper-small', { encoder_model: 'fp32', decoder_model_merged: 'q4' }, 'webgpu')]
      : [M('onnx-community/whisper-base', { encoder_model: 'q8', decoder_model_merged: 'q8' }, 'wasm')];
  const mt = [M('Xenova/nllb-200-distilled-600M', { encoder_model: 'q8', decoder_model_merged: 'q8' }, 'wasm')];
  const q = g.f16 ? 'q4f16' : g.ok ? 'q4' : 'q8';
  const dev = g.ok ? 'webgpu' : 'wasm';
  const llm = [M('onnx-community/Qwen3-4B-ONNX', { model: q }, dev), M('onnx-community/Qwen3-1.7B-ONNX', { model: q }, dev)];
  return { asr, mt, llm };
}
// le fichier "model" d'un LLM se charge avec dtype = "q4f16" (chaîne)
const dtypeFor = (c) => (c.files.length === 1 && c.files[0][0] === 'model' ? c.files[0][1] : Object.fromEntries(c.files));

function workerCall(w, msg, transfer) {
  return new Promise((resolve) => {
    const id = Math.random().toString(36).slice(2);
    const h = ({ data }) => { if (data.id === id && data.type !== 'tok') { w.removeEventListener('message', h); resolve(data); } };
    w.addEventListener('message', h);
    w.postMessage({ ...msg, id }, transfer || []);
  });
}
function workerLoad(url, c) {
  return new Promise((resolve, reject) => {
    const w = new Worker(url, { type: 'module' });
    const h = ({ data }) => {
      if (data.type === 'loaded') { w.removeEventListener('message', h); resolve(w); }
      if (data.type === 'error') { w.removeEventListener('message', h); w.terminate(); reject(new Error(data.error)); }
    };
    w.addEventListener('message', h);
    w.addEventListener('error', (e) => reject(new Error(e.message || 'Erreur du moteur')));
    w.postMessage({ type: 'load', id: c.id, dtype: dtypeFor(c), device: c.device });
  });
}
const nice = (id) => ({ 'onnx-community/whisper-large-v3-turbo': 'Whisper Turbo', 'onnx-community/whisper-small': 'Whisper Small', 'onnx-community/whisper-base': 'Whisper Base', 'Xenova/nllb-200-distilled-600M': 'NLLB-200', 'onnx-community/Qwen3-4B-ONNX': 'Qwen3 4B', 'onnx-community/Qwen3-1.7B-ONNX': 'Qwen3 1.7B' }[id] || id);

async function initEngines() {
  GPU = await gpuInfo();
  PLAN = buildPlan(GPU);
  const plan = Object.fromEntries(Object.entries(PLAN).map(([k, l]) => [k, l.map((c) => ({ id: c.id, files: c.files, dtype: c.dtype, device: c.device }))]));
  const have = await api.modelsCheck(plan);
  if (!have.asr || !have.mt || !have.llm) {
    $('#engbox').classList.add('first');
    $('#engtxt').textContent = 'Première utilisation : il faut installer les moteurs d\'intelligence artificielle sur cet ordinateur (environ 4 à 5 Go, une seule fois). Ensuite tout fonctionne sans Internet.';
    $('#engdet').textContent = GPU.ok ? `Carte graphique détectée : ${GPU.name}${GPU.f16 ? '' : ' (mode compatible)'}.` : 'Aucune carte graphique compatible : les moteurs tourneront sur le processeur, plus lentement.';
    $('#install').classList.remove('hidden');
    setPill('Moteurs à installer', 'busy');
    return;
  }
  CHOSEN = have;
  await loadEngines();
}
$('#install').onclick = async () => {
  $('#install').disabled = true;
  $('#engbar').classList.remove('hidden');
  $('#engtxt').textContent = 'Installation des moteurs…';
  setPill('Installation…', 'busy');
  const plan = Object.fromEntries(Object.entries(PLAN).map(([k, l]) => [k, l.map((c) => ({ id: c.id, files: c.files, dtype: c.dtype, device: c.device }))]));
  try {
    CHOSEN = await api.modelsEnsure(plan);
    $('#install').classList.add('hidden');
    $('#engbox').classList.remove('first');
    await loadEngines();
  } catch (e) {
    $('#engtxt').innerHTML = '<span class="warn">Installation interrompue.</span> ';
    $('#engtxt').append(document.createTextNode(errMsg(e) + ' — vérifie la connexion Internet puis réessaie : ce qui est déjà téléchargé est conservé.'));
    $('#install').disabled = false;
    setPill('Installation interrompue', '');
  }
};
api.onModelsProgress(({ done, total }) => {
  $('#engbar span').style.width = (total ? Math.round(done / total * 100) : 0) + '%';
  $('#engdet').textContent = `${gb(done)} sur ${gb(total)}`;
});

async function loadEngines() {
  $('#engbar').classList.add('hidden');
  $('#engtxt').textContent = 'Chargement des moteurs…';
  setPill('Chargement des moteurs…', 'busy');
  $('#engdet').textContent = '';
  const t0 = performance.now();
  const [a, m] = await Promise.allSettled([loadAsr(), loadMt()]);
  if (a.status === 'rejected') {
    $('#engtxt').innerHTML = '<span class="warn">Le moteur de transcription n\'a pas démarré.</span>';
    $('#engdet').textContent = a.reason?.message || String(a.reason);
    setPill('Erreur moteur', '');
    return;
  }
  const s = Math.round((performance.now() - t0) / 1000);
  $('#engtxt').textContent = 'Moteurs prêts.';
  $('#engdet').textContent = `Transcription : ${nice(CHOSEN.asr.id)} (${CHOSEN.asr.device === 'webgpu' ? 'carte graphique' : 'processeur'}) · Traduction : ${m.status === 'fulfilled' ? nice(CHOSEN.mt.id) : 'indisponible'} · Résumé : ${nice(CHOSEN.llm.id)} · prêt en ${s} s`;
  setPill('Prêt', 'ready');
  $('#start').disabled = false;
}
async function loadAsr() {
  if (asrReady) return;
  asrW = await workerLoad('./asr-worker.js', CHOSEN.asr);
  asrReady = true;
}
async function loadMt() {
  if (mtReady) return;
  mtW = await workerLoad('./mt-worker.js', CHOSEN.mt);
  mtReady = true;
}

/* =================== Thèmes de couleurs =================== */
const THEMES = [
  { id: 'blanc', name: 'Blanc et noir', sw: ['#ffffff', '#000000', '#d4d4d4'] },
  { id: 'auto', name: 'Automatique', sw: ['#ffffff', '#101418', '#ffd84a'] },
  { id: 'clair', name: 'Clair', sw: ['#ffffff', '#f3f5f8', '#ffd84a'] },
  { id: 'sombre', name: 'Sombre', sw: ['#0b0e12', '#101418', '#ffd84a'] },
  { id: 'nuit', name: 'Nuit bleue', sw: ['#0a1428', '#06101f', '#38bdf8'] },
  { id: 'soleil', name: 'Coucher de soleil', sw: ['#2c1340', '#ff5a7a', '#ff8a4c'] },
  { id: 'foret', name: 'Forêt', sw: ['#0e1712', '#20342a', '#7bd389'] },
  { id: 'lavande', name: 'Lavande', sw: ['#faf7ff', '#e2d8f3', '#8b5cf6'] },
  { id: 'rose', name: 'Rose poudré', sw: ['#fff8f6', '#f1d6d8', '#e86a8a'] },
  { id: 'contraste', name: 'Contraste élevé', sw: ['#000000', '#ffffff', '#ffff00'] }
];
const THEME_VARS = ['pan', 'pan-ink', 'pan-mut', 'pan-btn', 'pan-btnline', 'pan-tag', 'pan-line', 'acc', 'acc-ink', 'acc-txt', 'red'];
function themeColors() {
  const cs = getComputedStyle(document.documentElement);
  return Object.fromEntries(THEME_VARS.map((v) => [v, cs.getPropertyValue('--' + v).trim()]));
}
function applyTheme(id) {
  if (!THEMES.some((t) => t.id === id)) id = 'auto';
  if (id === 'auto') delete document.documentElement.dataset.theme;
  else document.documentElement.dataset.theme = id;
  for (const b of document.querySelectorAll('#themes button')) b.setAttribute('aria-pressed', String(b.dataset.id === id));
  api.setTheme?.(themeColors());
}
function buildThemes() {
  const box = $('#themes');
  box.innerHTML = '';
  for (const t of THEMES) {
    const b = document.createElement('button');
    b.type = 'button'; b.dataset.id = t.id; b.setAttribute('aria-pressed', 'false');
    const sw = document.createElement('span'); sw.className = 'sw'; sw.setAttribute('aria-hidden', 'true');
    for (const c of t.sw) { const i = document.createElement('i'); i.style.background = c; sw.append(i); }
    b.append(sw, document.createTextNode(t.name));
    b.onclick = () => { S.theme = t.id; saveS(); applyTheme(t.id); };
    box.append(b);
  }
}
matchMedia('(prefers-color-scheme: dark)').addEventListener('change', () => { if ((S.theme || 'auto') === 'auto') api.setTheme?.(themeColors()); });

/* =================== Interface : réglages =================== */
function fillUi() {
  $('#src').innerHTML = opt({ auto: 'Détection automatique', ...LANGS }, S.src);
  $('#tgt').innerHTML = opt(LANGS, S.tgt);
  $('#sum').innerHTML = opt(LANGS, S.sum);
  $('#mic').checked = !!S.mic;
  $('#url').value = S.url || '';
  document.documentElement.style.setProperty('--fs', S.fs + 'px');
  setMode(S.mode);
  if (S.sourceName) $('#picked').textContent = 'Choisi : ' + S.sourceName;
  buildThemes(); applyTheme(S.theme);
}
for (const id of ['src', 'tgt', 'sum']) $('#' + id).onchange = (e) => { S[id] = e.target.value; saveS(); };
$('#mic').onchange = (e) => { S.mic = e.target.checked; saveS(); };
$('#url').onchange = (e) => { S.url = e.target.value.trim(); saveS(); };
$('#fsm').onclick = () => { S.fs = Math.max(20, S.fs - 4); document.documentElement.style.setProperty('--fs', S.fs + 'px'); saveS(); pushOverlay(); };
$('#fsp').onclick = () => { S.fs = Math.min(72, S.fs + 4); document.documentElement.style.setProperty('--fs', S.fs + 'px'); saveS(); pushOverlay(); };
function setMode(m) {
  S.mode = m;
  $('#mVisio').setAttribute('aria-pressed', m === 'visio');
  $('#mScreen').setAttribute('aria-pressed', m === 'screen');
  $('#pVisio').classList.toggle('hidden', m !== 'visio');
  $('#pScreen').classList.toggle('hidden', m !== 'screen');
}
$('#mVisio').onclick = () => { if (!recording) { setMode('visio'); saveS(); } };
$('#mScreen').onclick = () => { if (!recording) { setMode('screen'); saveS(); } };

$('#openVisio').onclick = async () => {
  const u = $('#url').value.trim();
  if (!u) { $('#url').focus(); return; }
  S.url = u; saveS();
  const r = await api.visioOpen(u);
  if (!r.ok) livest('Lien invalide : ' + r.error);
};
$('#focusVisio').onclick = () => api.visioFocus();
api.onVisioOpen(() => $('#focusVisio').classList.remove('hidden'));
api.onVisioClosed(() => { $('#focusVisio').classList.add('hidden'); if (recording && S.mode === 'visio') stop(); });

$('#pick').onclick = async () => {
  $('#grid').innerHTML = '<p class="small">Recherche des écrans et fenêtres…</p>';
  $('#modal').classList.remove('hidden');
  const r = await api.sources();
  const g = $('#grid'); g.textContent = '';
  if (r.denied) {
    g.innerHTML = '<div><p><b>macOS doit autoriser Interprète visio à enregistrer l\'écran.</b></p><p class="small">Réglages Système → Confidentialité et sécurité → Enregistrement de l\'écran et de l\'audio système : active Interprète visio, puis relance le logiciel.</p><button id="opensec" style="margin-top:10px">Ouvrir les Réglages</button></div>';
    $('#opensec').onclick = () => api.openScreenSettings();
    return;
  }
  for (const s of r.list) {
    const b = document.createElement('button');
    const img = document.createElement('img'); img.src = s.thumb; img.alt = '';
    const sp = document.createElement('span'); sp.textContent = s.name;
    b.append(img, sp);
    b.onclick = () => { S.sourceId = s.id; S.sourceName = s.name; saveS(); $('#picked').textContent = 'Choisi : ' + s.name; $('#modal').classList.add('hidden'); };
    g.append(b);
  }
};
$('#mclose').onclick = () => $('#modal').classList.add('hidden');
$('#chdir').onclick = async () => { const d = await api.chooseDir(); if (d) $('#savedir').textContent = 'Cours enregistrés dans : ' + d; };
$('#openDir').onclick = () => api.openPath();

/* =================== Mini interface (bandeau toute largeur, au-dessus de la visio) =================== */
let overlayOn = false;
const ovLabel = () => { $('#ovb').textContent = overlayOn ? 'Fermer la mini interface' : 'Mini interface'; };
$('#ovb').onclick = async () => {
  if (overlayOn) { await api.overlayClose(); overlayOn = false; }
  else { await api.overlayOpen(); overlayOn = true; api.setTheme(themeColors()); setTimeout(pushOverlay, 400); api.mainMinimize(); }
  ovLabel();
};
api.onOverlayClosed(() => { overlayOn = false; ovLabel(); });
api.onOverlayReady(() => { api.setTheme(themeColors()); pushOverlay(); });
let ovState = { tr: '', or: '', prov: false };
let stopping = false;
function pushOverlay() {
  if (!overlayOn) return;
  const hist = [];
  for (let i = Math.max(0, segs.length - 4); i < segs.length; i++) {
    const s = segs[i];
    if (typeof s.tr === 'string' && s.tr) hist.push({ i, tr: s.tr, or: s.orig });
  }
  api.overlayText({
    ...ovState, fs: S.fs, hist, course: meta?.at || null,
    ctl: { rec: recording, paused, ready: asrReady, busy: stopping, clock: $('#clock').textContent, st: $('#livest').textContent }
  });
}
api.onMiniCmd((c) => {
  if (c === 'play') { if (recording && paused) resume(); else if (!recording) start(); }
  else if (c === 'pause') { if (recording && !paused) pause(); else if (paused) resume(); }
  else if (c === 'stop') stop();
});

/* =================== Capture et découpage de la parole =================== */
const FR = 480; // 30 ms à 16 kHz
let ac = null, inRate = 48000;
let carry = new Float32Array(0), rsPos = 0, frameBuf = new Float32Array(FR), fbLen = 0, totalFrames = 0;
let inSeg = false, seg = [], segStart = 0, speech = 0, sil = 0, noise = 0.004, pre = [], level = 0;
let lastPartialFrames = 0;
const finals = [];

function onAudio(x) {
  if (paused) return;
  const ratio = inRate / 16000;
  const buf = new Float32Array(carry.length + x.length); buf.set(carry); buf.set(x, carry.length);
  let p = rsPos; const out = [];
  while (p + ratio <= buf.length) {
    let s = 0, n = 0;
    for (let i = Math.floor(p); i < Math.floor(p + ratio); i++) { s += buf[i]; n++; }
    out.push(n ? s / n : 0); p += ratio;
  }
  const keep = Math.floor(p); carry = buf.slice(keep); rsPos = p - keep;
  for (const v of out) { frameBuf[fbLen++] = v; if (fbLen === FR) { onFrame(frameBuf.slice()); fbLen = 0; } }
}
function onFrame(f) {
  totalFrames++;
  let e = 0; for (const v of f) e += v * v;
  const rms = Math.sqrt(e / f.length);
  level = Math.max(rms, level * 0.85);
  const thr = Math.max(0.006, noise * 3), sp = rms > thr;
  if (!sp) noise = noise * 0.97 + rms * 0.03;
  if (!inSeg) {
    pre.push(f); if (pre.length > 8) pre.shift();
    if (sp) { inSeg = true; seg = [...pre]; segStart = totalFrames - pre.length; speech = 1; sil = 0; pre = []; lastPartialFrames = 0; }
    return;
  }
  seg.push(f); if (sp) { speech++; sil = 0; } else sil++;
  const dur = seg.length * 0.03;
  if ((sil >= 17 && dur >= 1.2) || dur >= 12) flushSeg();
  else if (sil >= 34 && dur < 1.2) { if (speech >= 12) flushSeg(); else { inSeg = false; seg = []; } }
}
const segAudio = (frames) => { const a = new Float32Array(frames.length * FR); frames.forEach((f, i) => a.set(f, i * FR)); return a; };
function flushSeg() {
  if (!inSeg || !seg.length) { inSeg = false; return; }
  if (speech >= 12) finals.push({ audio: segAudio(seg), t0: segStart * 0.03, t1: (segStart + seg.length) * 0.03 });
  inSeg = false; seg = []; speech = 0; sil = 0; lastPartialFrames = 0;
}

/* =================== Transcription quasi temps réel =================== */
let asrBusy = false, asrMs = 600, votes = [], locked = null, lastLang = null, nFinal = 0;
const BAD = [/amara\.org/i, /sous-?titr/i, /merci d'avoir regard/i, /thanks? (you )?for watching/i, /субтитр/i, /продолжение следует/i, /дякую за перегляд/i, /спасибо за просмотр/i, /подписывайтесь/i, /abonnez-vous/i];
function clean(t) {
  t = (t || '').replace(/\s+/g, ' ').trim();
  if (t.length < 2 || !/[\p{L}\p{N}]/u.test(t)) return '';
  if (BAD.some((r) => r.test(t)) && t.length < 90) return '';
  return t.replace(/(\b.{3,40}?[.!?,]?\s)(\1){3,}/g, '$1');
}
function langPlan(final) {
  if (S.src !== 'auto') return { lang: S.src, detect: false };
  if (final) { nFinal++; if (locked && nFinal % 8) return { lang: locked, detect: false }; return { lang: locked || lastLang, detect: true }; }
  return locked || lastLang ? { lang: locked || lastLang, detect: false } : { lang: null, detect: true };
}
function vote(l) {
  if (!l || S.src !== 'auto') return;
  lastLang = l; votes.push(l); votes = votes.slice(-5);
  const c = {}; for (const v of votes) c[v] = (c[v] || 0) + 1;
  const [best, n] = Object.entries(c).sort((a, b) => b[1] - a[1])[0];
  locked = n >= 3 ? best : null;
}
async function runAsr(audio, lp) {
  asrBusy = true;
  try {
    const r = await workerCall(asrW, { type: 'asr', audio, lang: lp.lang, detect: lp.detect }, [audio.buffer]);
    asrMs = asrMs * 0.7 + (r.ms || 600) * 0.3;
    return r;
  } finally { asrBusy = false; }
}
let pump = null;
function startPump() {
  pump = setInterval(async () => {
    if (!asrReady || asrBusy) return;
    if (finals.length) {
      const q = finals.shift();
      const lp = langPlan(true);
      const r = await runAsr(q.audio, lp);
      if (lp.detect) vote(r.lang);
      const orig = clean(r.text);
      if (orig) addFinal({ t: q.t0, e: q.t1, lang: r.lang || lp.lang || 'fr', orig });
      showLag();
      return;
    }
    // texte provisoire pendant que la personne parle
    if (recording && inSeg && seg.length * 0.03 >= 0.8) {
      const gap = Math.max(0.6, (asrMs / 1000) * 1.3);
      if ((seg.length - lastPartialFrames) * 0.03 >= gap) {
        lastPartialFrames = seg.length;
        const lp = langPlan(false);
        const r = await runAsr(segAudio(seg), lp);
        if (lp.detect) vote(r.lang);
        const t = clean(r.text);
        if (t && inSeg) showPartial(t, r.lang || lp.lang || 'fr');
      }
    }
  }, 100);
}
function showLag() { $('#lag').textContent = finals.length > 1 ? `${finals.length} phrases en attente` : ''; }

/* =================== Traduction =================== */
let mtChain = Promise.resolve(), partialBusy = false, partialNext = null;
function translate(text, src) {
  if (!text) return Promise.resolve(text);
  if (src === S.tgt) return Promise.resolve(text);
  if (!mtReady) return Promise.resolve(null);
  return workerCall(mtW, { type: 'tr', text, src, tgt: S.tgt }).then((r) => r.text);
}
function showPartial(text, lang) {
  $('#liveor').textContent = lang === S.tgt ? '' : text;
  $('#liveor').classList.add('prov');
  if (lang === S.tgt) { setLiveTr(text, true); return; }
  partialNext = { text, lang };
  if (!partialBusy) nextPartial();
}
async function nextPartial() {
  if (!partialNext) return;
  const p = partialNext; partialNext = null; partialBusy = true;
  const tr = await translate(p.text, p.lang).catch(() => null);
  partialBusy = false;
  if (tr && inSeg) setLiveTr(tr, true);
  if (partialNext) nextPartial();
}
function setLiveTr(t, prov) {
  $('#livetr').textContent = t;
  $('#livetr').classList.toggle('prov', !!prov);
  ovState = { tr: t, or: $('#liveor').textContent, prov: !!prov };
  pushOverlay();
}

/* =================== DeepL (facultatif) avec bascule locale =================== */
const DL = { tail: null, builtin: false, hasBuiltin: false, count: 0, limit: 0, exhausted: false, keyBad: false, lastErr: null, editing: false };
const setDlKeyInfo = (i) => { DL.tail = i?.deeplTail ?? i?.tail ?? null; DL.builtin = !!(i?.deeplBuiltin ?? i?.builtin); DL.hasBuiltin = !!(i?.deeplHasBuiltin ?? i?.hasBuiltin); };
const nf = (n) => Math.round(n).toLocaleString('fr-FR');
function renderDl() {
  const st = $('#dlState'), barEl = $('#dlBar');
  $('#dlOn').checked = !!S.deepl;
  const hasKey = !!DL.tail && !DL.editing;
  $('#dlKeyRow').classList.toggle('hidden', hasKey);
  $('#dlChange').classList.toggle('hidden', !hasKey);
  $('#dlDel').classList.toggle('hidden', !DL.tail || DL.builtin);
  $('#dlChange').textContent = DL.builtin ? 'Utiliser ma propre clé' : 'Changer la clé';
  $('#dlDel').textContent = DL.hasBuiltin ? 'Revenir à la clé intégrée' : 'Supprimer la clé';
  barEl.classList.toggle('hidden', !(hasKey && DL.limit));
  if (DL.limit) barEl.querySelector('span').style.width = Math.min(100, DL.count / DL.limit * 100) + '%';
  st.textContent = '';
  if (!DL.tail) { st.textContent = 'Aucune clé : traduction 100 % sur l\'ordinateur.'; return; }
  const b = document.createElement('span');
  if (DL.keyBad) { b.className = 'warn'; b.textContent = 'Clé refusée par DeepL : traducteur local utilisé.'; }
  else if (DL.exhausted) { b.className = 'warn'; b.textContent = 'Quota DeepL épuisé pour ce mois : traducteur local utilisé.'; }
  else if (!S.deepl) { b.textContent = 'DeepL désactivé : traducteur local utilisé.'; }
  else if (DL.lastErr === 'offline' || DL.lastErr === 'timeout') { b.className = 'warn'; b.textContent = 'DeepL injoignable : traducteur local utilisé.'; }
  else { b.className = 'okc'; b.textContent = 'DeepL actif.'; }
  st.append(b, document.createTextNode((DL.builtin ? ' Clé intégrée au logiciel' : ` Clé …${DL.tail}`) + (DL.limit ? ` · ${nf(Math.min(DL.count, DL.limit))} / ${nf(DL.limit)} caractères ce mois` : '')));
}
async function refreshUsage() {
  if (!DL.tail) return;
  const r = await api.deeplUsage();
  if (r.ok) {
    DL.count = r.data.character_count || 0; DL.limit = r.data.character_limit || 0;
    DL.exhausted = !!DL.limit && DL.count >= DL.limit; DL.keyBad = false; DL.lastErr = null;
  } else if (r.code === 'quota') DL.exhausted = true;
  else if (r.code === 'key') DL.keyBad = true;
  else DL.lastErr = r.code;
  renderDl();
}
$('#dlOn').onchange = (e) => { S.deepl = e.target.checked; saveS(); renderDl(); };
$('#dlSave').onclick = async () => {
  const k = $('#dlKey').value.trim();
  if (!k) { $('#dlKey').focus(); return; }
  $('#dlSave').disabled = true; $('#dlState').textContent = 'Vérification de la clé…';
  const r = await api.deeplSetKey(k);
  $('#dlSave').disabled = false;
  if (r.ok) {
    $('#dlKey').value = ''; setDlKeyInfo(r); DL.editing = false; DL.keyBad = false; DL.exhausted = false; DL.lastErr = null;
    DL.count = r.usage?.character_count || 0; DL.limit = r.usage?.character_limit || 0;
    DL.exhausted = !!DL.limit && DL.count >= DL.limit;
    S.deepl = true; saveS(); renderDl();
  } else {
    renderDl();
    const m = { key: 'Clé refusée : vérifie qu\'elle est complète (elle se termine par « :fx » pour l\'offre gratuite).', offline: 'Pas de connexion à DeepL : réessaie quand Internet fonctionne.', timeout: 'DeepL ne répond pas : réessaie plus tard.', quota: 'Clé valide, mais le quota du mois est déjà épuisé.' }[r.code] || ('Erreur DeepL (' + (r.status || r.code) + ').');
    $('#dlState').textContent = m;
    if (r.code === 'quota') { const i = await api.info(); setDlKeyInfo(i); DL.exhausted = true; renderDl(); $('#dlState').prepend(m + ' '); }
  }
};
$('#dlKey').onkeydown = (e) => { if (e.key === 'Enter') $('#dlSave').click(); };
$('#dlChange').onclick = () => { DL.editing = true; renderDl(); $('#dlKey').focus(); };
$('#dlDel').onclick = async () => { const r = await api.deeplSetKey(''); Object.assign(DL, { count: 0, limit: 0, exhausted: false, keyBad: false, lastErr: null, editing: false }); setDlKeyInfo(r); renderDl(); refreshUsage(); };

async function translateFinal(text, src, ctx) {
  if (!text || src === S.tgt) return { text, engine: null, ms: 0 };
  if (S.deepl && DL.tail && !DL.exhausted && !DL.keyBad) {
    const r = await api.deeplTranslate({ text, src, tgt: S.tgt, context: ctx });
    if (r.ok && r.text) {
      DL.count += text.length; DL.lastErr = null;
      if (DL.limit && DL.count >= DL.limit) DL.exhausted = true;
      renderDl();
      return { text: r.text, engine: 'DeepL', ms: r.ms };
    }
    if (r.code === 'quota') { DL.exhausted = true; livest('Quota DeepL épuisé : bascule sur le traducteur local.'); }
    else if (r.code === 'key') { DL.keyBad = true; livest('Clé DeepL refusée : bascule sur le traducteur local.'); }
    else DL.lastErr = r.code;
    renderDl();
  }
  const t0 = performance.now();
  const t = await translate(text, src);
  return { text: t, engine: 'local', ms: performance.now() - t0 };
}
function showTrInfo(engine, ms) {
  if (!engine) return;
  $('#trinfo').textContent = `Traduction : ${engine === 'DeepL' ? 'DeepL' : 'locale'} · ${(ms / 1000).toFixed(1).replace('.', ',')} s`;
}

/* =================== Historique et fichiers de transcription =================== */
let segs = [];
let meta = null;
function addFinal(s) {
  segs.push(s);
  addSegEl(s);
  $('#liveor').textContent = s.lang === S.tgt ? '' : s.orig;
  $('#liveor').classList.remove('prov');
  if (s.lang === S.tgt) { s.tr = s.orig; updSeg(s); }
  else {
    s.tr = undefined;
    const ctx = segs.slice(-4, -1).map((x) => x.orig).join(' ');
    mtChain = mtChain.then(async () => {
      try {
        const r = await translateFinal(s.orig, s.lang, ctx);
        s.tr = r.text ?? null; s.eng = r.engine;
        showTrInfo(r.engine, r.ms);
      } catch { s.tr = null; }
      updSeg(s); scheduleSave();
    });
  }
  scheduleSave();
}
function addSegEl(s) {
  const h = $('#hist');
  const stick = h.scrollHeight - h.scrollTop - h.clientHeight < 60;
  if (h.querySelector('.empty')) h.textContent = '';
  const d = document.createElement('div'); d.className = 'seg';
  d.innerHTML = '<time></time><div><div class="tr"></div><div class="or"><span class="lg"></span><span class="o"></span></div></div>';
  d.querySelector('time').textContent = fmt(s.t);
  s.lgEl = d.querySelector('.lg');
  d.querySelector('.o').textContent = s.orig;
  Object.defineProperty(s, 'el', { value: d, enumerable: false, writable: true });
  h.append(d); updSeg(s);
  if (stick) h.scrollTop = h.scrollHeight;
}
function updSeg(s) {
  const tr = s.tr === undefined ? '…' : s.tr === null ? '(traduction indisponible pour cette langue)' : s.tr;
  if (s.el) s.el.querySelector('.tr').textContent = tr;
  if (s.lgEl) s.lgEl.textContent = (s.lang || '?').toUpperCase() + (s.lang !== (meta?.tgt || S.tgt) ? ' → ' + (meta?.tgt || S.tgt).toUpperCase() + (s.eng === 'DeepL' ? ' · DeepL' : '') : '');
  if (recording && !inSeg && s === segs[segs.length - 1]) setLiveTr(tr, s.tr === undefined);
}
const plain = () => segs.map(({ t, e, lang, orig, tr, eng }) => ({ t, e, lang, orig, tr: tr ?? null, eng: eng || null }));
function headerTxt(m) {
  const d = new Date(m.at);
  return `Cours du ${d.toLocaleDateString('fr-FR')} à ${d.toLocaleTimeString('fr-FR', { hour: '2-digit', minute: '2-digit' })}` + (m.dur ? ` — durée ${fmt(m.dur)}` : '');
}
function langLine(m) { return `Langue de la personne qui parle : ${m.src === 'auto' ? 'détection automatique' : LANGS[m.src]} · Traduction : ${LANGS[m.tgt]}`; }
function txtOriginal(m, list) {
  return `${headerTxt(m)}\nTranscription d'origine (ce qui a été dit, dans la langue parlée)\n\n` + list.map((s) => `[${fmtH(s.t)}] ${s.orig}`).join('\n') + '\n';
}
function txtBilingual(m, list) {
  return `${headerTxt(m)}\n${langLine(m)}\n\n` + list.map((s) => `[${fmtH(s.t)}] (${(s.lang || '?').toUpperCase()}) ${s.orig}` + (s.lang !== m.tgt ? `\n            → ${s.tr ?? '(traduction indisponible)'}` : '')).join('\n\n') + '\n';
}
function srt(list, key) {
  const ts = (x) => { const ms = Math.round(x * 1000); const h = Math.floor(ms / 3.6e6), m = Math.floor(ms % 3.6e6 / 6e4), s = Math.floor(ms % 6e4 / 1000), r = ms % 1000; return `${String(h).padStart(2, '0')}:${String(m).padStart(2, '0')}:${String(s).padStart(2, '0')},${String(r).padStart(3, '0')}`; };
  return list.map((s, i) => `${i + 1}\n${ts(s.t)} --> ${ts(Math.max(s.e, s.t + 1.5))}\n${(key === 'tr' ? s.tr : null) ?? s.orig}\n`).join('\n');
}
function mdBilingual(m, list) {
  return list.map((s) => `**[${fmtH(s.t)}]** ${s.orig}` + (s.lang !== m.tgt ? `\n- ${s.tr ?? '(traduction indisponible)'}` : '')).join('\n\n');
}
let saveT = null;
function scheduleSave() { clearTimeout(saveT); saveT = setTimeout(saveTranscripts, 1200); }
async function saveTranscripts() {
  if (!meta) return;
  const list = plain();
  try {
    await api.writeFile('session.json', JSON.stringify({ meta, segs: list, summary: meta.summary || null }, null, 1));
    await api.writeFile('Transcription originale.txt', txtOriginal(meta, list));
    await api.writeFile('Transcription bilingue.txt', txtBilingual(meta, list));
    await api.writeFile('Sous-titres originaux.srt', srt(list, 'orig'));
    await api.writeFile(`Sous-titres traduits (${meta.tgt}).srt`, srt(list, 'tr'));
  } catch (e) { console.warn(e); }
}

/* =================== Enregistrement =================== */
let usageT = null;
let paused = false, pauseAt = 0;
let recording = false, disp = null, mic = null, recs = [], timer = null, meterT = null, t0 = 0, helperOff = null, courseDir = null;
const pick = (l) => l.find((m) => MediaRecorder.isTypeSupported(m));
const VM = ['video/mp4;codecs=avc1,opus', 'video/mp4;codecs=avc1.42E01E,mp4a.40.2', 'video/mp4', 'video/webm;codecs=vp9,opus', 'video/webm;codecs=vp8,opus', 'video/webm'];
const AM = ['audio/mp4;codecs=mp4a.40.2', 'audio/mp4', 'audio/webm;codecs=opus', 'audio/webm'];
const ext = (m) => m.startsWith('video/mp4') ? 'mp4' : m.startsWith('audio/mp4') ? 'm4a' : 'webm';

async function mkRec(stream, list, opts, label) {
  const mime = pick(list); if (!mime) return null;
  const name = `${label}.${ext(mime)}`;
  await api.recOpen(name);
  const r = new MediaRecorder(stream, { mimeType: mime, ...opts });
  let chain = Promise.resolve();
  r.ondataavailable = (e) => { if (e.data && e.data.size) { const d = e.data; chain = chain.then(async () => api.recChunk(name, await d.arrayBuffer())); } };
  r.finished = new Promise((res) => { r.onstop = () => chain.then(() => api.recClose(name)).then(res); });
  r.fileName = name;
  r.start(1000);
  return r;
}
const WORKLET = `
class Cap extends AudioWorkletProcessor{process(i){const c=i[0];if(c&&c[0]){const n=c[0].length,m=new Float32Array(n);for(const d of c)for(let j=0;j<n;j++)m[j]+=d[j]/c.length;this.port.postMessage(m,[m.buffer])}return true}}
class Player extends AudioWorkletProcessor{constructor(){super();this.q=[];this.off=0;this.len=0;this.port.onmessage=e=>{const d=e.data;this.q.push(d);this.len+=d.length;while(this.len>sampleRate*1.5&&this.q.length>1){const x=this.q.shift();this.len-=x.length-this.off;this.off=0}}}
process(i,o){const ch=o[0];const out=ch[0];let k=0;while(k<out.length&&this.q.length){const d=this.q[0];const n=Math.min(out.length-k,d.length-this.off);out.set(d.subarray(this.off,this.off+n),k);k+=n;this.off+=n;this.len-=n;if(this.off>=d.length){this.q.shift();this.off=0}}for(let c=1;c<ch.length;c++)ch[c].set(out);return true}}
registerProcessor('cap',Cap);registerProcessor('player',Player);`;

async function start() {
  if (!asrReady || recording) return;
  livest('');
  const isMac = INFO.platform === 'darwin';
  let useHelper = false;
  if (S.mode === 'visio') {
    if (!(await api.visioState())) { livest('Ouvre d\'abord la visio avec son lien (étape 1).'); return; }
    await api.capturePrepare({ mode: 'visio' });
  } else {
    await api.capturePrepare({ mode: 'screen', sourceId: S.sourceId });
    if (isMac) {
      if (!(await api.macAudioAvailable())) { livest('Le son du Mac n\'est pas disponible : utilise « Visio dans le logiciel ».'); return; }
      useHelper = true;
    }
  }
  try {
    disp = await navigator.mediaDevices.getDisplayMedia({ video: true, audio: true });
  } catch (e) {
    livest('Capture refusée ou impossible : ' + (e?.message || e));
    return;
  }
  const at = disp.getAudioTracks()[0];
  if (!at && !useHelper) {
    disp.getTracks().forEach((t) => t.stop()); disp = null;
    livest('Aucun son capté. Vérifie que la visio est bien ouverte et qu\'elle produit du son.');
    return;
  }
  mic = null;
  if (S.mic) {
    try { await api.micAccess(); mic = await navigator.mediaDevices.getUserMedia({ audio: { echoCancellation: true, noiseSuppression: true } }); }
    catch { livest('Micro refusé : seul le son de la visio sera enregistré.'); }
  }
  ac = new AudioContext({ sampleRate: 48000 });
  await ac.resume();
  inRate = ac.sampleRate;
  await ac.audioWorklet.addModule(URL.createObjectURL(new Blob([WORKLET], { type: 'text/javascript' })));
  let src;
  if (useHelper) {
    src = new AudioWorkletNode(ac, 'player', { outputChannelCount: [1] });
    helperOff = api.onMacAudio((u8) => { const f = new Float32Array(u8.buffer, u8.byteOffset, u8.byteLength / 4); src.port.postMessage(f.slice()); });
    const r = await api.macAudioStart(48000);
    if (!r.ok) {
      helperOff(); helperOff = null; disp.getTracks().forEach((t) => t.stop()); disp = null; await ac.close();
      livest('Son du Mac indisponible : ' + r.error + '. Autorise « Enregistrement de l\'écran et de l\'audio système » dans les Réglages, ou utilise « Visio dans le logiciel ».');
      return;
    }
  } else {
    src = ac.createMediaStreamSource(new MediaStream([at]));
  }
  const dest = ac.createMediaStreamDestination();
  src.connect(dest);
  if (mic) ac.createMediaStreamSource(mic).connect(dest);
  const cap = new AudioWorkletNode(ac, 'cap');
  cap.port.onmessage = (e) => onAudio(e.data);
  const mute = ac.createGain(); mute.gain.value = 0;
  src.connect(cap); cap.connect(mute); mute.connect(ac.destination);

  // nouveau cours
  carry = new Float32Array(0); rsPos = 0; fbLen = 0; totalFrames = 0; inSeg = false; seg = []; pre = []; noise = 0.004;
  votes = []; locked = null; lastLang = null; nFinal = 0; finals.length = 0;
  segs = [];
  courseDir = await api.courseStart();
  meta = { at: new Date().toISOString(), src: S.src, tgt: S.tgt, mode: S.mode, dur: 0, summary: null };
  $('#hist').innerHTML = '<div class="empty">En écoute… le texte apparaît pendant que la personne parle.</div>';
  $('#livetr').textContent = 'En écoute…'; $('#livetr').classList.remove('prov'); $('#liveor').textContent = '';
  const mix = dest.stream.getAudioTracks()[0];
  const vt = disp.getVideoTracks()[0];
  recs = [];
  if (vt) recs.push(await mkRec(new MediaStream([vt, mix]), VM, { videoBitsPerSecond: 2500000, audioBitsPerSecond: 128000 }, 'Vidéo du cours'));
  recs.push(await mkRec(new MediaStream([mix]), AM, { audioBitsPerSecond: 128000 }, 'Audio du cours'));
  recs = recs.filter(Boolean);
  vt?.addEventListener('ended', stop);
  at?.addEventListener('ended', stop);

  recording = true; paused = false; t0 = performance.now();
  $('#trinfo').textContent = '';
  refreshUsage();
  usageT = setInterval(refreshUsage, 180000);
  api.setRecording(true);
  $('#start').classList.add('hidden'); $('#stop').classList.remove('hidden'); $('#outbox').classList.add('hidden');
  $('#mVisio').disabled = $('#mScreen').disabled = true;
  setPill('Enregistrement en cours', 'on');
  timer = setInterval(() => { if (!paused) $('#clock').textContent = fmt((performance.now() - t0) / 1000); pushOverlay(); }, 500);
  $('#pauseb').classList.remove('hidden'); $('#pauseb').textContent = 'Pause';
  meterT = setInterval(() => { $('#meter span').style.width = Math.min(100, level * 900) + '%'; }, 100);
  saveTranscripts();
}

function pause() {
  if (!recording || paused) return;
  paused = true; pauseAt = performance.now();
  flushSeg();
  for (const r of recs) if (r.state === 'recording') r.pause();
  $('#pauseb').textContent = 'Reprendre';
  setPill('En pause', 'busy');
  livest('En pause : rien n\'est traduit ni enregistré.');
}
function resume() {
  if (!recording || !paused) return;
  t0 += performance.now() - pauseAt; paused = false;
  for (const r of recs) if (r.state === 'paused') r.resume();
  $('#pauseb').textContent = 'Pause';
  setPill('Enregistrement en cours', 'on');
  livest('');
}
$('#pauseb').onclick = () => (paused ? resume() : pause());

async function stop() {
  if (!recording) return;
  if (paused) resume();
  recording = false; stopping = true;
  $('#pauseb').classList.add('hidden');
  $('#stop').disabled = true; setPill('Finalisation…', 'busy');
  clearInterval(timer); clearInterval(meterT); clearInterval(usageT); $('#meter span').style.width = '0';
  meta.dur = (performance.now() - t0) / 1000;
  for (const r of recs) if (r.state !== 'inactive') r.stop();
  await Promise.all(recs.map((r) => r.finished));
  disp?.getTracks().forEach((t) => t.stop()); mic?.getTracks().forEach((t) => t.stop());
  if (helperOff) { helperOff(); helperOff = null; await api.macAudioStop(); }
  flushSeg();
  livest('Transcription des dernières phrases…');
  while (finals.length || asrBusy) await sleep(150);
  await mtChain;
  try { await ac.close(); } catch {}
  livest('Création des documents…');
  await saveTranscripts();
  const list = plain();
  try { await api.exportDoc({ md: mdBilingual(meta, list), title: 'Transcription du cours', sub: `${headerTxt(meta)} · ${langLine(meta)}`, base: 'Transcription bilingue', formats: ['docx', 'pdf'] }); } catch (e) { console.warn(e); }
  await api.courseEnd();
  api.setRecording(false);
  livest('');
  showOutputs();
  $('#stop').classList.add('hidden'); $('#stop').disabled = false; $('#start').classList.remove('hidden');
  $('#mVisio').disabled = $('#mScreen').disabled = false;
  setPill('Cours enregistré', 'ready');
  stopping = false;
  livest(overlayOn ? 'Cours enregistré : agrandis la fenêtre pour voir les fichiers.' : '');
}
$('#start').onclick = start;
$('#stop').onclick = stop;

/* =================== Après le cours =================== */
function fileBtn(label, file, box) {
  const b = document.createElement('button');
  b.textContent = label;
  b.onclick = () => api.openPath(file);
  box.append(b);
}
function showOutputs() {
  const box = $('#files'); box.textContent = '';
  const p = (n) => courseDir + (INFO.platform === 'win32' ? '\\' : '/') + n;
  const b = document.createElement('button'); b.textContent = 'Ouvrir le dossier du cours'; b.className = 'go'; b.onclick = () => api.openPath(courseDir); box.append(b);
  for (const r of recs) fileBtn(r.fileName.startsWith('Vidéo') ? 'Vidéo de l\'écran + son' : 'Audio du cours', p(r.fileName), box);
  fileBtn('Transcription d\'origine (texte)', p('Transcription originale.txt'), box);
  fileBtn('Transcription bilingue (Word)', p('Transcription bilingue.docx'), box);
  fileBtn('Transcription bilingue (PDF)', p('Transcription bilingue.pdf'), box);
  $('#sumfiles').textContent = '';
  $('#sumout').classList.add('hidden');
  if (meta?.summary) showSummaryFiles();
  $('#outbox').classList.remove('hidden');
  if (!segs.length) box.insertAdjacentHTML('afterbegin', '<p class="small warn">Aucune phrase n\'a été transcrite : vérifie la source du son.</p>');
}

/* =================== Résumé local (Qwen3) =================== */
async function ensureLlm() {
  if (llmW) return llmW;
  // libère la carte graphique pendant le résumé
  if (asrW && !recording) { asrW.terminate(); asrW = null; asrReady = false; $('#start').disabled = true; }
  llmW = await workerLoad('./llm-worker.js', CHOSEN.llm);
  return llmW;
}
function freeLlm() { if (llmW) { llmW.terminate(); llmW = null; } }
function chunkText(t, n) {
  const out = []; let cur = '';
  for (const s of t.split(/\n/)) { if ((cur + s).length > n && cur) { out.push(cur); cur = ''; } cur += s + '\n'; }
  if (cur.trim()) out.push(cur);
  return out;
}
async function gen(messages, max, onTok) {
  const w = llmW;
  const h = ({ data }) => { if (data.type === 'tok') onTok?.(data.text); };
  w.addEventListener('message', h);
  try {
    const r = await workerCall(w, { type: 'gen', messages, max });
    if (r.error) throw new Error(r.error);
    return r.text;
  } finally { w.removeEventListener('message', h); }
}
const SYS = 'Tu es un assistant pédagogique rigoureux. Tu travailles à partir de transcriptions automatiques de cours, qui peuvent contenir des erreurs de reconnaissance vocale. Tu restes fidèle au contenu : tu n\'inventes jamais d\'information, de chiffre, d\'exercice ni de réponse.';
const NOTE_PROMPT = (i, n, txt) => `Voici la partie ${i} sur ${n} de la transcription d'un cours.

Prends des notes détaillées et fidèles, en français, sous ces quatre rubriques :
THÈMES : les sujets abordés dans cette partie.
POINTS IMPORTANTS : définitions, règles, explications, chiffres, dates, exemples, conseils — tout ce qui sert à réviser.
LEÇON : le déroulé de ce qui est enseigné, dans l'ordre, en quelques phrases.
EXERCICES : chaque exercice, question, devoir ou consigne donné, avec l'énoncé complet, et la réponse ou la correction si elle a été donnée.
Si une rubrique est vide, écris « aucun ».

TRANSCRIPTION :
${txt}
/no_think`;
const MERGE_PROMPT = (txt) => `Voici des notes prises sur plusieurs parties d'un même cours. Fusionne-les en un seul jeu de notes en français, sous les rubriques THÈMES, POINTS IMPORTANTS, LEÇON, EXERCICES. Supprime les doublons mais garde TOUS les points importants et TOUS les exercices avec leurs énoncés et réponses.

NOTES :
${txt}
/no_think`;
const FINAL_PROMPT = (lang, src, txt, kind) => `À partir ${kind === 'notes' ? 'des notes' : 'de la transcription'} ci-dessous, rédige le compte rendu complet du cours, entièrement en ${lang} (titres compris), en Markdown, avec exactement ces sections dans cet ordre :

# Résumé du cours
## Thématiques abordées
Liste à puces des thèmes.
## Points importants
Liste à puces détaillée : définitions, règles, chiffres, exemples, conseils. N'en oublie aucun.
## La leçon résumée
Plusieurs paragraphes qui retracent la leçon dans l'ordre où elle a été donnée.
## Exercices
Pour chaque exercice, une sous-section « ### Exercice N — titre court » avec l'énoncé complet, puis la réponse ou la correction si elle a été donnée, sinon « Correction non donnée pendant le cours ». S'il n'y a eu aucun exercice, écris-le.
## À retenir et à faire
Liste à puces : l'essentiel à mémoriser et les devoirs ou prochaines étapes annoncés.

${kind === 'notes' ? 'NOTES DU COURS' : `TRANSCRIPTION DU COURS (langue parlée : ${src})`} :
${txt}
/no_think`;

$('#sumb').onclick = async () => {
  if (!segs.length) return;
  const out = $('#sumout'), bar = $('#sumbar');
  $('#sumb').disabled = true; out.classList.remove('hidden'); bar.classList.remove('hidden');
  const setBar = (p) => { bar.querySelector('span').style.width = Math.round(p * 100) + '%'; };
  try {
    out.textContent = 'Chargement du moteur de résumé…'; setBar(0.03);
    await ensureLlm();
    const lang = LANG_NATIVE[S.sum] || 'français';
    const srcName = LANG_NATIVE[meta.src] || 'langue détectée automatiquement';
    const trans = segs.map((s) => `[${fmtH(s.t)}] ${s.orig}`).join('\n');
    let md;
    if (trans.length <= 12000) {
      out.textContent = '';
      setBar(0.15);
      md = await gen([{ role: 'system', content: SYS }, { role: 'user', content: FINAL_PROMPT(lang, srcName, trans, 'transcription') }], 3000, (t) => { out.textContent += t; out.scrollTop = out.scrollHeight; });
    } else {
      const parts = chunkText(trans, 6500);
      let notes = [];
      for (let i = 0; i < parts.length; i++) {
        out.textContent = `Lecture du cours : partie ${i + 1} sur ${parts.length}…`;
        setBar(0.05 + 0.6 * (i / parts.length));
        notes.push(await gen([{ role: 'system', content: SYS }, { role: 'user', content: NOTE_PROMPT(i + 1, parts.length, parts[i]) }], 900));
      }
      let round = 0;
      while (notes.join('\n\n').length > 14000 && notes.length > 1 && round < 4) {
        round++;
        const merged = [];
        for (let i = 0; i < notes.length; i += 3) {
          out.textContent = `Regroupement des notes (${round})…`;
          merged.push(await gen([{ role: 'system', content: SYS }, { role: 'user', content: MERGE_PROMPT(notes.slice(i, i + 3).join('\n\n---\n\n')) }], 1400));
        }
        notes = merged;
      }
      setBar(0.75); out.textContent = '';
      md = await gen([{ role: 'system', content: SYS }, { role: 'user', content: FINAL_PROMPT(lang, srcName, notes.join('\n\n---\n\n'), 'notes') }], 3500, (t) => { out.textContent += t; out.scrollTop = out.scrollHeight; });
    }
    md = md.replace(/^```(?:markdown)?\s*|\s*```$/g, '').trim();
    if (!md) throw new Error('le moteur n\'a rien produit');
    out.textContent = md;
    setBar(0.95);
    meta.summary = { md, lang: S.sum, at: new Date().toISOString() };
    await saveTranscripts();
    await api.exportDoc({ md: md.replace(/^# .*\n+/, ''), title: 'Résumé du cours', sub: `${headerTxt(meta)} · ${langLine(meta)}`, base: 'Résumé du cours', formats: ['docx', 'txt', 'pdf'] });
    setBar(1);
    showSummaryFiles();
  } catch (e) {
    out.textContent = 'Le résumé n\'a pas pu être fait : ' + (e?.message || e);
  } finally {
    freeLlm();
    $('#sumb').disabled = false;
    setTimeout(() => bar.classList.add('hidden'), 1500);
    // recharge la transcription pour le prochain cours
    if (!asrReady && CHOSEN) loadAsr().then(() => { $('#start').disabled = false; }).catch(() => {});
  }
};
function showSummaryFiles() {
  const box = $('#sumfiles'); box.textContent = '';
  const p = (n) => courseDir + (INFO.platform === 'win32' ? '\\' : '/') + n;
  fileBtn('Résumé en Word (.docx)', p('Résumé du cours.docx'), box);
  fileBtn('Résumé en PDF', p('Résumé du cours.pdf'), box);
  fileBtn('Résumé en texte (.txt)', p('Résumé du cours.txt'), box);
}

/* =================== Ouvrir un cours enregistré =================== */
async function openCourse() {
  if (recording) return;
  const r = await api.courseOpen();
  if (!r) return;
  if (r.error) { livest(r.error); return; }
  courseDir = r.dir; meta = r.data.meta; segs = [];
  $('#hist').textContent = '';
  for (const s of r.data.segs || []) { segs.push(s); addSegEl(s); }
  if (r.data.summary) meta.summary = r.data.summary;
  recs = [];
  $('#livetr').textContent = 'Cours du ' + new Date(meta.at).toLocaleString('fr-FR', { dateStyle: 'long', timeStyle: 'short' });
  $('#liveor').textContent = `${segs.length} phrases · ${fmt(meta.dur || 0)}`;
  showOutputs();
  if (meta.summary) { $('#sumout').textContent = meta.summary.md; $('#sumout').classList.remove('hidden'); }
}
$('#openCourse').onclick = openCourse;
api.onMenu(async (what) => {
  if (what === 'course-open') openCourse();
  if (what === 'models-reset' && !recording) {
    asrW?.terminate(); mtW?.terminate(); freeLlm(); asrReady = mtReady = false; asrW = mtW = null;
    await api.modelsReset();
    $('#start').disabled = true;
    initEngines();
  }
});

/* =================== Démarrage =================== */
if (location.hash === '#test') window.__iv = { translateFinal, DL, renderDl };
(async () => {
  INFO = await api.info();
  S = { ...DEF, ...(INFO.settings.ui || {}) };
  // 1.3.1 : traduction en russe et thème blanc par défaut (une seule fois)
  if (!S.v131) { if (S.tgt === 'uk') S.tgt = 'ru'; if (!S.theme || S.theme === 'auto') S.theme = 'blanc'; S.v131 = true; saveS(); }
  $('#ver').textContent = `version ${INFO.version} · Fabrice M.`;
  $('#savedir').textContent = 'Cours enregistrés dans : ' + INFO.settings.saveDir;
  $('#screenNote').textContent = INFO.platform === 'darwin'
    ? 'Sur Mac, le son de tout l\'ordinateur est capté (macOS 13 ou plus récent, autorisation « Enregistrement de l\'écran et de l\'audio système »).'
    : 'Sur PC, le son de tout l\'ordinateur est capté : idéal avec les applications Teams ou Zoom.';
  fillUi();
  setDlKeyInfo(INFO); renderDl(); refreshUsage();
  if (await api.visioState()) $('#focusVisio').classList.remove('hidden');
  startPump();
  try { await initEngines(); } catch (e) { $('#engtxt').textContent = 'Erreur : ' + (e?.message || e); setPill('Erreur', ''); }
})();
