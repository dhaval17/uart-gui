const { app, BrowserWindow, ipcMain, dialog, clipboard } = require('electron');
const fs = require('fs/promises');
const path = require('path');

// In development (`npm run dev`) UART_JS_PATH points at a local uart.js checkout,
// so library changes can be tried without publishing to npm.
const uartLibPath = process.env.UART_JS_PATH || '@dhaval/uart.js';
const { UartPort, listPorts, analyzeUart, detectFraming, COMMON_BAUD_RATES } = require(uartLibPath);
const { detectPorts } = require('./ports');

/** Which uart.js is loaded and what it supports, shown in the window and used to enable features. */
const libInfo = (() => {
  const local = Boolean(process.env.UART_JS_PATH);
  let version = 'unknown';
  try {
    const pkgPath = local ? path.join(uartLibPath, 'package.json') : require.resolve('@dhaval/uart.js/package.json');
    version = require(pkgPath).version;
  } catch {
    // version stays unknown
  }
  return {
    source: local ? 'local' : 'npm',
    path: local ? uartLibPath : '@dhaval/uart.js',
    version,
    features: {
      detectFraming: typeof detectFraming === 'function',
    },
  };
})();
console.log(`[uart-gui] Using ${libInfo.source} uart.js ${libInfo.version} from ${libInfo.path}`);

let mainWindow = null;
let uart = null;
/** True while a baud rate or framing detection is using a port. */
let analyzing = false;

/** Sends a message to the renderer if the window is still alive. */
function sendToWindow(channel, payload) {
  if (mainWindow && !mainWindow.isDestroyed()) {
    mainWindow.webContents.send(channel, payload);
  }
}

function createWindow() {
  mainWindow = new BrowserWindow({
    // Size when un-maximized; the window opens maximized (see 'ready-to-show' below)
    width: 1000,
    height: 780,
    show: false, // shown once maximized, so it doesn't flash at the small size first
    icon: path.join(__dirname, 'assets', 'icon.png'), // window/taskbar icon (Linux, Windows)
    minWidth: 640,
    minHeight: 560,
    webPreferences: {
      preload: path.join(__dirname, 'preload.js'),
      contextIsolation: true, // Security best practice
    },
  });

  // Fill the screen for easier viewing (keeps the title bar and taskbar, unlike fullscreen)
  mainWindow.once('ready-to-show', () => {
    mainWindow.maximize();
    mainWindow.show();
  });

  mainWindow.loadFile('index.html');
  mainWindow.on('closed', () => {
    mainWindow = null;
  });
}

/** Closes the active port, if any, and detaches its listeners. */
async function disconnectUart() {
  const current = uart;
  uart = null;
  if (!current) return;
  current.removeAllListeners();
  current.on('error', () => {}); // ignore late errors from a port being released
  await current.close();
}

app.whenReady().then(() => {
  createWindow();

  app.on('activate', () => {
    if (BrowserWindow.getAllWindows().length === 0) createWindow();
  });
});

app.on('window-all-closed', () => {
  if (process.platform !== 'darwin') app.quit();
});

// Release the serial port before the app exits
let quitting = false;
app.on('before-quit', (event) => {
  if (quitting || !uart) return;
  event.preventDefault();
  quitting = true;
  disconnectUart()
    .catch(() => {})
    .finally(() => app.quit());
});

