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
  /** Raw received bytes (Uint8Array), batched every ~25ms. */
  onBytes: (callback) => ipcRenderer.on('uart-bytes', (_event, value) => callback(value)),
  /** Opens a save dialog and writes `text`; resolves with the file path, or null if cancelled. */
  saveLog: (text) => ipcRenderer.invoke('save-log', text),
  /** Copies `text` to the clipboard. */
  copyText: (text) => ipcRenderer.invoke('copy-text', text),
  /** Sends `text` plus a line ending ('none' | 'lf' | 'cr' | 'crlf'); resolves with bytes written. */
  send: (text, lineEnding) => ipcRenderer.invoke('send-data', { text, lineEnding }),
  /** Sends `text` with each line ending; resolves with `{ ending, reason, results }`. */
  probeLineEnding: (text, deviceEnding) => ipcRenderer.invoke('probe-line-ending', { text, deviceEnding }),
  onProbeProgress: (callback) => ipcRenderer.on('probe-progress', (_event, value) => callback(value)),
  /**
   * Sends raw bytes (Uint8Array) and collects the reply until the device is quiet for `quietMs`
   * or `timeoutMs` passes; resolves with `{ reply, firstByteMs, totalMs }`.
   */
  exchange: (data, options) => ipcRenderer.invoke('exchange', { data, ...options }),
  onError: (callback) => ipcRenderer.on('uart-error', (_event, value) => callback(value)),
  onClosed: (callback) => ipcRenderer.on('uart-closed', (_event, value) => callback(value)),
});
