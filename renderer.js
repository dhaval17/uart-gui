// ---- Elements ----

const pathInput = document.getElementById('path');
const detectBtn = document.getElementById('detectBtn');
const portMenu = document.getElementById('portMenu');
const baudInput = document.getElementById('baudRate');
const baudDetectBtn = document.getElementById('baudDetectBtn');
const baudProgress = document.getElementById('baudProgress');
const baudProgressBar = document.getElementById('baudProgressBar');
const baudProgressText = document.getElementById('baudProgressText');
const framingDetectBtn = document.getElementById('framingDetectBtn');
const framingProgress = document.getElementById('framingProgress');
const framingHint = document.getElementById('framingHint');
const framingProgressText = document.getElementById('framingProgressText');
const dataBitsSelect = document.getElementById('dataBits');
const paritySelect = document.getElementById('parity');
const connectBtn = document.getElementById('connectBtn');
const disconnectBtn = document.getElementById('disconnectBtn');
const formHint = document.getElementById('formHint');
const output = document.getElementById('output');
const clearBtn = document.getElementById('clearBtn');
const lineCount = document.getElementById('lineCount');
const statusPill = document.getElementById('statusPill');
const statusText = document.getElementById('statusText');
const steps = [1, 2, 3, 4, 5].map((n) => document.getElementById(`step${n}`));
const sendForm = document.getElementById('sendForm');
const sendInput = document.getElementById('sendInput');
const sendBtn = document.getElementById('sendBtn');
const lineEndingSelect = document.getElementById('lineEnding');
const libLabel = document.getElementById('libLabel');
const probeBtn = document.getElementById('probeBtn');
const probeProgress = document.getElementById('probeProgress');
const probeProgressText = document.getElementById('probeProgressText');
const lineEndingStatus = document.getElementById('lineEndingStatus');

const GROUP_TITLES = { hardware: 'Serial devices', virtual: 'Pseudo-terminals' };

/** Oldest lines are dropped beyond this, so long sessions don't slow the window down. */
const MAX_LINES = 5000;

/** Below this score a detected baud rate is reported as a guess rather than a match. */
const CONFIDENT_SCORE = 0.6;

// ---- App state ----
// Every button's enabled state is derived from this plus the form values in updateControls().

const state = {
  connectedPath: null, // path of the open port, or null
  connecting: false,
  disconnecting: false,
  detectingBaud: false,
  detectingFraming: false,
  /** True while the line ending probe is sending to the device. */
  probing: false,
  /** What a tool is doing with the port ('Repeater' | 'Intruder'), or null; set by tools.js. */
  toolBusy: null,
  /** Line ending the device sends ('crlf' | 'lf' | 'cr'), once seen on this connection. */
  deviceEnding: null,
  /** Line ending the device answered in the last probe on this connection. */
  probedEnding: null,
  /** True while baud detection waits for the device to start sending (it can be cancelled then). */
  baudWaiting: false,
  /** Step 3 counts as done once framing was detected or chosen by hand (8N1 is only a default). */
  framingChosen: false,
  /** Loaded uart.js; until known, assume features are present (the main process still checks). */
  lib: { source: 'npm', version: '', features: { detectFraming: true } },
};

function currentPath() {
  return pathInput.value.trim();
}

/** Returns an error message for the baud rate field, or null if it is valid. */
function baudRateError() {
  const raw = baudInput.value.trim();
  if (raw === '') return 'Enter a baud rate.';
  if (!/^\d+$/.test(raw) || Number(raw) <= 0) return 'Baud rate must be a positive whole number.';
  return null;
}

/** Sets a button's enabled state and the tooltip explaining why it is disabled. */
function setEnabled(button, reason, enabledTitle = '') {
  button.disabled = Boolean(reason);
  button.title = reason || enabledTitle;
}

