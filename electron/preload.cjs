// Minimal, secure preload. The UI talks to the server over HTTP/SSE (same
// origin), so no Node APIs are exposed — except the two things a web page
// genuinely cannot do for itself: ask the main process to run the update check
// (native dialogs) and tell it which theme the native window chrome should
// follow.
const { contextBridge, ipcRenderer } = require('electron');
contextBridge.exposeInMainWorld('mdPublisher', {
  isElectron: true,
  // Runs the check in the main process and resolves with the outcome
  // ('upToDate' | 'available' | 'downloaded' | 'failed' | 'skipped' | 'manual'). The
  // dialogs themselves are shown by the main process, not here.
  checkForUpdates: () => ipcRenderer.invoke('update:check'),
  // 'system' | 'light' | 'dark' — mirrors the page's chosen theme onto the
  // native title bar. Main validates the value; plain-browser runs (npm run gui)
  // have no bridge and simply skip this.
  setThemeSource: (source) => ipcRenderer.send('theme:set', source),
});