// Connect using the settings from the GUI. Resolves with a status message;
// rejects (shown as an error in the GUI) if the port cannot be opened.
ipcMain.handle('connect-uart', async (_event, config) => {
  const baudRate = parseInt(config.baudRate, 10);
  const dataBits = parseInt(config.dataBits, 10) || 8;
  if (!config.path) throw new Error('Port path is required.');
  if (!Number.isInteger(baudRate) || baudRate <= 0) throw new Error(`Invalid baud rate: ${config.baudRate}`);
  if (![5, 6, 7, 8].includes(dataBits)) throw new Error(`Invalid data bits: ${config.dataBits} (use 5-8)`);

  if (analyzing) throw new Error('Detection is running. Wait for it to finish.');
  assertPortFree();

  // Reconnecting: release the previous port first
  await disconnectUart();

  const port = new UartPort({
    path: config.path,
    baudRate,
    dataBits,
    parity: config.parity || 'none',
  });

  // Forward raw bytes (not lines) so prompts without a newline show up too. Chunks are
  // batched briefly to keep IPC traffic low on fast streams.
  let pending = [];
  let flushTimer = null;
  const flush = () => {
    flushTimer = null;
    if (pending.length === 0) return;
    sendToWindow('uart-bytes', Buffer.concat(pending));
    pending = [];
  };
  port.on('data', (chunk) => {
    pending.push(chunk);
    if (!flushTimer) flushTimer = setTimeout(flush, 25);
  });
  port.on('close', flush);
  port.on('error', (err) => sendToWindow('uart-error', err.message));
  port.on('close', () => {
    // Only report closes of the active port (e.g. device unplugged)
    if (uart === port) {
      uart = null;
      sendToWindow('uart-closed', `Port ${config.path} closed.`);
    }
  });

  await port.open();
  uart = port;
  return `Connected to ${config.path} at ${baudRate} baud.`;
});

ipcMain.handle('disconnect-uart', async () => {
  const wasOpen = uart !== null;
  await disconnectUart();
  return wasOpen ? 'Disconnected.' : 'Not connected.';
});

// Lists candidate serial ports for the "Detect" button
ipcMain.handle('list-ports', () => detectPorts(listPorts));

ipcMain.handle('lib-info', () => libInfo);

// Detects the baud rate by sampling the port at each common rate. Always probes at 8N1: that reads
// 7- and 8-bit frames alike, and uart.js scores 7-bit (7E1/7O1/7N1) data on its low 7 bits and
// reports a framingHint, so the framing does not need to be known first.
// Progress is streamed to the window on 'baud-progress'.
/** Set by 'cancel-baud-detect' to stop waiting for device activity. */
let baudWaitCancelled = false;

/**
 * Listens on `portPath` for up to `ms` milliseconds; resolves with the number of bytes seen
 * (resolving early on the first data). Opens with hupcl: false so closing does not drop DTR,
 * which would reset some boards. Rejects if the port cannot be opened.
 */
async function listenBriefly(portPath, baudRate, ms) {
  const port = new UartPort({ path: portPath, baudRate, hupcl: false });
  port.on('error', () => {});
  await port.open();
  let bytes = 0;
  await new Promise((resolve) => {
    const timer = setTimeout(resolve, ms);
    port.on('data', (d) => {
      bytes += d.length;
      clearTimeout(timer);
      resolve();
    });
  });
  await port.close().catch(() => {});
  return bytes;
}

/**
 * Waits until the device sends anything, so a sweep does not run while it is quiet.
 * Alternates a fast and a slow probe: a fast receiver can drop everything a slow device
 * sends (each long bit looks like a framing error), while a slow receiver catches fast devices.
 */
async function waitForActivity(portPath, timeoutMs, onTick) {
  const start = Date.now();
  const probes = [115200, 1200];
  for (let i = 0; Date.now() - start < timeoutMs; i++) {
    if (baudWaitCancelled) return 'cancelled';
    onTick(Date.now() - start);
    if ((await listenBriefly(portPath, probes[i % probes.length], 1000)) > 0) return 'active';
  }
  return baudWaitCancelled ? 'cancelled' : 'silent';
}

ipcMain.handle('cancel-baud-detect', () => {
  baudWaitCancelled = true;
});

const ACTIVITY_TIMEOUT_MS = 30000;