/** Recomputes every control from `state` and the form. Call after any change. */
function updateControls() {
  const path = currentPath();
  const baudError = baudRateError();
  const detecting = state.detectingBaud || state.detectingFraming;
  const busy = state.connecting || state.disconnecting || detecting || state.probing || Boolean(state.toolBusy);

  // Baud rate Detect (doubles as Cancel while waiting for the device to send)
  let baudDetectReason = null;
  if (state.detectingBaud) baudDetectReason = state.baudWaiting ? null : 'Sweeping baud rates…';
  else if (!path) baudDetectReason = 'Set or detect a port path first.';
  else if (state.connectedPath === path) baudDetectReason = `Disconnect from ${path} first: detection needs the port to itself.`;
  else if (busy) baudDetectReason = 'Busy…';
  setEnabled(baudDetectBtn, baudDetectReason, state.baudWaiting
    ? 'Stop waiting for the device.'
    : 'Waits for the device to send, then listens at each common baud rate and picks the one that yields readable text.');
  baudDetectBtn.textContent = !state.detectingBaud ? 'Detect' : state.baudWaiting ? 'Cancel' : 'Detecting…';

  // Framing (data bits / parity) Detect: also needs the baud rate
  let framingDetectReason = null;
  if (!state.lib.features.detectFraming) framingDetectReason = `uart.js ${state.lib.version} (${state.lib.source}) has no framing detection. Start the app with "npm run dev" to use your local uart.js.`;
  else if (!path) framingDetectReason = 'Set or detect a port path first.';
  else if (baudError) framingDetectReason = 'Set or detect the baud rate first.';
  else if (state.connectedPath === path) framingDetectReason = `Disconnect from ${path} first: detection needs the port to itself.`;
  else if (busy) framingDetectReason = 'Busy…';
  // The missing-feature reason is not obvious from a greyed-out button, so show it under the row
  const libMissing = !state.lib.features.detectFraming;
  framingHint.textContent = libMissing ? framingDetectReason : '';
  framingHint.hidden = !libMissing;
  setEnabled(framingDetectBtn, framingDetectReason,
    'Listen at the baud rate above and infer data bits and parity. The device must be sending data. Needs real hardware (not socat).');

  // Connect
  let connectReason = null;
  if (!path) connectReason = 'Set or detect a port path to connect.';
  else if (baudError) connectReason = baudError;
  else if (busy) connectReason = detecting ? 'Wait for detection to finish.' : state.probing ? 'Wait for the probe to finish.' : state.toolBusy ? `Wait for ${state.toolBusy} to finish.` : 'Busy…';
  setEnabled(connectBtn, connectReason);
  connectBtn.textContent = state.connectedPath ? 'Reconnect' : 'Connect & Listen';

  // Send box: only while connected
  const canSend = Boolean(state.connectedPath) && !state.connecting && !state.disconnecting && !state.probing && !state.toolBusy;
  sendInput.disabled = !canSend;
  sendBtn.disabled = !canSend;
  sendInput.placeholder = canSend
    ? 'Type and press Enter to send · ↑/↓ for history'
    : 'Connect to send data…';

  // Disconnect
  setEnabled(disconnectBtn, !state.connectedPath ? 'Not connected.' : (state.connecting || state.disconnecting || state.probing) ? 'Busy…' : state.toolBusy ? `Stop ${state.toolBusy} first.` : null);

  // Line ending probe: talks to the connected device
  let probeReason = null;
  if (!state.connectedPath) probeReason = 'Connect first: the probe talks to the connected device.';
  else if (busy) probeReason = state.probing ? 'Probing…' : 'Busy…';
  setEnabled(probeBtn, probeReason,
    'Send the send box text (or an empty line) with CR, LF and CR+LF, and pick the ending the device answers. This sends to the device three times.');
  probeBtn.textContent = state.probing ? 'Probing…' : 'Probe';
  updateLineEndingStatus();

  // Field feedback: flag a typed but invalid baud rate (an empty field is just an unfinished step)
  const baudTyped = baudInput.value.trim() !== '';
  baudInput.classList.toggle('invalid', baudTyped && Boolean(baudError));
  const hint = baudTyped ? baudError : null;
  formHint.textContent = hint || '';
  formHint.hidden = !hint;

  updateSteps(Boolean(path), !baudError);
  // The Tools panel (tools.js, loaded after this file) follows the same state
  if (typeof updateToolControls === 'function') updateToolControls();

  // Status pill
  if (state.connecting) setStatus('connecting', 'Connecting…');
  else if (state.connectedPath) setStatus('connected', `Connected · ${state.connectedPath}`);
  else setStatus('disconnected', 'Disconnected');
}

/**
 * Marks the setup steps (1 Port, 2 Baud rate, 3 Data bits & parity, 4 Connect, 5 Line ending):
 * 'done' (✓), 'current' (the next thing to do), 'pending' (dimmed: an earlier step is missing),
 * or 'ready' (usable, not the suggested next step).
 */
function updateSteps(portDone, baudDone) {
  const status = [
    portDone ? 'done' : 'current',
    baudDone ? 'done' : portDone ? 'current' : 'pending',
    state.framingChosen ? 'done' : portDone && baudDone ? 'current' : 'pending',
    state.connectedPath ? 'done' : portDone && baudDone ? (state.framingChosen ? 'current' : 'ready') : 'pending',
    !state.connectedPath ? 'pending' : state.probedEnding || state.deviceEnding ? 'done' : 'ready',
  ];
  steps.forEach((el, i) => {
    el.dataset.status = status[i];
  });
  updateStepTooltips();
}

