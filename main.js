// Mostik (ex-Interprète visio) — processus principal (Electron)
// Éditeur : Fabrice M.
const {
  app, BrowserWindow, protocol, net, ipcMain, session, desktopCapturer,
  dialog, shell, systemPreferences, Menu, screen, safeStorage
} = require('electron');
const path = require('path');
const fs = require('fs');
const fsp = require('fs/promises');
const { pathToFileURL } = require('url');
const { spawn } = require('child_process');
const { Document, Packer, Paragraph, TextRun, HeadingLevel, AlignmentType } = require('docx');

const IS_MAC = process.platform === 'darwin';
const IS_WIN = process.platform === 'win32';

app.setName('Mostik');
// Garde les moteurs déjà téléchargés et les réglages de l'ancienne version « Interprète visio »
{
  const old = path.join(app.getPath('appData'), 'Interprète visio');
  if (fs.existsSync(old)) app.setPath('userData', old);
}
if (!app.requestSingleInstanceLock()) app.quit();

// Accélération graphique pour les moteurs (WebGPU)
app.commandLine.appendSwitch('enable-unsafe-webgpu');

protocol.registerSchemesAsPrivileged([{
  scheme: 'app',
  privileges: { standard: true, secure: true, supportFetchAPI: true, corsEnabled: true, stream: true, codeCache: true }
}]);

const APP_DIR = path.join(__dirname, 'app');
const DATA = () => app.getPath('userData');
const MODELS_DIR = () => path.join(DATA(), 'models');
const SETTINGS_FILE = () => path.join(DATA(), 'reglages.json');

/* ---------------- Réglages ---------------- */
let settings = {};
function loadSettings() {
  try { settings = JSON.parse(fs.readFileSync(SETTINGS_FILE(), 'utf8')); } catch { settings = {}; }
  if (!settings.saveDir) {
    const old = path.join(app.getPath('documents'), 'Interprète visio');
    settings.saveDir = fs.existsSync(old) ? old : path.join(app.getPath('documents'), 'Mostik');
  }
  return settings;
}
function saveSettings() {
  try { fs.mkdirSync(DATA(), { recursive: true }); fs.writeFileSync(SETTINGS_FILE(), JSON.stringify(settings, null, 2)); } catch {}
}

/* ---------------- Fichiers servis à l'interface ---------------- */
const TYPES = {
  '.html': 'text/html; charset=utf-8', '.js': 'text/javascript', '.mjs': 'text/javascript',
  '.css': 'text/css', '.json': 'application/json', '.wasm': 'application/wasm',
  '.png': 'image/png', '.svg': 'image/svg+xml', '.txt': 'text/plain; charset=utf-8',
  '.jinja': 'text/plain; charset=utf-8'
};
function registerProtocol() {
  protocol.handle('app', async (req) => {
    const u = new URL(req.url);
    let rel = decodeURIComponent(u.pathname);
    let base = APP_DIR;
    if (rel.startsWith('/models/')) { base = MODELS_DIR(); rel = rel.slice('/models'.length); }
    const file = path.normalize(path.join(base, rel));
    if (!file.startsWith(path.normalize(base))) return new Response('Interdit', { status: 403 });
    let st;
    try { st = await fsp.stat(file); } catch { return new Response('Introuvable', { status: 404 }); }
    if (!st.isFile()) return new Response('Introuvable', { status: 404 });
    const r = await net.fetch(pathToFileURL(file).toString());
    return new Response(r.body, {
      status: 200,
      headers: {
        'Content-Type': TYPES[path.extname(file).toLowerCase()] || 'application/octet-stream',
        'Content-Length': String(st.size),
        'Cross-Origin-Opener-Policy': 'same-origin',
        'Cross-Origin-Embedder-Policy': 'require-corp',
        'Cross-Origin-Resource-Policy': 'same-origin',
        'Cache-Control': 'no-cache'
      }
    });
  });
}

/* ---------------- Fenêtres ---------------- */
let win = null, overlay = null, visio = null;

function chromeUA() {
  const v = (process.versions.chrome || '140.0.0.0').split('.')[0];
  const os = IS_MAC ? 'Macintosh; Intel Mac OS X 10_15_7' : IS_WIN ? 'Windows NT 10.0; Win64; x64' : 'X11; Linux x86_64';
  return `Mozilla/5.0 (${os}) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/${v}.0.0.0 Safari/537.36`;
}