ipcMain.handle('detect-baud', async (event, config) => {
  const portPath = String(config.path || '').trim();
  if (!portPath) throw new Error('Enter or detect a port path first.');
  if (analyzing) throw new Error('A detection is already running.');
  if (uart && uart.getConfig().path === portPath) {
    throw new Error(`Disconnect from ${portPath} first: detection needs the port to itself.`);
  }

  const send = (payload) => {
    if (!event.sender.isDestroyed()) event.sender.send('baud-progress', payload);
  };

  analyzing = true;
  baudWaitCancelled = false;
  try {
    // 1) Don't sweep a quiet device: wait for it to send something first
    const activity = await waitForActivity(portPath, ACTIVITY_TIMEOUT_MS, (elapsed) =>
      send({ stage: 'waiting', elapsedMs: elapsed, timeoutMs: ACTIVITY_TIMEOUT_MS })
    );
    if (activity !== 'active') {
      return { outcome: activity, waitedMs: ACTIVITY_TIMEOUT_MS, tested: 0, best: null, candidates: [] };
    }

    // 2) Sweep the common baud rates
    const result = await analyzeUart(portPath, {
      baudRates: COMMON_BAUD_RATES,
      dataBitsList: [8],
      stopBitsList: [1],
      parityList: ['none'],
      // Long enough to catch devices that only send about once a second
      sampleTimeoutMs: 1200,
      testTimeoutMs: 2500,
      onProgress: (p) => {
        send({
          stage: 'sweep',
          current: p.current,
          total: p.total,
          percentage: p.percentage,
          baudRate: p.currentConfig.baudRate,
        });
      },
    });
    return {
      outcome: 'swept',
      best: result.best ?? null,
      // Top few for the log; samples trimmed to keep IPC payloads small
      candidates: result.candidates.slice(0, 3).map((c) => ({ ...c, sample: c.sample.slice(0, 120) })),
      tested: COMMON_BAUD_RATES.length,
    };
  } finally {
    analyzing = false;
  }
});

// Detects data bits and parity at the given baud rate. Progress is streamed on 'framing-progress'.
ipcMain.handle('detect-framing', async (event, config) => {
  const portPath = String(config.path || '').trim();
  const baudRate = parseInt(config.baudRate, 10);
  if (!portPath) throw new Error('Enter or detect a port path first.');
  if (!Number.isInteger(baudRate) || baudRate <= 0) throw new Error('Set a valid baud rate first (or detect it).');
  if (!libInfo.features.detectFraming) {
    throw new Error(`uart.js ${libInfo.version} (${libInfo.source}) has no detectFraming(). Start the app with "npm run dev" to use your local uart.js.`);
  }
  if (analyzing) throw new Error('A detection is already running.');
  if (uart && uart.getConfig().path === portPath) {
    throw new Error(`Disconnect from ${portPath} first: detection needs the port to itself.`);
  }

  analyzing = true;
  try {
    return await detectFraming(portPath, {
      baudRate,
      sampleTimeoutMs: 4000, // allow time for the device to produce output
      onProgress: (p) => {
        if (!event.sender.isDestroyed()) event.sender.send('framing-progress', p);
      },
    });
  } finally {
    analyzing = false;
  }
});

// Saves the monitor contents to a file chosen by the user. Resolves with the path, or null if cancelled.
ipcMain.handle('save-log', async (_event, text) => {
  const stamp = new Date().toISOString().replace(/[:T]/g, '-').slice(0, 19);
  const { canceled, filePath } = await dialog.showSaveDialog(mainWindow, {
    title: 'Save monitor log',
    defaultPath: `uart-log-${stamp}.txt`,
    filters: [{ name: 'Text files', extensions: ['txt', 'log'] }, { name: 'All files', extensions: ['*'] }],
  });
  if (canceled || !filePath) return null;
  await fs.writeFile(filePath, text.endsWith('\n') ? text : `${text}\n`, 'utf8');
  return filePath;
});

// Copies text to the system clipboard
ipcMain.handle('copy-text', (_event, text) => {
  clipboard.writeText(String(text));
});