/** On the collapsed Connection rail only the badges show, so each one says what its step holds. */
function updateStepTooltips() {
  const collapsed = document.getElementById('settingsPanel').classList.contains('collapsed');
  const baud = baudRateError() ? null : `${baudInput.value.trim()} baud`;
  const framing = `${dataBitsSelect.value}${paritySelect.value[0].toUpperCase()}1`;
  const ending = state.probedEnding || state.deviceEnding;
  const values = [
    currentPath() || 'not set',
    baud || 'not set',
    state.framingChosen ? framing : `${framing} (default, not confirmed)`,
    state.connectedPath ? `connected to ${state.connectedPath}` : 'not connected',
    ending ? `device uses ${LINE_ENDING_LABELS[ending]}` : state.connectedPath ? 'not known yet' : 'connect first',
  ];
  steps.forEach((el, i) => {
    const name = el.querySelector('.step-title').textContent;
    el.title = collapsed ? `${i + 1}. ${name}: ${values[i]}${el.dataset.status === 'done' ? ' ✓' : ''}` : '';
  });
}

// Updates the header status pill: 'disconnected' | 'connecting' | 'connected'
function setStatus(pillState, text) {
  statusPill.dataset.state = pillState;
  statusText.textContent = text;
}

pathInput.addEventListener('input', () => {
  state.framingChosen = false; // a different device may use different framing
  updateControls();
});
// Choosing framing by hand completes step 3
for (const select of [dataBitsSelect, paritySelect]) {
  select.addEventListener('change', () => {
    state.framingChosen = true;
    updateControls();
  });
}
baudInput.addEventListener('input', updateControls);

// ---- Monitor ----

const viewTextBtn = document.getElementById('viewTextBtn');
const viewHexBtn = document.getElementById('viewHexBtn');
const autoScrollBtn = document.getElementById('autoScrollBtn');
const copyBtn = document.getElementById('copyBtn');
const saveBtn = document.getElementById('saveBtn');
const jumpBtn = document.getElementById('jumpBtn');
const toast = document.getElementById('toast');

const monitor = new window.Monitor(output, {
  maxLines: MAX_LINES,
  onChange: () => {
    const n = monitor.lineCount;
    lineCount.textContent = `${n} line${n === 1 ? '' : 's'}`;
  },
  // Content arrived while scrolled up or paused: offer a way back to the latest data
  onNewDataHidden: () => {
    jumpBtn.hidden = false;
  },
});
monitor.rerender(); // shows the empty-state hint

// Appends an app message (INFO, STATUS, ERROR, …) to the monitor
function logToScreen(tag, message) {
  monitor.log(tag, message);
}

// Text / Hex view
function setView(mode) {
  monitor.setMode(mode);
  for (const [btn, m] of [[viewTextBtn, 'text'], [viewHexBtn, 'hex']]) {
    btn.classList.toggle('active', m === mode);
    btn.setAttribute('aria-pressed', String(m === mode));
  }
  jumpBtn.hidden = true;
}
viewTextBtn.addEventListener('click', () => setView('text'));
viewHexBtn.addEventListener('click', () => setView('hex'));

// Auto-scroll on/off
autoScrollBtn.addEventListener('click', () => {
  monitor.autoScroll = !monitor.autoScroll;
  autoScrollBtn.classList.toggle('on', monitor.autoScroll);
  autoScrollBtn.setAttribute('aria-pressed', String(monitor.autoScroll));
  autoScrollBtn.title = monitor.autoScroll ? 'Follow new data' : 'Paused: new data does not scroll the view';
  if (monitor.autoScroll) {
    monitor.scrollToBottom();
    jumpBtn.hidden = true;
  }
});

jumpBtn.addEventListener('click', () => {
  monitor.scrollToBottom();
  jumpBtn.hidden = true;
});
// Hide "New data" once the user scrolls back down themselves
output.addEventListener('scroll', () => {
  if (!jumpBtn.hidden && monitor.isAtBottom()) jumpBtn.hidden = true;
});

clearBtn.addEventListener('click', () => {
  monitor.clear();
  jumpBtn.hidden = true;
});

