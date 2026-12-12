const { contextBridge, ipcRenderer } = require('electron');

contextBridge.exposeInMainWorld('uartAPI', {
  /** Opens the port; resolves with a status message, rejects with the open error. */
  connect: (config) => ipcRenderer.invoke('connect-uart', config),
  /** Closes the port; resolves with a status message. */
  disconnect: () => ipcRenderer.invoke('disconnect-uart'),
  /** Detects serial ports; resolves with `{ ports, hidden }`. */
  listPorts: () => ipcRenderer.invoke('list-ports'),
  /** Which uart.js is loaded: `{ source: 'local' | 'npm', path, version, features }`. */
  libInfo: () => ipcRenderer.invoke('lib-info'),
  /** Runs baud rate detection; resolves with `{ best, candidates, tested }`. */
  detectBaud: (config) => ipcRenderer.invoke('detect-baud', config),
  /** Stops a baud detection that is still waiting for the device to send. */
  cancelBaudDetect: () => ipcRenderer.invoke('cancel-baud-detect'),
  onBaudProgress: (callback) => ipcRenderer.on('baud-progress', (_event, value) => callback(value)),
  /** Detects data bits and parity; resolves with the uart.js FramingResult. */
  detectFraming: (config) => ipcRenderer.invoke('detect-framing', config),
  onFramingProgress: (callback) => ipcRenderer.on('framing-progress', (_event, value) => callback(value)),
  onData: (callback) => ipcRenderer.on('uart-data', (_event, value) => callback(value)),
  onError: (callback) => ipcRenderer.on('uart-error', (_event, value) => callback(value)),
  onClosed: (callback) => ipcRenderer.on('uart-closed', (_event, value) => callback(value)),
});