// Line endings appended by the send box
const LINE_ENDINGS = { none: '', lf: '\n', cr: '\r', crlf: '\r\n' };
const LABELS = { lf: 'LF', cr: 'CR', crlf: 'CR+LF' };

/**
 * What is using the connected port for a send-and-wait exchange ('The line ending probe',
 * 'Repeater', 'Intruder'), or null. Only one at a time, so replies are not mixed up.
 */
let portUser = null;

function assertPortFree() {
  if (portUser) throw new Error(`${portUser} is using the port. Wait for it to finish.`);
}

// Sends text (plus the chosen line ending) to the connected port. Resolves with bytes written.
ipcMain.handle('send-data', async (_event, { text, lineEnding }) => {
  if (!uart || !uart.isOpen()) throw new Error('Not connected.');
  assertPortFree();
  const payload = String(text ?? '') + (LINE_ENDINGS[lineEnding] ?? '');
  if (payload.length === 0) return 0;
  return uart.write(payload, { timeoutMs: 3000 });
});

// ---- Line ending probe ----
// Sends the same text with each line ending and watches which one the device answers.
// Received data still reaches the monitor as usual, so the replies are visible there.

/**
 * LF goes first: CR then LF would reach the device as one CR+LF, so an LF try right after a CR
 * try could not tell an LF device from a CR+LF one. LF then CR is never a pair.
 */
const PROBE_ORDER = ['lf', 'cr', 'crlf'];
/** When several endings get a reply, the first of these that did is recommended. */
const PROBE_PREFERENCE = ['cr', 'lf', 'crlf'];
const PROBE_QUIET_MS = 300; // silence that counts as "the device has finished talking"
const PROBE_SETTLE_MS = 3000; // longest wait for silence before (and between) tries
const PROBE_REPLY_MS = 1200; // longest wait for a reply to one try

const delay = (ms) => new Promise((resolve) => setTimeout(resolve, ms));

/**
 * Records what the port receives. `quiet(ms, maxMs)` resolves true once nothing has arrived for
 * `ms`, or false if the device is still talking after `maxMs`.
 */
function tapPort(port) {
  const tap = {
    chunks: [],
    lastDataAt: Date.now(),
    firstDataAt: null, // when the first byte since the last take() arrived
    onData: (chunk) => {
      tap.chunks.push(Buffer.from(chunk));
      tap.lastDataAt = Date.now();
      if (tap.firstDataAt === null) tap.firstDataAt = tap.lastDataAt;
    },
    take() {
      const all = Buffer.concat(tap.chunks);
      tap.chunks = [];
      tap.firstDataAt = null;
      return all;
    },
    async quiet(ms, maxMs) {
      const start = Date.now();
      while (Date.now() - tap.lastDataAt < ms) {
        if (Date.now() - start > maxMs) return false;
        await delay(50);
      }
      return true;
    },
    stop: () => port.removeListener('data', tap.onData),
  };
  port.on('data', tap.onData);
  return tap;
}

/**
 * Waits for a reply: up to `timeoutMs` after sending, ending early once the device has been
 * quiet for `quietMs` after answering. Resolves with `{ reply, firstByteMs }`.
 */
async function collectReply(tap, sentAt, { timeoutMs = PROBE_REPLY_MS, quietMs = PROBE_QUIET_MS } = {}) {
  while (Date.now() - sentAt < timeoutMs) {
    await delay(Math.min(25, quietMs));
    if (tap.chunks.length > 0 && Date.now() - tap.lastDataAt >= quietMs) break;
  }
  const firstByteMs = tap.firstDataAt === null ? null : tap.firstDataAt - sentAt;
  return { reply: tap.take(), firstByteMs };
}

/**
 * Rates a reply: 0 = nothing (or only an echo of what was sent), 1 = only whitespace
 * (e.g. a bare new line), 2 = text such as a prompt or a message.
 */