// Small notice, near the pointer if coordinates are given, else above the monitor's bottom edge
let toastTimer = null;
function showToast(message, x, y) {
  toast.textContent = message;
  toast.hidden = false;
  const rect = toast.getBoundingClientRect();
  if (x === undefined) {
    const box = output.getBoundingClientRect();
    x = box.left + box.width / 2 - rect.width / 2;
    y = box.bottom - rect.height - 16;
  } else {
    x = Math.min(x + 12, window.innerWidth - rect.width - 8);
    y = Math.max(y - rect.height - 8, 8);
  }
  toast.style.left = `${x}px`;
  toast.style.top = `${y}px`;
  requestAnimationFrame(() => toast.classList.add('show'));
  clearTimeout(toastTimer);
  toastTimer = setTimeout(() => {
    toast.classList.remove('show');
    setTimeout(() => {
      toast.hidden = true;
    }, 200);
  }, 1200);
}

copyBtn.addEventListener('click', async () => {
  const text = monitor.toText();
  if (!text) {
    showToast('Nothing to copy');
    return;
  }
  await window.uartAPI.copyText(text);
  const n = monitor.lineCount;
  showToast(`Copied ${n} line${n === 1 ? '' : 's'}`);
});

saveBtn.addEventListener('click', async () => {
  const text = monitor.toText();
  if (!text) {
    showToast('Nothing to save');
    return;
  }
  try {
    const file = await window.uartAPI.saveLog(text);
    if (file) showToast(`Saved to ${file.split(/[\\/]/).pop()}`);
  } catch (err) {
    logToScreen('ERROR', `Could not save the log: ${cleanIpcError(err)}`);
  }
});

// Right-click on selected monitor text copies it
output.addEventListener('contextmenu', async (event) => {
  const selection = window.getSelection();
  const text = selection ? selection.toString() : '';
  if (!text || !output.contains(selection.anchorNode)) return;
  event.preventDefault();
  await window.uartAPI.copyText(text);
  showToast('Copied', event.clientX, event.clientY);
});

// Electron prefixes errors thrown in ipcMain.handle with "Error invoking remote method ..."
function cleanIpcError(err) {
  return String(err && err.message ? err.message : err).replace(/^Error invoking remote method '[^']+': (Error: )?/, '');
}

// ---- Connect / disconnect ----

connectBtn.addEventListener('click', async () => {
  const config = {
    path: currentPath(),
    baudRate: baudInput.value.trim(),
    dataBits: dataBitsSelect.value,
    parity: paritySelect.value,
  };

  logToScreen('INFO', `Connecting to ${config.path} at ${config.baudRate} baud...`);
  state.connecting = true;
  updateControls();
  try {
    logToScreen('STATUS', await window.uartAPI.connect(config));
    state.connectedPath = config.path;
    resetLineEnding(); // the device may differ from the last connection
  } catch (err) {
    logToScreen('ERROR', cleanIpcError(err));
    state.connectedPath = null; // a failed reconnect has already released the old port
  } finally {
    state.connecting = false;
    updateControls();
    // Ready to type straight away
    if (state.connectedPath) sendInput.focus();
  }
});

disconnectBtn.addEventListener('click', async () => {
  state.disconnecting = true;
  updateControls();
  try {
    logToScreen('STATUS', await window.uartAPI.disconnect());
  } catch (err) {
    logToScreen('ERROR', cleanIpcError(err));
  } finally {
    state.connectedPath = null;
    state.disconnecting = false;
    updateControls();
  }
});

// Incoming bytes (rendered as text or hex by the monitor; also used to spot the device's line ending)
window.uartAPI.onBytes((bytes) => {
  monitor.data(bytes);
  if (!state.deviceEnding) {
    lineEndingDetector.add(bytes);
    const ending = lineEndingDetector.result();
    if (ending) onDeviceEnding(ending);
  }
});

// Port closed unexpectedly (e.g. device unplugged)
window.uartAPI.onClosed((message) => {
  logToScreen('STATUS', message);
  state.connectedPath = null;
  updateControls();
});

// Listen for errors
window.uartAPI.onError((error) => {
  logToScreen('ERROR', error);
});

// ---- Port detection dropdown ----

function closePortMenu() {
  portMenu.hidden = true;
  detectBtn.setAttribute('aria-expanded', 'false');
}

function openPortMenu() {
  portMenu.hidden = false;
  detectBtn.setAttribute('aria-expanded', 'true');
}

function addNote(text) {
  const note = document.createElement('div');
  note.className = 'note';
  note.textContent = text;
  portMenu.appendChild(note);
}