function createMain() {
  win = new BrowserWindow({
    width: 1320, height: 880, minWidth: 980, minHeight: 640,
    title: 'Mostik',
    backgroundColor: '#0b0e12',
    autoHideMenuBar: true,
    icon: path.join(__dirname, 'build', 'icon.png'),
    // pas de ralentissement quand la fenêtre est réduite (mini interface)
    webPreferences: { preload: path.join(__dirname, 'preload.js'), contextIsolation: true, sandbox: true, backgroundThrottling: false }
  });
  win.loadURL('app://local/index.html' + (process.env.IV_TEST ? '#test' : ''));
  win.on('close', (e) => {
    if (win.__recording) {
      const r = dialog.showMessageBoxSync(win, {
        type: 'warning', buttons: ['Continuer le cours', 'Quitter quand même'], defaultId: 0, cancelId: 0,
        message: 'Un cours est en cours d\'enregistrement.',
        detail: 'Arrête l\'enregistrement avant de quitter pour que les fichiers soient complets.'
      });
      if (r === 0) e.preventDefault();
    }
  });
  win.on('closed', () => { win = null; overlay?.destroy(); visio?.destroy(); stopMacAudio(); });
}

function send(ch, data) { if (win && !win.isDestroyed()) win.webContents.send(ch, data); }

/* Mini interface : bandeau toute largeur en bas de l'écran, toujours au-dessus, invisible dans les captures */
let lastTheme = null;
function openOverlay() {
  if (overlay && !overlay.isDestroyed()) { overlay.show(); return; }
  const d = win && !win.isDestroyed() ? screen.getDisplayMatching(win.getBounds()) : screen.getPrimaryDisplay();
  const wa = d.workArea;
  const h = Math.min(270, Math.round(wa.height * 0.3));
  overlay = new BrowserWindow({
    width: wa.width, height: h, x: wa.x, y: wa.y + wa.height - h,
    frame: false, transparent: false, alwaysOnTop: true, skipTaskbar: false, resizable: true,
    minWidth: 420, minHeight: 130, backgroundColor: '#101418', hasShadow: true,
    title: 'Mostik — mini', fullscreenable: false, maximizable: false,
    icon: path.join(__dirname, 'build', 'icon.png'),
    webPreferences: { preload: path.join(__dirname, 'preload.js'), contextIsolation: true, sandbox: true, backgroundThrottling: false }
  });
  overlay.webContents.on('did-finish-load', () => { if (lastTheme) overlay?.webContents.send('theme', lastTheme); send('overlay-ready'); });
  overlay.setAlwaysOnTop(true, 'screen-saver');
  if (IS_MAC) overlay.setVisibleOnAllWorkspaces(true, { visibleOnFullScreen: true });
  overlay.setContentProtection(true);
  overlay.loadURL('app://local/overlay.html');
  overlay.on('closed', () => { overlay = null; send('overlay-closed'); showMain(); });
}
function showMain() {
  if (!win || win.isDestroyed()) return;
  if (win.isMinimized()) win.restore();
  win.show(); win.focus();
}