function scoreReply(reply, payload) {
  let rest = reply;
  if (rest.subarray(0, payload.length).equals(payload)) rest = rest.subarray(payload.length);
  if (rest.length === 0) return 0;
  return /\S/.test(rest.toString('latin1')) ? 2 : 1;
}

/** Picks the ending to recommend from the probe results; returns `{ ending, reason }`. */
function pickEnding(results, deviceEnding) {
  const best = Math.max(...results.map((r) => r.score));
  if (best === 0) {
    return { ending: null, reason: 'The device did not answer any line ending. Try again with a command it knows in the send box (e.g. "help" or "AT").' };
  }
  const answered = results.filter((r) => r.score === best).map((r) => r.ending);
  if (answered.length === 1) {
    return { ending: answered[0], reason: `Only ${LABELS[answered[0]]} got a reply.` };
  }
  const names = answered.map((e) => LABELS[e]);
  const list = `${names.slice(0, -1).join(', ')} and ${names.at(-1)}`;
  if (deviceEnding && answered.includes(deviceEnding)) {
    return { ending: deviceEnding, reason: `${list} each got a reply; picked ${LABELS[deviceEnding]} because the device ends its own lines that way.` };
  }
  const ending = PROBE_PREFERENCE.find((e) => answered.includes(e));
  return { ending, reason: `${list} each got a reply, so any of them should work.` };
}

ipcMain.handle('probe-line-ending', async (event, { text, deviceEnding }) => {
  const port = uart;
  if (!port || !port.isOpen()) throw new Error('Connect first: the probe talks to the connected device.');
  assertPortFree();

  const send = (payload) => {
    if (!event.sender.isDestroyed()) event.sender.send('probe-progress', payload);
  };

  portUser = 'The line ending probe';
  const tap = tapPort(port);
  try {
    send({ stage: 'settle' });
    if (!(await tap.quiet(PROBE_QUIET_MS, PROBE_SETTLE_MS))) {
      return { ending: null, results: [], reason: 'The device sends continuously, so replies cannot be told apart from its other output. Stop its output, or pick the line ending by hand.' };
    }
    tap.take();

    const results = [];
    for (const ending of PROBE_ORDER) {
      if (uart !== port) throw new Error('The port was closed during the probe.');
      const payload = Buffer.from(String(text ?? '') + LINE_ENDINGS[ending], 'utf8');
      send({ stage: 'try', ending });
      const sentAt = Date.now();
      await port.write(payload, { timeoutMs: 3000 });
      const { reply } = await collectReply(tap, sentAt);
      results.push({ ending, bytes: reply.length, score: scoreReply(reply, payload) });
      // Let any trailing output finish so it is not counted as the next try's reply
      await tap.quiet(PROBE_QUIET_MS, PROBE_SETTLE_MS);
      tap.take();
    }
    return { ...pickEnding(results, deviceEnding), results };
  } finally {
    tap.stop();
    portUser = null;
  }
});

// ---- Exchange (Repeater and Intruder) ----
// Sends raw bytes and returns what the device answers. Received data still reaches the monitor.

ipcMain.handle('exchange', async (_event, { data, timeoutMs, quietMs, tool }) => {
  const port = uart;
  if (!port || !port.isOpen()) throw new Error('Not connected.');
  assertPortFree();
  const timeout = Math.min(Math.max(parseInt(timeoutMs, 10) || 1000, 50), 60000);
  const quiet = Math.min(Math.max(parseInt(quietMs, 10) || 200, 10), timeout);

  portUser = tool || 'A tool';
  const tap = tapPort(port);
  try {
    const payload = Buffer.from(data);
    const sentAt = Date.now();
    if (payload.length > 0) await port.write(payload, { timeoutMs: 3000 });
    const { reply, firstByteMs } = await collectReply(tap, sentAt, { timeoutMs: timeout, quietMs: quiet });
    return { reply: new Uint8Array(reply), firstByteMs, totalMs: Date.now() - sentAt };
  } finally {
    tap.stop();
    portUser = null;
  }
});