function renderPortMenu({ ports, hidden }) {
  portMenu.replaceChildren();
  let lastGroup = null;
  for (const port of ports) {
    if (port.group !== lastGroup) {
      lastGroup = port.group;
      const header = document.createElement('div');
      header.className = 'group';
      header.textContent = GROUP_TITLES[port.group] ?? port.group;
      portMenu.appendChild(header);
    }
    const item = document.createElement('div');
    item.className = 'item';
    item.setAttribute('role', 'option');
    if (port.path === pathInput.value.trim()) item.classList.add('active');
    const pathEl = document.createElement('div');
    pathEl.className = 'path';
    pathEl.textContent = port.path;
    const detailEl = document.createElement('div');
    detailEl.className = 'detail';
    detailEl.textContent = port.detail;
    item.append(pathEl, detailEl);
    item.addEventListener('click', () => {
      if (pathInput.value.trim() !== port.path) state.framingChosen = false;
      pathInput.value = port.path;
      updateControls();
      closePortMenu();
      pathInput.focus();
    });
    portMenu.appendChild(item);
  }

  if (ports.length === 0) addNote('No serial ports found. Check the device is plugged in, or type a path.');
  const hiddenParts = [];
  if (hidden.placeholders) hiddenParts.push(`${hidden.placeholders} empty ttyS placeholder${hidden.placeholders === 1 ? '' : 's'}`);
  if (hidden.terminals) hiddenParts.push(`${hidden.terminals} terminal session${hidden.terminals === 1 ? '' : 's'}`);
  if (hiddenParts.length) addNote(`Hidden: ${hiddenParts.join(', ')}.`);
}

detectBtn.addEventListener('click', async (event) => {
  event.stopPropagation();
  if (!portMenu.hidden) {
    closePortMenu();
    return;
  }
  detectBtn.disabled = true;
  detectBtn.textContent = 'Detecting…';
  try {
    renderPortMenu(await window.uartAPI.listPorts());
  } catch (err) {
    portMenu.replaceChildren();
    addNote(`Detection failed: ${cleanIpcError(err)}`);
  } finally {
    detectBtn.disabled = false;
    detectBtn.textContent = 'Detect';
  }
  openPortMenu();
});

// Close the menu on outside click or Escape
document.addEventListener('click', (event) => {
  if (!portMenu.hidden && !portMenu.contains(event.target)) closePortMenu();
});
document.addEventListener('keydown', (event) => {
  if (event.key === 'Escape' && !portMenu.hidden) closePortMenu();
});

// ---- Baud rate detection ----

function framingLabel(c) {
  return `${c.dataBits}${c.parity[0].toUpperCase()}${c.stopBits}`;
}

window.uartAPI.onBaudProgress((p) => {
  if (p.stage === 'waiting') {
    if (!state.baudWaiting) {
      state.baudWaiting = true;
      updateControls();
    }
    const secs = Math.floor(p.elapsedMs / 1000);
    baudProgressBar.style.width = `${Math.round((p.elapsedMs / p.timeoutMs) * 100)}%`;
    baudProgressText.textContent = `Waiting for data — press a button on the device (${secs}s/${Math.round(p.timeoutMs / 1000)}s)`;
    return;
  }
  if (state.baudWaiting) {
    state.baudWaiting = false;
    updateControls();
    logToScreen('INFO', 'Device is sending. Sweeping baud rates — keep it sending for about 15 seconds…');
  }
  baudProgressBar.style.width = `${Math.round(p.percentage)}%`;
  baudProgressText.textContent = p.percentage >= 100
    ? 'Finishing…'
    : `Testing ${p.baudRate} baud (${p.current}/${p.total})…`;
});