/* Visio ouverte dans le logiciel (Teams, Zoom, Meet dans leur version web) */
function normalizeMeetingUrl(raw) {
  let s = String(raw || '').trim();
  if (!/^https?:\/\//i.test(s)) s = 'https://' + s;
  const u = new URL(s);
  if (u.protocol !== 'https:') throw new Error('Lien non sécurisé');
  // Zoom : ouvrir directement le client web
  const z = u.hostname.endsWith('zoom.us') && u.pathname.match(/^\/j\/(\d+)/);
  if (z) {
    const pwd = u.searchParams.get('pwd');
    return `https://app.zoom.us/wc/${z[1]}/join${pwd ? '?pwd=' + encodeURIComponent(pwd) : ''}`;
  }
  return u.toString();
}
function openVisio(url) {
  const target = normalizeMeetingUrl(url);
  const ses = session.fromPartition('persist:visio');
  ses.setUserAgent(chromeUA());
  ses.setPermissionRequestHandler((wc, perm, cb) => cb(['media', 'notifications', 'fullscreen', 'clipboard-sanitized-write', 'display-capture', 'speaker-selection'].includes(perm)));
  ses.setPermissionCheckHandler((wc, perm) => ['media', 'notifications', 'fullscreen', 'clipboard-sanitized-write', 'speaker-selection'].includes(perm));
  if (visio && !visio.isDestroyed()) { visio.loadURL(target); visio.show(); return; }
  visio = new BrowserWindow({
    width: 1280, height: 800, title: 'Visio — Mostik', backgroundColor: '#1b1b1b',
    autoHideMenuBar: true,
    webPreferences: { partition: 'persist:visio', contextIsolation: true, sandbox: true, backgroundThrottling: false }
  });
  visio.webContents.setUserAgent(chromeUA());
  visio.webContents.setWindowOpenHandler(({ url: u }) => {
    if (/^https:\/\//i.test(u)) return { action: 'allow', overrideBrowserWindowOptions: { autoHideMenuBar: true, webPreferences: { partition: 'persist:visio', sandbox: true } } };
    return { action: 'deny' };
  });
  visio.loadURL(target);
  visio.on('closed', () => { visio = null; send('visio-closed'); });
  send('visio-open');
}

/* ---------------- Capture : écran, fenêtre, son ---------------- */
let pendingCapture = null;
function setupCapture() {
  const ses = session.defaultSession;
  ses.setPermissionRequestHandler((wc, perm, cb) => cb(['media', 'display-capture', 'clipboard-sanitized-write', 'fullscreen'].includes(perm)));
  ses.setPermissionCheckHandler((wc, perm) => ['media', 'display-capture', 'clipboard-sanitized-write', 'fullscreen'].includes(perm));
  ses.setDisplayMediaRequestHandler(async (request, callback) => {
    const p = pendingCapture; pendingCapture = null;
    try {
      if (p?.mode === 'visio') {
        if (!visio || visio.isDestroyed()) return callback(null);
        const f = visio.webContents.mainFrame;
        return callback({ video: f, audio: f, enableLocalEcho: true });
      }
      const sources = await desktopCapturer.getSources({ types: ['screen', 'window'] });
      const s = sources.find((x) => x.id === p?.sourceId) || sources.find((x) => x.id.startsWith('screen:'));
      if (!s) return callback(null);
      const streams = { video: s };
      if (IS_WIN) streams.audio = 'loopback';
      callback(streams);
    } catch (e) {
      callback(null);
    }
  });
}

/* Son de tout le Mac : petit assistant ScreenCaptureKit (macOS 13 et plus) */
let macProc = null;
function macHelperPath() {
  return app.isPackaged
    ? path.join(process.resourcesPath, 'bin', 'sysaudio')
    : path.join(__dirname, 'native', 'mac', 'build', 'sysaudio');
}
function stopMacAudio() { if (macProc) { try { macProc.kill('SIGTERM'); } catch {} macProc = null; } }
function startMacAudio(rate) {
  stopMacAudio();
  return new Promise((resolve) => {
    const exe = macHelperPath();
    if (!fs.existsSync(exe)) return resolve({ ok: false, error: 'Assistant son introuvable' });
    const p = spawn(exe, [String(rate || 48000)], { stdio: ['ignore', 'pipe', 'pipe'] });
    macProc = p;
    let rest = Buffer.alloc(0), done = false;
    const finish = (r) => { if (!done) { done = true; resolve(r); } };
    p.stdout.on('data', (b) => {
      const all = rest.length ? Buffer.concat([rest, b]) : b;
      const n = all.length - (all.length % 4);
      rest = all.subarray(n);
      if (n) send('mac-audio', new Uint8Array(all.buffer.slice(all.byteOffset, all.byteOffset + n)));
    });
    p.stderr.on('data', (b) => {
      const t = b.toString();
      if (t.includes('READY')) finish({ ok: true });
      const m = t.match(/ERR (.*)/);
      if (m) { finish({ ok: false, error: m[1] }); send('mac-audio-error', m[1]); }
    });
    p.on('exit', (code) => { if (macProc === p) macProc = null; finish({ ok: false, error: 'Arrêt de l\'assistant son (' + code + ')' }); });
    setTimeout(() => finish({ ok: false, error: 'Pas de réponse de l\'assistant son' }), 15000);
  });
}

/* ---------------- Téléchargement des modèles (une seule fois) ---------------- */
const SUFFIX = { fp32: '', fp16: '_fp16', q8: '_quantized', int8: '_int8', uint8: '_uint8', q4: '_q4', q4f16: '_q4f16', bnb4: '_bnb4' };
const esc = (s) => s.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');

async function hfTree(id) {
  const r = await net.fetch(`https://huggingface.co/api/models/${id}/tree/main?recursive=true`);
  if (!r.ok) throw new Error(`Modèle ${id} introuvable (${r.status})`);
  return (await r.json()).filter((x) => x.type === 'file');
}
function wanted(tree, files) {
  const pats = files.map(([base, dtype]) => new RegExp(`^onnx/${esc(base)}${esc(SUFFIX[dtype] ?? '')}\\.onnx(_data(_\\d+)?)?$`));
  const root = tree.filter((f) => !f.path.includes('/') && /\.(json|txt|jinja|model)$/i.test(f.path));
  const onnx = tree.filter((f) => pats.some((p) => p.test(f.path)));
  const ok = files.every(([base, dtype]) => onnx.some((f) => f.path === `onnx/${base}${SUFFIX[dtype] ?? ''}.onnx`));
  return ok ? [...root, ...onnx].map((f) => ({ path: f.path, size: f.lfs?.size ?? f.size ?? 0 })) : null;
}
async function localSize(p) { try { return (await fsp.stat(p)).size; } catch { return -1; } }

async function downloadFile(id, f, onBytes) {
  const dest = path.join(MODELS_DIR(), id, f.path);
  if (f.size && (await localSize(dest)) === f.size) { onBytes(f.size, true); return; }
  await fsp.mkdir(path.dirname(dest), { recursive: true });
  const part = dest + '.part';
  for (let attempt = 1; attempt <= 4; attempt++) {
    try {
      const r = await net.fetch(`https://huggingface.co/${id}/resolve/main/${f.path}`);
      if (!r.ok) throw new Error('HTTP ' + r.status);
      const ws = fs.createWriteStream(part);
      const reader = r.body.getReader();
      let got = 0;
      for (;;) {
        const { done, value } = await reader.read();
        if (done) break;
        got += value.length;
        if (!ws.write(Buffer.from(value))) await new Promise((res) => ws.once('drain', res));
        onBytes(value.length, false);
      }
      await new Promise((res, rej) => ws.end((e) => (e ? rej(e) : res())));
      if (f.size && got !== f.size) throw new Error('Fichier incomplet');
      await fsp.rename(part, dest);
      return;
    } catch (e) {
      onBytes(0, false, true);
      if (attempt === 4) throw new Error(`Téléchargement impossible (${f.path}) : ${e.message}`);
      await new Promise((res) => setTimeout(res, 2000 * attempt));
    }
  }
}

// Pour chaque moteur : liste de candidats essayés dans l'ordre.
// Renvoie, pour chaque clé, le modèle retenu.
async function ensureModels(plan, { dryRun = false } = {}) {
  const chosen = {}, jobs = [];
  for (const [key, candidates] of Object.entries(plan)) {
    let found = null;
    // 1) un candidat déjà complet sur le disque
    for (const c of candidates) {
      const mf = path.join(MODELS_DIR(), c.id, '.complet.json');
      try {
        const m = JSON.parse(await fsp.readFile(mf, 'utf8'));
        if (JSON.stringify(m.files) === JSON.stringify(c.files)) { found = { ...c, list: [], local: true }; break; }
      } catch {}
    }
    // 2) sinon, le premier disponible en ligne
    if (!found) {
      if (dryRun) { chosen[key] = null; continue; }
      let lastErr = null;
      for (const c of candidates) {
        try {
          const list = wanted(await hfTree(c.id), c.files);
          if (list) { found = { ...c, list }; break; }
        } catch (e) { lastErr = e; }
      }
      if (!found) throw lastErr || new Error('Aucun modèle disponible pour ' + key);
    }
    chosen[key] = { id: found.id, files: found.files, dtype: found.dtype, device: found.device };
    if (found.list.length) jobs.push(found);
  }
  if (dryRun) return chosen;
  const total = jobs.reduce((a, j) => a + j.list.reduce((b, f) => b + f.size, 0), 0);
  let done = 0, last = 0;
  const tick = (n) => {
    done += n;
    const now = Date.now();
    if (now - last > 300) { last = now; send('models-progress', { done, total }); }
  };
  for (const j of jobs) {
    for (const f of j.list) await downloadFile(j.id, f, (n) => tick(n));
    await fsp.writeFile(path.join(MODELS_DIR(), j.id, '.complet.json'), JSON.stringify({ files: j.files, at: new Date().toISOString() }));
  }
  send('models-progress', { done: total, total });
  return chosen;
}

/* ---------------- Enregistrement du cours sur le disque ---------------- */
const streams = new Map();
let courseDir = null;
function stamp(d = new Date()) {
  const p = (n) => String(n).padStart(2, '0');
  return `${d.getFullYear()}-${p(d.getMonth() + 1)}-${p(d.getDate())} ${p(d.getHours())}h${p(d.getMinutes())}`;
}
function inCourse(name) {
  const f = path.normalize(path.join(courseDir, name));
  if (!courseDir || !f.startsWith(path.normalize(courseDir))) throw new Error('Chemin refusé');
  return f;
}

/* ---------------- Export Word et PDF ---------------- */
function mdBlocks(md) {
  const out = [];
  for (const raw of String(md).split(/\r?\n/)) {
    const l = raw.replace(/\s+$/, '');
    if (!l.trim()) { out.push({ t: 'blank' }); continue; }
    let m;
    if ((m = l.match(/^(#{1,4})\s+(.*)$/))) out.push({ t: 'h', lvl: m[1].length, text: m[2] });
    else if ((m = l.match(/^\s*[-*•]\s+(.*)$/))) out.push({ t: 'li', lvl: l.match(/^\s*/)[0].length >= 2 ? 1 : 0, text: m[1] });
    else if ((m = l.match(/^\s*(\d+)[.)]\s+(.*)$/))) out.push({ t: 'ol', n: m[1], lvl: l.match(/^\s*/)[0].length >= 2 ? 1 : 0, text: m[2] });
    else out.push({ t: 'p', text: l.trim() });
  }
  return out;
}
function runs(text) {
  return String(text).split(/(\*\*[^*]+\*\*)/).filter(Boolean).map((s) =>
    s.startsWith('**') && s.endsWith('**') ? new TextRun({ text: s.slice(2, -2), bold: true }) : new TextRun({ text: s.replace(/\*([^*]+)\*/g, '$1') }));
}
async function toDocx(md, title, sub) {
  const H = [HeadingLevel.HEADING_1, HeadingLevel.HEADING_1, HeadingLevel.HEADING_2, HeadingLevel.HEADING_3, HeadingLevel.HEADING_4];
  const children = [
    new Paragraph({ heading: HeadingLevel.TITLE, children: [new TextRun({ text: title })] }),
    new Paragraph({ children: [new TextRun({ text: sub, color: '5B6673' })], spacing: { after: 240 } })
  ];
  for (const b of mdBlocks(md)) {
    if (b.t === 'blank') continue;
    if (b.t === 'h') children.push(new Paragraph({ heading: H[b.lvl], children: runs(b.text), spacing: { before: 240, after: 120 } }));
    else if (b.t === 'li') children.push(new Paragraph({ bullet: { level: b.lvl }, children: runs(b.text) }));
    else if (b.t === 'ol') children.push(new Paragraph({ indent: { left: 360 + b.lvl * 360, hanging: 360 }, children: [new TextRun({ text: b.n + '. ' }), ...runs(b.text)] }));
    else children.push(new Paragraph({ children: runs(b.text), spacing: { after: 120 } }));
  }
  const doc = new Document({
    creator: 'Mostik — Fabrice M.', title,
    styles: { default: { document: { run: { font: 'Calibri', size: 23 } } } },
    sections: [{ properties: { page: { margin: { top: 1134, bottom: 1134, left: 1134, right: 1134 } } }, children }]
  });
  return Packer.toBuffer(doc);
}
const escH = (s) => String(s).replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
function inline(s) { return escH(s).replace(/\*\*([^*]+)\*\*/g, '<b>$1</b>').replace(/\*([^*]+)\*/g, '<i>$1</i>'); }
function mdHtml(md) {
  let h = '', list = null;
  const close = () => { if (list) { h += `</${list}>`; list = null; } };
  for (const b of mdBlocks(md)) {
    if (b.t === 'li' || b.t === 'ol') {
      const tag = b.t === 'li' ? 'ul' : 'ol';
      if (list !== tag) { close(); h += `<${tag}>`; list = tag; }
      h += `<li${b.lvl ? ' class="sub"' : ''}>${inline(b.text)}</li>`;
      continue;
    }
    close();
    if (b.t === 'h') h += `<h${Math.min(4, b.lvl + 1)}>${inline(b.text)}</h${Math.min(4, b.lvl + 1)}>`;
    else if (b.t === 'p') h += `<p>${inline(b.text)}</p>`;
  }
  close();
  return h;
}
async function toPdf(md, title, sub) {
  const html = `<!DOCTYPE html><html lang="fr"><head><meta charset="utf-8"><title>${escH(title)}</title><style>
  @page{size:A4;margin:18mm 16mm}
  body{font:11pt/1.5 "Segoe UI",-apple-system,"Helvetica Neue",Arial,sans-serif;color:#101418}
  h1{font-size:22pt;margin:0 0 4pt}.sub{color:#5b6673;margin:0 0 14pt;font-size:10pt}
  h2{font-size:15pt;margin:16pt 0 6pt;padding-bottom:3pt;border-bottom:2px solid #ffd84a}
  h3{font-size:12.5pt;margin:12pt 0 4pt}h4{font-size:11pt;margin:10pt 0 4pt}
  p{margin:0 0 6pt}ul,ol{margin:0 0 8pt;padding-left:18pt}li{margin:2pt 0}li.sub{margin-left:14pt}
  </style></head><body><h1>${escH(title)}</h1><p class="sub">${escH(sub)}</p>${mdHtml(md)}</body></html>`;
  const w = new BrowserWindow({ show: false, webPreferences: { sandbox: true, javascript: false } });
  try {
    await w.loadURL('data:text/html;charset=utf-8,' + encodeURIComponent(html));
    return await w.webContents.printToPDF({ pageSize: 'A4', printBackground: true, margins: { marginType: 'none' } });
  } finally { w.destroy(); }
}

/* ---------------- DeepL (facultatif) ---------------- */
// Clé intégrée au logiciel : ajoutée chiffrée à la fabrication (scripts/embed-key.js),
// jamais présente dans le code du dépôt. Une clé saisie dans les réglages est prioritaire.
const PEPPER = 'IV|fr.fabricem.interpretevisio|deepl|2026'; // identique à scripts/embed-key.js
let builtin;
function builtinKey() {
  if (builtin !== undefined) return builtin;
  builtin = null;
  try {
    const f = JSON.parse(fs.readFileSync(path.join(__dirname, 'cle-integree.json'), 'utf8'));
    const k = require('crypto').createHash('sha256').update(Buffer.concat([Buffer.from(f.s, 'base64'), Buffer.from(PEPPER)])).digest();
    const d = require('crypto').createDecipheriv('aes-256-gcm', k, Buffer.from(f.iv, 'base64'));
    d.setAuthTag(Buffer.from(f.tag, 'base64'));
    const key = Buffer.concat([d.update(Buffer.from(f.d, 'base64')), d.final()]).toString('utf8');
    builtin = { key, tail: f.tail || key.slice(-6) };
  } catch { /* pas de clé intégrée */ }
  return builtin;
}
// La clé de l'utilisateur est chiffrée par le système (Trousseau sur Mac, DPAPI sur Windows).
function userKey() {
  const k = settings.deepl;
  if (!k) return null;
  try {
    if (k.enc && safeStorage.isEncryptionAvailable()) return safeStorage.decryptString(Buffer.from(k.enc, 'base64'));
    return k.plain || null;
  } catch { return null; }
}
const deeplKey = () => userKey() || builtinKey()?.key || null;
const deeplInfo = () => settings.deepl
  ? { tail: settings.deepl.tail, builtin: false, hasBuiltin: !!builtinKey() }
  : { tail: builtinKey()?.tail || null, builtin: !!builtinKey(), hasBuiltin: !!builtinKey() };
function setDeeplKey(key) {
  key = String(key || '').trim();
  if (!key) { delete settings.deepl; saveSettings(); return; }
  settings.deepl = safeStorage.isEncryptionAvailable()
    ? { enc: safeStorage.encryptString(key).toString('base64'), tail: key.slice(-6) }
    : { plain: key, tail: key.slice(-6) };
  saveSettings();
}
const deeplHost = (key) => process.env.IV_DEEPL_HOST || (key.endsWith(':fx') ? 'https://api-free.deepl.com' : 'https://api.deepl.com');
const DEEPL_TGT = { en: 'EN-GB', pt: 'PT-PT', zh: 'ZH-HANS' };
async function deeplFetch(pathname, body, timeoutMs = 6000) {
  const key = deeplKey();
  if (!key) return { ok: false, code: 'nokey' };
  const ctrl = new AbortController();
  const t = setTimeout(() => ctrl.abort(), timeoutMs);
  try {
    const r = await net.fetch(deeplHost(key) + pathname, {
      method: body ? 'POST' : 'GET',
      headers: { Authorization: `DeepL-Auth-Key ${key}`, 'Content-Type': 'application/json', 'User-Agent': `Mostik/${app.getVersion()}` },
      body: body ? JSON.stringify(body) : undefined,
      signal: ctrl.signal
    });
    if (r.status === 456) return { ok: false, code: 'quota' };
    if (r.status === 403 || r.status === 401) return { ok: false, code: 'key' };
    if (r.status === 429) return { ok: false, code: 'busy' };
    if (!r.ok) return { ok: false, code: 'http', status: r.status };
    return { ok: true, data: await r.json() };
  } catch (e) {
    return { ok: false, code: e.name === 'AbortError' ? 'timeout' : 'offline' };
  } finally { clearTimeout(t); }
}
async function deeplTranslate({ text, src, tgt, context }) {
  const t0 = Date.now();
  const body = { text: [text], target_lang: DEEPL_TGT[tgt] || tgt.toUpperCase() };
  if (src) body.source_lang = src.toUpperCase();
  if (context) body.context = String(context).slice(-1500);
  const r = await deeplFetch('/v2/translate', body, 5000);
  if (!r.ok) return { ...r, ms: Date.now() - t0 };
  return { ok: true, text: r.data?.translations?.[0]?.text ?? null, ms: Date.now() - t0 };
}

/* ---------------- Échanges avec l'interface ---------------- */
function setupIpc() {
  ipcMain.handle('app-info', () => {
    const { deepl, ...rest } = settings;
    const di = deeplInfo();
    return { version: app.getVersion(), platform: process.platform, arch: process.arch, settings: rest, deeplTail: di.tail, deeplBuiltin: di.builtin, deeplHasBuiltin: di.hasBuiltin };
  });
  ipcMain.handle('deepl-set-key', async (e, key) => {
    setDeeplKey(key);
    if (!key) return { ok: true, removed: true, ...deeplInfo() };
    const r = await deeplFetch('/v2/usage');
    if (!r.ok) { if (r.code === 'key') { delete settings.deepl; saveSettings(); } return { ...r, ...deeplInfo() }; }
    return { ok: true, ...deeplInfo(), usage: r.data };
  });
  ipcMain.handle('deepl-usage', () => deeplFetch('/v2/usage'));
  ipcMain.handle('deepl-translate', (e, o) => deeplTranslate(o));
  ipcMain.handle('settings-set', (e, patch) => { const { deepl, ...safe } = patch || {}; Object.assign(settings, safe); saveSettings(); return true; });
  ipcMain.handle('choose-dir', async () => {
    const r = await dialog.showOpenDialog(win, { properties: ['openDirectory', 'createDirectory'], defaultPath: settings.saveDir });
    if (r.canceled || !r.filePaths[0]) return null;
    settings.saveDir = r.filePaths[0]; saveSettings(); return settings.saveDir;
  });
  ipcMain.handle('open-path', (e, p) => shell.openPath(p || settings.saveDir));

  ipcMain.handle('models-check', (e, plan) => ensureModels(plan, { dryRun: true }));
  ipcMain.handle('models-ensure', (e, plan) => ensureModels(plan));
  ipcMain.handle('models-reset', async () => { await fsp.rm(MODELS_DIR(), { recursive: true, force: true }); return true; });

  ipcMain.handle('sources', async () => {
    if (IS_MAC && systemPreferences.getMediaAccessStatus('screen') !== 'granted') {
      // déclenche la demande d'autorisation macOS
      try { await desktopCapturer.getSources({ types: ['screen'], thumbnailSize: { width: 1, height: 1 } }); } catch {}
      if (systemPreferences.getMediaAccessStatus('screen') !== 'granted') return { denied: true };
    }
    const list = await desktopCapturer.getSources({ types: ['screen', 'window'], thumbnailSize: { width: 360, height: 202 } });
    const mine = new Set([win, overlay].filter((w) => w && !w.isDestroyed()).map((w) => w.getMediaSourceId()));
    return {
      list: list.filter((s) => !mine.has(s.id) && s.name && !/^(Mostik|Mostik — mini|Interprète visio|Sous-titres)$/.test(s.name))
        .map((s) => ({ id: s.id, name: s.id.startsWith('screen:') ? (s.name === 'Entire Screen' ? 'Écran entier' : s.name.replace('Screen', 'Écran')) : s.name, screen: s.id.startsWith('screen:'), thumb: s.thumbnail.toDataURL() }))
    };
  });
  ipcMain.handle('capture-prepare', (e, p) => { pendingCapture = p; return true; });
  ipcMain.handle('open-screen-settings', () => shell.openExternal('x-apple.systempreferences:com.apple.preference.security?Privacy_ScreenCapture'));
  ipcMain.handle('mic-access', async () => (IS_MAC ? systemPreferences.askForMediaAccess('microphone') : true));
  ipcMain.handle('mac-audio-available', () => IS_MAC && fs.existsSync(macHelperPath()));
  ipcMain.handle('mac-audio-start', (e, rate) => startMacAudio(rate));
  ipcMain.handle('mac-audio-stop', () => { stopMacAudio(); return true; });

  ipcMain.handle('visio-open', (e, url) => { try { openVisio(url); return { ok: true }; } catch (err) { return { ok: false, error: err.message }; } });
  ipcMain.handle('visio-state', () => !!(visio && !visio.isDestroyed()));
  ipcMain.handle('visio-focus', () => { if (visio && !visio.isDestroyed()) visio.focus(); });

  ipcMain.handle('overlay-open', () => { openOverlay(); return true; });
  ipcMain.handle('overlay-close', () => { overlay?.close(); return true; });
  ipcMain.on('overlay-text', (e, d) => { if (overlay && !overlay.isDestroyed()) overlay.webContents.send('overlay-text', d); });
  ipcMain.on('theme', (e, t) => { lastTheme = t; if (overlay && !overlay.isDestroyed()) overlay.webContents.send('theme', t); });
  ipcMain.on('mini-cmd', (e, c) => {
    if (c === 'expand') { showMain(); return; }
    if (['play', 'pause', 'stop'].includes(c)) send('mini-cmd', c);
  });
  ipcMain.handle('main-minimize', () => { win?.minimize(); return true; });

  ipcMain.handle('course-start', async () => {
    let name = `Cours ${stamp()}`, dir = path.join(settings.saveDir, name), i = 2;
    while (fs.existsSync(dir)) { dir = path.join(settings.saveDir, `${name} (${i++})`); }
    await fsp.mkdir(dir, { recursive: true });
    courseDir = dir;
    if (win) win.__recording = true;
    return dir;
  });
  ipcMain.handle('course-open', async () => {
    const r = await dialog.showOpenDialog(win, { properties: ['openDirectory'], defaultPath: settings.saveDir, title: 'Ouvrir un cours enregistré' });
    if (r.canceled || !r.filePaths[0]) return null;
    try {
      const data = JSON.parse(await fsp.readFile(path.join(r.filePaths[0], 'session.json'), 'utf8'));
      courseDir = r.filePaths[0];
      return { dir: courseDir, data };
    } catch { return { error: 'Ce dossier ne contient pas de cours enregistré par Mostik.' }; }
  });
  ipcMain.handle('rec-open', (e, name) => {
    const f = inCourse(name);
    streams.set(name, fs.createWriteStream(f));
    return true;
  });
  ipcMain.on('rec-chunk', (e, name, buf) => { const s = streams.get(name); if (s) s.write(Buffer.from(buf)); });
  ipcMain.handle('rec-close', async (e, name) => {
    const s = streams.get(name); streams.delete(name);
    if (s) await new Promise((res) => s.end(res));
    return true;
  });
  ipcMain.handle('course-end', () => { if (win) win.__recording = false; return courseDir; });
  ipcMain.handle('write-file', async (e, name, content) => {
    const f = inCourse(name);
    await fsp.writeFile(f + '.tmp', typeof content === 'string' ? '﻿' + content : Buffer.from(content));
    await fsp.rename(f + '.tmp', f);
    return f;
  });
  ipcMain.handle('export', async (e, { md, title, sub, base, formats }) => {
    const done = [];
    for (const fmt of formats) {
      const f = inCourse(`${base}.${fmt}`);
      if (fmt === 'txt') await fsp.writeFile(f, '﻿' + `${title}\n${sub}\n\n${String(md).replace(/\*\*([^*]+)\*\*/g, '$1')}\n`);
      if (fmt === 'docx') await fsp.writeFile(f, await toDocx(md, title, sub));
      if (fmt === 'pdf') await fsp.writeFile(f, await toPdf(md, title, sub));
      done.push(f);
    }
    return done;
  });
  ipcMain.handle('show-file', (e, f) => shell.showItemInFolder(f));
  ipcMain.handle('set-recording', (e, v) => { if (win) win.__recording = !!v; });
}

/* ---------------- Menu ---------------- */
function setupMenu() {
  const tpl = [
    ...(IS_MAC ? [{ role: 'appMenu' }] : []),
    { label: 'Fichier', submenu: [
      { label: 'Ouvrir le dossier des cours', click: () => shell.openPath(settings.saveDir) },
      { label: 'Ouvrir un cours enregistré…', click: () => send('menu', 'course-open') },
      { type: 'separator' },
      IS_MAC ? { role: 'close', label: 'Fermer la fenêtre' } : { role: 'quit', label: 'Quitter' }
    ] },
    { role: 'editMenu', label: 'Édition' },
    { label: 'Affichage', submenu: [{ role: 'resetZoom', label: 'Taille normale' }, { role: 'zoomIn', label: 'Agrandir' }, { role: 'zoomOut', label: 'Réduire' }, { type: 'separator' }, { role: 'togglefullscreen', label: 'Plein écran' }] },
    { label: 'Aide', submenu: [
      { label: 'Réinstaller les moteurs…', click: () => send('menu', 'models-reset') },
      { label: 'Outils de diagnostic', click: () => win?.webContents.openDevTools({ mode: 'detach' }) },
      { label: `Version ${app.getVersion()} — Fabrice M.`, enabled: false }
    ] }
  ];
  Menu.setApplicationMenu(Menu.buildFromTemplate(tpl));
}

app.on('second-instance', () => { if (win) { if (win.isMinimized()) win.restore(); win.focus(); } });
app.whenReady().then(() => {
  app.userAgentFallback = chromeUA();
  loadSettings();
  registerProtocol();
  setupCapture();
  setupIpc();
  setupMenu();
  createMain();
  app.on('activate', () => { if (!BrowserWindow.getAllWindows().length) createMain(); });
});
app.on('window-all-closed', () => { stopMacAudio(); app.quit(); });
