const { contextBridge, ipcRenderer } = require('electron');

const on = (ch) => (fn) => {
  const h = (e, ...a) => fn(...a);
  ipcRenderer.on(ch, h);
  return () => ipcRenderer.removeListener(ch, h);
};

contextBridge.exposeInMainWorld('api', {
  info: () => ipcRenderer.invoke('app-info'),
  setSettings: (p) => ipcRenderer.invoke('settings-set', p),
  chooseDir: () => ipcRenderer.invoke('choose-dir'),
  openPath: (p) => ipcRenderer.invoke('open-path', p),
  showFile: (f) => ipcRenderer.invoke('show-file', f),

  modelsCheck: (plan) => ipcRenderer.invoke('models-check', plan),
  modelsEnsure: (plan) => ipcRenderer.invoke('models-ensure', plan),
  modelsReset: () => ipcRenderer.invoke('models-reset'),
  onModelsProgress: on('models-progress'),

  sources: () => ipcRenderer.invoke('sources'),
  capturePrepare: (p) => ipcRenderer.invoke('capture-prepare', p),
  openScreenSettings: () => ipcRenderer.invoke('open-screen-settings'),
  micAccess: () => ipcRenderer.invoke('mic-access'),
  macAudioAvailable: () => ipcRenderer.invoke('mac-audio-available'),
  macAudioStart: (rate) => ipcRenderer.invoke('mac-audio-start', rate),
  macAudioStop: () => ipcRenderer.invoke('mac-audio-stop'),
  onMacAudio: on('mac-audio'),
  onMacAudioError: on('mac-audio-error'),

  visioOpen: (url) => ipcRenderer.invoke('visio-open', url),
  visioState: () => ipcRenderer.invoke('visio-state'),
  visioFocus: () => ipcRenderer.invoke('visio-focus'),
  onVisioOpen: on('visio-open'),
  onVisioClosed: on('visio-closed'),

  overlayOpen: () => ipcRenderer.invoke('overlay-open'),
  overlayClose: () => ipcRenderer.invoke('overlay-close'),
  overlayText: (d) => ipcRenderer.send('overlay-text', d),
  setTheme: (c) => ipcRenderer.send('theme', c),
  onTheme: on('theme'),
  miniCmd: (c) => ipcRenderer.send('mini-cmd', c),
  onMiniCmd: on('mini-cmd'),
  onOverlayReady: on('overlay-ready'),
  mainMinimize: () => ipcRenderer.invoke('main-minimize'),
  onOverlayText: on('overlay-text'),
  onOverlayClosed: on('overlay-closed'),

  courseStart: () => ipcRenderer.invoke('course-start'),
  courseEnd: () => ipcRenderer.invoke('course-end'),
  courseOpen: () => ipcRenderer.invoke('course-open'),
  recOpen: (name) => ipcRenderer.invoke('rec-open', name),
  recChunk: (name, buf) => ipcRenderer.send('rec-chunk', name, buf),
  recClose: (name) => ipcRenderer.invoke('rec-close', name),
  writeFile: (name, content) => ipcRenderer.invoke('write-file', name, content),
  exportDoc: (o) => ipcRenderer.invoke('export', o),
  setRecording: (v) => ipcRenderer.invoke('set-recording', v),

  deeplSetKey: (k) => ipcRenderer.invoke('deepl-set-key', k),
  deeplUsage: () => ipcRenderer.invoke('deepl-usage'),
  deeplTranslate: (o) => ipcRenderer.invoke('deepl-translate', o),

  onMenu: on('menu')
});