baudDetectBtn.addEventListener('click', async () => {
  // While waiting for the device, the button is Cancel
  if (state.detectingBaud) {
    if (state.baudWaiting) window.uartAPI.cancelBaudDetect();
    return;
  }

  const config = { path: currentPath() };

  state.detectingBaud = true;
  updateControls();
  baudProgressBar.style.width = '0%';
  baudProgressText.textContent = 'Opening port…';
  baudProgress.hidden = false;
  logToScreen('INFO', `Detecting baud rate on ${config.path} (probing at 8N1; data bits and parity aren't needed). Waiting for the device to send…`);

  try {
    const { outcome, best, candidates, tested, waitedMs } = await window.uartAPI.detectBaud(config);
    if (outcome === 'cancelled') {
      logToScreen('INFO', 'Baud rate detection cancelled.');
      return;
    }
    if (outcome === 'silent') {
      logToScreen('ERROR', `No data from the device in ${Math.round(waitedMs / 1000)}s. Make it send something (e.g. press a button or restart it) and try again.`);
      return;
    }
    if (!best) {
      logToScreen('ERROR', `The device stopped sending before the sweep could sample any of the ${tested} baud rates. Keep it sending for the whole sweep (about 15 seconds).`);
      return;
    }
    baudInput.value = String(best.baudRate);
    const confident = best.score >= CONFIDENT_SCORE;
    logToScreen(
      confident ? 'STATUS' : 'INFO',
      `${confident ? 'Detected' : 'Best guess (low confidence)'}: ${best.baudRate} baud, score ${best.score.toFixed(2)}`
    );
    // The bit pattern may already reveal 7-bit framing: prefill step 3 as a suggestion to confirm
    if (best.framingHint) {
      const hint = framingLabel({ ...best.framingHint, stopBits: 1 });
      if (!state.framingChosen) {
        dataBitsSelect.value = String(best.framingHint.dataBits);
        paritySelect.value = best.framingHint.parity;
        logToScreen('INFO', `The bit pattern suggests ${hint} framing. Prefilled step 3 — confirm it with its Detect button.`);
      } else {
        logToScreen('INFO', `The bit pattern suggests ${hint} framing (step 3 is set to ${dataBitsSelect.value}${paritySelect.value[0].toUpperCase()}1).`);
      }
    }
    // Rates scoring within a hair of the best can't be told apart: say so instead of implying certainty
    const tied = candidates.filter((c) => best.score - c.score < 0.02);
    if (tied.length > 1) {
      logToScreen('INFO', `${tied.map((c) => c.baudRate).join(', ')} baud all look equally good. The port may ignore the baud rate (e.g. a virtual port) — pick the device's documented rate.`);
    }
    candidates.forEach((c, i) => {
      const preview = c.sample.replace(/[\r\n]+/g, ' ⏎ ').trim();
      const hintText = c.framingHint ? ` · looks ${framingLabel({ ...c.framingHint, stopBits: 1 })}` : '';
      logToScreen('INFO', `#${i + 1} ${c.baudRate} baud · score ${c.score.toFixed(2)}${hintText} · "${preview}"`);
    });
  } catch (err) {
    logToScreen('ERROR', cleanIpcError(err));
  } finally {
    state.detectingBaud = false;
    state.baudWaiting = false;
    baudProgress.hidden = true;
    updateControls();
  }
});

// ---- Framing (data bits / parity) detection ----

window.uartAPI.onFramingProgress((p) => {
  const what = p.stage === 'capture' ? `Listening at ${p.framing}` : `Confirming ${p.framing}`;
  framingProgressText.textContent = `${what}… ${p.bytes} byte${p.bytes === 1 ? '' : 's'} received`;
});

framingDetectBtn.addEventListener('click', async () => {
  const config = { path: currentPath(), baudRate: baudInput.value.trim() };

  state.detectingFraming = true;
  updateControls();
  framingDetectBtn.textContent = 'Detecting…';
  framingProgressText.textContent = 'Opening port…';
  framingProgress.hidden = false;
  logToScreen('INFO', `Detecting data bits and parity on ${config.path} at ${config.baudRate} baud. Keep the device sending data…`);

  try {
    const r = await window.uartAPI.detectFraming(config);
    if (!r.detected) {
      logToScreen('ERROR', r.reason);
      return;
    }
    dataBitsSelect.value = String(r.dataBits);
    paritySelect.value = r.parity;
    state.framingChosen = true;
    const label = framingLabel(r);
    logToScreen(r.confidence === 'low' ? 'INFO' : 'STATUS', `Detected ${label} (${r.confidence} confidence)${r.confidence === 'low' ? ' — treat as a guess' : ''}`);
    logToScreen('INFO', r.reason);
    for (const note of r.notes) logToScreen('INFO', note);
    if (r.sample) logToScreen('INFO', `Sample: "${r.sample.replace(/[\r\n]+/g, ' ⏎ ').trim().slice(0, 160)}"`);
  } catch (err) {
    logToScreen('ERROR', cleanIpcError(err));
  } finally {
    state.detectingFraming = false;
    framingDetectBtn.textContent = 'Detect';
    framingProgress.hidden = true;
    updateControls();
  }
});

// Show which uart.js is in use (npm package vs. local checkout) and enable what it supports
window.uartAPI.libInfo().then((info) => {
  state.lib = info;
  libLabel.textContent = `uart.js ${info.version} · ${info.source === 'local' ? 'local' : 'npm'}`;
  libLabel.title = info.path;
  updateControls();
});

// ---- Send box ----

const LINE_ENDING_LABELS = { none: '', lf: 'LF', cr: 'CR', crlf: 'CR+LF' };
const HISTORY_KEY = 'uart-gui.sendHistory';
const LINE_ENDING_KEY = 'uart-gui.lineEnding';
const MAX_HISTORY = 100;

/** Previously sent commands, oldest first; persisted between launches. */
let sendHistory = (() => {
  try {
    const saved = JSON.parse(localStorage.getItem(HISTORY_KEY) || '[]');
    return Array.isArray(saved) ? saved.filter((s) => typeof s === 'string').slice(-MAX_HISTORY) : [];
  } catch {
    return [];
  }
})();
/** Position while browsing history with ↑/↓; equal to sendHistory.length when editing a new line. */
let historyIndex = sendHistory.length;
/** What was typed before browsing history, restored when ↓ returns past the newest entry. */
let historyDraft = '';

const savedEnding = localStorage.getItem(LINE_ENDING_KEY);
if (savedEnding && savedEnding in LINE_ENDING_LABELS) lineEndingSelect.value = savedEnding;
/** True once the user picked a line ending (now or in an earlier session); detection then only suggests. */
let endingChosenByUser = savedEnding !== null;
lineEndingSelect.addEventListener('change', () => {
  localStorage.setItem(LINE_ENDING_KEY, lineEndingSelect.value);
  endingChosenByUser = true;
  sendInput.focus();
});

// ---- Line ending: detected from received data, or probed (step 5) ----

const lineEndingDetector = new window.LineEndingDetector();

/** Starts over for a new connection. */
function resetLineEnding() {
  lineEndingDetector.reset();
  state.deviceEnding = null;
  state.probedEnding = null;
  monitor.setCrBreaks(false);
}

/** Step 5's summary: what the device sends and what it answered. */
function updateLineEndingStatus() {
  const parts = [['Device sends: ', state.deviceEnding ? LINE_ENDING_LABELS[state.deviceEnding] : null]];
  if (state.probedEnding) parts.push([' · answers: ', LINE_ENDING_LABELS[state.probedEnding]]);
  lineEndingStatus.replaceChildren();
  for (const [label, value] of parts) {
    lineEndingStatus.append(label);
    if (value) {
      const strong = document.createElement('strong');
      strong.textContent = value;
      lineEndingStatus.append(strong);
    } else {
      lineEndingStatus.append(state.connectedPath ? 'not seen yet' : '—');
    }
  }
}

/** Called once per connection, when enough received lines agree on one ending. */
function onDeviceEnding(ending) {
  state.deviceEnding = ending;
  const label = LINE_ENDING_LABELS[ending];
  const { counts, breaks } = lineEndingDetector;
  logToScreen('INFO', `The device ends its lines with ${label} (${counts[ending]} of ${breaks} line breaks).`);
  // CR-only lines would otherwise run together on one monitor line
  monitor.setCrBreaks(ending === 'cr');

  const current = lineEndingSelect.value;
  if (!state.probedEnding && current !== ending) {
    if (!endingChosenByUser) {
      lineEndingSelect.value = ending;
      logToScreen('INFO', `Send line ending set to ${label} to match. Use Probe (step 5) to check the device accepts it.`);
    } else {
      const currentLabel = LINE_ENDING_LABELS[current] || 'no ending';
      logToScreen('INFO', `Sends use ${currentLabel} (your choice). If commands get no reply, try ${label} or use Probe (step 5).`);
    }
  }
  updateControls();
}

window.uartAPI.onProbeProgress((p) => {
  if (p.stage === 'settle') {
    probeProgressText.textContent = 'Waiting for the device to go quiet…';
  } else {
    probeProgressText.textContent = `Trying ${LINE_ENDING_LABELS[p.ending]}…`;
    monitor.log('SENT', sendInput.value, `${LINE_ENDING_LABELS[p.ending]} · probe`);
  }
});

const REPLY_LABELS = ['no reply', 'blank reply', 'reply'];

probeBtn.addEventListener('click', async () => {
  state.probing = true;
  updateControls();
  probeProgressText.textContent = 'Starting…';
  probeProgress.hidden = false;
  const text = sendInput.value;
  logToScreen('INFO', `Probing line endings with ${text ? `"${text}"` : 'an empty line'}…`);

  try {
    const r = await window.uartAPI.probeLineEnding(text, state.deviceEnding);
    if (r.results.length) {
      logToScreen('INFO', r.results.map((x) => `${LINE_ENDING_LABELS[x.ending]}: ${REPLY_LABELS[x.score]}`).join(' · '));
    }
    if (!r.ending) {
      logToScreen('ERROR', r.reason);
      return;
    }
    state.probedEnding = r.ending;
    lineEndingSelect.value = r.ending;
    localStorage.setItem(LINE_ENDING_KEY, r.ending);
    endingChosenByUser = true;
    logToScreen('STATUS', `Use ${LINE_ENDING_LABELS[r.ending]}: ${r.reason} The send box now uses it.`);
  } catch (err) {
    logToScreen('ERROR', `Probe failed: ${cleanIpcError(err)}`);
  } finally {
    state.probing = false;
    probeProgress.hidden = true;
    updateControls();
    if (state.connectedPath) sendInput.focus();
  }
});

function setInputFromHistory(value) {
  sendInput.value = value;
  // Put the caret at the end, like a shell
  requestAnimationFrame(() => sendInput.setSelectionRange(value.length, value.length));
}

sendInput.addEventListener('keydown', (event) => {
  if (event.key === 'ArrowUp') {
    if (historyIndex === 0) return;
    event.preventDefault();
    if (historyIndex === sendHistory.length) historyDraft = sendInput.value;
    historyIndex--;
    setInputFromHistory(sendHistory[historyIndex]);
  } else if (event.key === 'ArrowDown') {
    if (historyIndex >= sendHistory.length) return;
    event.preventDefault();
    historyIndex++;
    setInputFromHistory(historyIndex === sendHistory.length ? historyDraft : sendHistory[historyIndex]);
  }
});

function rememberSent(text) {
  if (text && sendHistory[sendHistory.length - 1] !== text) {
    sendHistory.push(text);
    if (sendHistory.length > MAX_HISTORY) sendHistory = sendHistory.slice(-MAX_HISTORY);
    localStorage.setItem(HISTORY_KEY, JSON.stringify(sendHistory));
  }
  historyIndex = sendHistory.length;
  historyDraft = '';
}

let sending = false;
sendForm.addEventListener('submit', async (event) => {
  event.preventDefault();
  if (sending || sendInput.disabled) return;
  const text = sendInput.value;
  const lineEnding = lineEndingSelect.value;
  if (text === '' && lineEnding === 'none') return; // nothing to send

  sending = true;
  try {
    await window.uartAPI.send(text, lineEnding);
    monitor.log('SENT', text, LINE_ENDING_LABELS[lineEnding]);
    rememberSent(text);
    sendInput.value = '';
  } catch (err) {
    logToScreen('ERROR', `Send failed: ${cleanIpcError(err)}`);
  } finally {
    sending = false;
    sendInput.focus();
  }
});

// ---- Collapsible side panels (Connection on the left, Tools on the right) ----

const PANELS_KEY = 'uart-gui.collapsedPanels';
const layout = document.querySelector('.layout');
const collapsedPanels = (() => {
  try {
    return JSON.parse(localStorage.getItem(PANELS_KEY) || '{}') || {};
  } catch {
    return {};
  }
})();

function setPanelCollapsed(name, collapsed) {
  const panel = document.getElementById(`${name}Panel`);
  const button = panel.querySelector('.collapse-btn');
  const title = panel.querySelector('h2').textContent.toLowerCase();
  const left = name === 'settings';
  panel.classList.toggle('collapsed', collapsed);
  layout.classList.toggle(`${name}-collapsed`, collapsed);
  button.setAttribute('aria-expanded', String(!collapsed));
  // The arrow points the way the panel will move
  button.textContent = collapsed === left ? '›' : '‹';
  button.title = `${collapsed ? 'Expand' : 'Collapse'} the ${title} panel`;
  panel.title = collapsed ? `Expand the ${title} panel` : '';
  collapsedPanels[name] = collapsed;
  localStorage.setItem(PANELS_KEY, JSON.stringify(collapsedPanels));
  if (left) updateStepTooltips();
}

for (const button of document.querySelectorAll('.collapse-btn')) {
  const name = button.dataset.panel;
  const panel = document.getElementById(`${name}Panel`);
  setPanelCollapsed(name, Boolean(collapsedPanels[name]));
  button.addEventListener('click', (event) => {
    event.stopPropagation();
    setPanelCollapsed(name, !panel.classList.contains('collapsed'));
  });
  // A collapsed panel is a rail: clicking anywhere on it expands it
  panel.addEventListener('click', (event) => {
    if (!panel.classList.contains('collapsed')) return;
    setPanelCollapsed(name, false);
    // Clicked a step badge on the Connection rail: go to that step
    const step = event.target.closest('.step');
    if (step) {
      step.scrollIntoView({ block: 'nearest' });
      const field = step.querySelector('input:not(:disabled), select:not(:disabled), button:not(:disabled)');
      if (field) field.focus();
    }
  });
}

updateControls();
