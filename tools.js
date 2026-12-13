/**
 * Tools panel: Repeater (send one request, see its reply, edit and resend) and Intruder (send a
 * template many times with payloads in the § marked positions, and compare the replies).
 *
 * Loaded after renderer.js and uses its globals: state, updateControls, monitor, logToScreen,
 * cleanIpcError, lineEndingSelect and LINE_ENDING_LABELS. Sets state.toolBusy while it uses the
 * port, so the rest of the window stays out of the way; updateControls() calls updateToolControls().
 */

const LINE_ENDING_BYTES = { none: [], lf: [0x0a], cr: [0x0d], crlf: [0x0d, 0x0a] };
const MARK = '§';
/** Largest number of requests one Intruder attack may send. */
const MAX_REQUESTS = 100000;
/** Repeater history entries kept. */
const MAX_HISTORY_ENTRIES = 200;

// ---- Bytes: escapes in, readable text and hex out ----

/**
 * Turns typed text into bytes: UTF-8, plus the escapes \r \n \t \e (ESC) \0 \xHH and \\.
 * Any other backslash is sent as is.
 */
function parseEscapes(text) {
  const out = [];
  const encoder = new TextEncoder();
  let literal = '';
  const flush = () => {
    if (literal) out.push(...encoder.encode(literal));
    literal = '';
  };
  const simple = { r: 0x0d, n: 0x0a, t: 0x09, e: 0x1b, 0: 0x00, '\\': 0x5c };
  for (let i = 0; i < text.length; i++) {
    const c = text[i];
    const next = text[i + 1];
    if (c === '\\' && next !== undefined && next in simple) {
      flush();
      out.push(simple[next]);
      i++;
    } else if (c === '\\' && next === 'x' && /^[0-9a-fA-F]{2}$/.test(text.slice(i + 2, i + 4))) {
      flush();
      out.push(parseInt(text.slice(i + 2, i + 4), 16));
      i += 3;
    } else {
      literal += c;
    }
  }
  flush();
  return new Uint8Array(out);
}

const NAMED_ESCAPES = { 0x0d: '\\r', 0x0a: '\\n', 0x09: '\\t', 0x1b: '\\e', 0x00: '\\0' };

/**
 * A control character written the way requests are typed (\r, \n, \e, \x07 …), so a reply can be
 * pasted back into a request; null for printable characters.
 */
function controlSymbol(code) {
  if (code >= 0x20 && code !== 0x7f) return null;
  return NAMED_ESCAPES[code] ?? `\\x${code.toString(16).padStart(2, '0')}`;
}

/**
 * Fills `el` with the bytes as text: control characters become dimmed escapes, and a line break
 * follows each LF (and each lone CR) so multi-line replies read naturally.
 */
function renderText(el, bytes) {
  el.classList.remove('hex');
  el.replaceChildren();
  const text = new TextDecoder('utf-8').decode(bytes);
  let plain = '';
  const flush = () => {
    if (plain) el.append(plain);
    plain = '';
  };
  for (let i = 0; i < text.length; i++) {
    const code = text.charCodeAt(i);
    const symbol = code === 0x09 ? null : controlSymbol(code);
    if (!symbol) {
      plain += text[i];
      continue;
    }
    flush();
    const span = document.createElement('span');
    span.className = 'ctl';
    span.textContent = symbol;
    el.append(span);
    if (code === 0x0a || (code === 0x0d && text[i + 1] !== '\n')) el.append('\n');
  }
  flush();
}

/** One line of text for table cells and lists: control characters as escapes. */
function oneLine(bytes, max = 200) {
  const text = new TextDecoder('utf-8').decode(bytes.subarray(0, max));
  return text.replace(/[\x00-\x1f\x7f]/g, (c) => controlSymbol(c.charCodeAt(0)));
}

/** Fills `el` with a hex dump: offset, 16 bytes in hex, and their ASCII. */
function renderHex(el, bytes) {
  el.classList.add('hex');
  const rows = [];
  for (let offset = 0; offset < bytes.length; offset += 16) {
    const row = bytes.subarray(offset, offset + 16);
    const hex = [...row].map((b) => b.toString(16).padStart(2, '0')).join(' ').padEnd(47, ' ');
    const ascii = [...row].map((b) => (b >= 0x20 && b < 0x7f ? String.fromCharCode(b) : '.')).join('');
    rows.push(`${offset.toString(16).padStart(4, '0')}  ${hex}  ${ascii}`);
  }
  el.textContent = rows.join('\n');
}

function showMessage(el, message) {
  el.classList.remove('hex');
  const span = document.createElement('span');
  span.className = 'muted';
  span.textContent = message;
  el.replaceChildren(span);
}

const sizeLabel = (n) => `${n} byte${n === 1 ? '' : 's'}`;
const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));
const clampInt = (value, min, max, fallback) => {
  const n = parseInt(value, 10);
  return Number.isFinite(n) ? Math.min(Math.max(n, min), max) : fallback;
};

// ---- Shared ----

const repeaterView = document.getElementById('repeaterView');
const intruderView = document.getElementById('intruderView');
const toolTabs = [...document.querySelectorAll('.tools .panel-head [data-tool]')];
const TOOL_TAB_KEY = 'uart-gui.toolTab';
const TOOLS_FORM_KEY = 'uart-gui.toolsForm';

// Every line ending dropdown in the panel offers the send box's choices
for (const select of document.querySelectorAll('.tools .ending-select')) {
  for (const option of lineEndingSelect.options) select.append(option.cloneNode(true));
  select.value = lineEndingSelect.value;
}

function showTool(tool) {
  for (const tab of toolTabs) {
    const active = tab.dataset.tool === tool;
    tab.classList.toggle('active', active);
    tab.setAttribute('aria-selected', String(active));
  }
  repeaterView.hidden = tool !== 'repeater';
  intruderView.hidden = tool !== 'intruder';
  localStorage.setItem(TOOL_TAB_KEY, tool);
}
for (const tab of toolTabs) tab.addEventListener('click', () => showTool(tab.dataset.tool));
showTool(localStorage.getItem(TOOL_TAB_KEY) === 'intruder' ? 'intruder' : 'repeater');

// Fields marked data-persist keep their values between launches
(function persistToolFields() {
  let saved = {};
  try {
    saved = JSON.parse(localStorage.getItem(TOOLS_FORM_KEY) || '{}') || {};
  } catch {
    // start with the defaults
  }
  const fields = [...document.querySelectorAll('.tools [data-persist]')];
  for (const field of fields) {
    if (!(field.id in saved)) continue;
    if (field.type === 'checkbox') field.checked = Boolean(saved[field.id]);
    else field.value = saved[field.id];
  }
  const save = () => {
    const values = {};
    for (const field of fields) values[field.id] = field.type === 'checkbox' ? field.checked : field.value;
    localStorage.setItem(TOOLS_FORM_KEY, JSON.stringify(values));
  };
  for (const field of fields) field.addEventListener('change', save);
  for (const field of fields) if (field.tagName === 'TEXTAREA') field.addEventListener('input', save);
})();

/** Sends `bytes` through the main process and waits for the reply. */
function exchange(bytes, timeoutMs, quietMs, tool) {
  return window.uartAPI.exchange(bytes, { timeoutMs, quietMs, tool });
}

/** Request bytes: the escaped text plus the line ending. */
function buildRequest(text, ending) {
  const body = parseEscapes(text);
  const tail = LINE_ENDING_BYTES[ending] || [];
  const bytes = new Uint8Array(body.length + tail.length);
  bytes.set(body);
  bytes.set(tail, body.length);
  return bytes;
}

// ---- Repeater ----

const repRequest = document.getElementById('repRequest');
const repEnding = document.getElementById('repEnding');
const repTimeout = document.getElementById('repTimeout');
const repQuiet = document.getElementById('repQuiet');
const repSendBtn = document.getElementById('repSendBtn');
const repMeta = document.getElementById('repMeta');
const repResponse = document.getElementById('repResponse');
const repHistoryEl = document.getElementById('repHistory');
const repHistoryCount = document.getElementById('repHistoryCount');
const repClearBtn = document.getElementById('repClearBtn');
const repViewBtns = [...repeaterView.querySelectorAll('.sub-head [data-view]')];

/** Sent requests with their replies, newest last: { n, time, text, ending, request, reply, firstByteMs, totalMs, error }. */
let repHistory = [];
let repShown = null; // the entry in the response view
let repView = 'text';
let repCount = 0;

function showRepeaterEntry(entry) {
  repShown = entry;
  for (const item of repHistoryEl.children) item.classList.toggle('active', item.entry === entry);
  if (!entry) {
    repMeta.textContent = '';
    showMessage(repResponse, 'Send a request to see the reply.');
    return;
  }
  if (entry.error) {
    repMeta.textContent = '';
    showMessage(repResponse, entry.error);
    return;
  }
  const timing = entry.firstByteMs === null ? `no reply in ${entry.totalMs} ms` : `first byte ${entry.firstByteMs} ms · ${entry.totalMs} ms`;
  repMeta.textContent = `#${entry.n} · ${sizeLabel(entry.reply.length)} · ${timing}`;
  if (entry.reply.length === 0) showMessage(repResponse, '(no reply)');
  else if (repView === 'hex') renderHex(repResponse, entry.reply);
  else renderText(repResponse, entry.reply);
}

function renderRepeaterHistory() {
  repHistoryEl.replaceChildren();
  repHistoryCount.textContent = repHistory.length ? `${repHistory.length}` : '';
  if (repHistory.length === 0) {
    const empty = document.createElement('div');
    empty.className = 'empty';
    empty.textContent = 'Sent requests appear here. Click one to load it.';
    repHistoryEl.append(empty);
    return;
  }
  // Newest first
  for (const entry of [...repHistory].reverse()) {
    const item = document.createElement('div');
    item.className = 'item';
    item.setAttribute('role', 'option');
    item.entry = entry;
    const n = document.createElement('span');
    n.className = 'n';
    n.textContent = `#${entry.n}`;
    const req = document.createElement('span');
    req.className = 'req';
    req.textContent = `${entry.text}${entry.ending !== 'none' ? ` ⏎${LINE_ENDING_LABELS[entry.ending]}` : ''}`;
    const meta = document.createElement('span');
    meta.className = 'meta';
    meta.textContent = entry.error ? 'error' : `${sizeLabel(entry.reply.length)} · ${entry.totalMs} ms`;
    item.append(n, req, meta);
    item.title = `${new Date(entry.time).toLocaleTimeString([], { hour12: false })} · click to load`;
    item.classList.toggle('active', entry === repShown);
    item.addEventListener('click', () => {
      repRequest.value = entry.text;
      repEnding.value = entry.ending;
      showRepeaterEntry(entry);
    });
    repHistoryEl.append(item);
  }
}

async function repeaterSend() {
  if (repSendBtn.disabled) return;
  const text = repRequest.value;
  const ending = repEnding.value;
  const request = buildRequest(text, ending);
  if (request.length === 0) {
    showMessage(repResponse, 'Nothing to send: type a request or pick a line ending.');
    return;
  }
  const timeoutMs = clampInt(repTimeout.value, 50, 60000, 1000);
  const quietMs = clampInt(repQuiet.value, 10, 10000, 200);
  const entry = { n: ++repCount, time: Date.now(), text, ending, request, reply: new Uint8Array(), firstByteMs: null, totalMs: 0, error: null };

  state.toolBusy = 'Repeater';
  updateControls();
  showMessage(repResponse, 'Waiting for the reply…');
  repMeta.textContent = '';
  monitor.log('SENT', text, [LINE_ENDING_LABELS[ending], 'repeater'].filter(Boolean).join(' · '));
  try {
    Object.assign(entry, await exchange(request, timeoutMs, quietMs, 'Repeater'));
  } catch (err) {
    entry.error = `Send failed: ${cleanIpcError(err)}`;
    logToScreen('ERROR', `Repeater: ${cleanIpcError(err)}`);
  } finally {
    state.toolBusy = null;
    updateControls();
  }
  repHistory.push(entry);
  if (repHistory.length > MAX_HISTORY_ENTRIES) repHistory = repHistory.slice(-MAX_HISTORY_ENTRIES);
  repShown = entry;
  renderRepeaterHistory();
  showRepeaterEntry(entry);
}

repSendBtn.addEventListener('click', repeaterSend);
repRequest.addEventListener('keydown', (event) => {
  if (event.key === 'Enter' && (event.ctrlKey || event.metaKey)) {
    event.preventDefault();
    repeaterSend();
  }
});
for (const btn of repViewBtns) {
  btn.addEventListener('click', () => {
    repView = btn.dataset.view;
    for (const b of repViewBtns) {
      b.classList.toggle('active', b === btn);
      b.setAttribute('aria-pressed', String(b === btn));
    }
    showRepeaterEntry(repShown);
  });
}
repClearBtn.addEventListener('click', () => {
  repHistory = [];
  renderRepeaterHistory();
  showRepeaterEntry(null);
});

/** Loads a request into Repeater and switches to it (used by Intruder's "Send to Repeater"). */
function sendToRepeater(text, ending) {
  repRequest.value = text;
  repEnding.value = ending;
  repRequest.dispatchEvent(new Event('input'));
  repEnding.dispatchEvent(new Event('change'));
  showTool('repeater');
  repRequest.focus();
}

// ---- Intruder ----

const intTemplate = document.getElementById('intTemplate');
const intAddMarkBtn = document.getElementById('intAddMarkBtn');
const intClearMarksBtn = document.getElementById('intClearMarksBtn');
const intPositions = document.getElementById('intPositions');
const intAttack = document.getElementById('intAttack');
const intEnding = document.getElementById('intEnding');
const intPayloadType = document.getElementById('intPayloadType');
const intListBox = document.getElementById('intListBox');
const intList = document.getElementById('intList');
const intNumbersBox = document.getElementById('intNumbersBox');
const intFrom = document.getElementById('intFrom');
const intTo = document.getElementById('intTo');
const intStep = document.getElementById('intStep');
const intFormat = document.getElementById('intFormat');
const intPad = document.getElementById('intPad');
const intDelay = document.getElementById('intDelay');
const intTimeout = document.getElementById('intTimeout');
const intQuiet = document.getElementById('intQuiet');
const intMatch = document.getElementById('intMatch');
const intStopOnMatch = document.getElementById('intStopOnMatch');
const intStartBtn = document.getElementById('intStartBtn');
const intProgress = document.getElementById('intProgress');
const intCopyBtn = document.getElementById('intCopyBtn');
const intResultsEl = document.getElementById('intResults');
const intDetail = document.getElementById('intDetail');
const intDetailTitle = document.getElementById('intDetailTitle');
const intDetailRequest = document.getElementById('intDetailRequest');
const intDetailReply = document.getElementById('intDetailReply');
const intToRepeaterBtn = document.getElementById('intToRepeaterBtn');

const intruder = {
  running: false,
  stopRequested: false,
  /** Rows of the last attack: { n, position, payload, text, ending, request, reply, totalMs, matched, error, row }. */
  results: [],
  lengthCounts: new Map(),
  commonLength: null,
  selected: null,
};

/**
 * Splits a template at its § markers: `parts` alternates fixed text and positions, starting and
 * ending with fixed text; `defaults` holds the text inside each pair. Null if a § is unpaired.
 */
function parseTemplate(template) {
  const pieces = template.split(MARK);
  if (pieces.length % 2 === 0) return null;
  return { parts: pieces, defaults: pieces.filter((_, i) => i % 2 === 1) };
}

function updatePositionsLabel() {
  const parsed = parseTemplate(intTemplate.value);
  if (!parsed) intPositions.textContent = 'Unpaired § marker';
  else intPositions.textContent = `${parsed.defaults.length} position${parsed.defaults.length === 1 ? '' : 's'}`;
}

intTemplate.addEventListener('input', updatePositionsLabel);
intAddMarkBtn.addEventListener('click', () => {
  const { selectionStart: start, selectionEnd: end, value } = intTemplate;
  intTemplate.value = `${value.slice(0, start)}${MARK}${value.slice(start, end)}${MARK}${value.slice(end)}`;
  intTemplate.focus();
  intTemplate.setSelectionRange(start + 1, end + 1);
  intTemplate.dispatchEvent(new Event('input'));
});
intClearMarksBtn.addEventListener('click', () => {
  intTemplate.value = intTemplate.value.split(MARK).join('');
  intTemplate.dispatchEvent(new Event('input'));
});

function showPayloadType() {
  const numbers = intPayloadType.value === 'numbers';
  intListBox.hidden = numbers;
  intNumbersBox.hidden = !numbers;
}
intPayloadType.addEventListener('change', showPayloadType);

/** The payloads to try, or throws with a message for the user. */
function buildPayloads() {
  if (intPayloadType.value === 'list') {
    const lines = intList.value.split(/\r?\n/);
    if (lines.length > 1 && lines.at(-1) === '') lines.pop(); // a trailing newline is not a payload
    if (lines.length === 1 && lines[0] === '') throw new Error('Add payloads: one per line.');
    return lines;
  }
  const from = Number(intFrom.value);
  const to = Number(intTo.value);
  const step = Math.abs(Number(intStep.value)) || 1;
  if (![from, to].every(Number.isInteger)) throw new Error('From and To must be whole numbers.');
  const count = Math.floor(Math.abs(to - from) / step) + 1;
  if (count > MAX_REQUESTS) throw new Error(`That range has ${count} numbers; the limit is ${MAX_REQUESTS}.`);
  const pad = clampInt(intPad.value, 0, 32, 0);
  const hex = intFormat.value === 'hex';
  const dir = to >= from ? 1 : -1;
  const payloads = [];
  for (let i = 0, value = from; i < count; i++, value += dir * step) {
    const digits = Math.abs(value).toString(hex ? 16 : 10).padStart(pad, '0');
    payloads.push(`${value < 0 ? '-' : ''}${digits}`);
  }
  return payloads;
}

/** Every request of the attack: { position (1-based, or 'all'), payload, text }. */
function buildRequests(parsed, payloads) {
  const { parts, defaults } = parsed;
  const fill = (values) => parts.map((part, i) => (i % 2 === 0 ? part : values[(i - 1) / 2])).join('');
  const requests = [];
  if (intAttack.value === 'ram') {
    for (const payload of payloads) requests.push({ position: 'all', payload, text: fill(defaults.map(() => payload)) });
  } else {
    defaults.forEach((_, p) => {
      for (const payload of payloads) {
        const values = defaults.slice();
        values[p] = payload;
        requests.push({ position: p + 1, payload, text: fill(values) });
      }
    });
  }
  return requests;
}

function clearResults() {
  intruder.results = [];
  intruder.lengthCounts = new Map();
  intruder.commonLength = null;
  intruder.selected = null;
  intResultsEl.replaceChildren();
  intDetail.hidden = true;
}

/** Marks rows whose reply length differs from the most common one (often the interesting ones). */
function noteLength(result) {
  const len = result.reply.length;
  intruder.lengthCounts.set(len, (intruder.lengthCounts.get(len) || 0) + 1);
  let common = intruder.commonLength;
  if (common === null || intruder.lengthCounts.get(len) > intruder.lengthCounts.get(common)) common = len;
  if (common !== intruder.commonLength) {
    intruder.commonLength = common;
    for (const r of intruder.results) r.row.classList.toggle('odd', r.reply.length !== common);
  } else {
    result.row.classList.toggle('odd', len !== common);
  }
}

function addResultRow(result) {
  const row = document.createElement('tr');
  const cells = [
    String(result.n),
    String(result.position),
    oneLine(new TextEncoder().encode(result.payload), 80),
    result.error ? '—' : String(result.reply.length),
    result.error ? '—' : String(result.totalMs),
    result.matched ? '✓' : '',
    result.error ? result.error : oneLine(result.reply),
  ];
  for (const text of cells) {
    const td = document.createElement('td');
    td.textContent = text;
    td.title = text;
    row.append(td);
  }
  row.classList.toggle('matched', result.matched);
  row.classList.toggle('failed', Boolean(result.error));
  row.addEventListener('click', () => selectResult(result));
  result.row = row;
  intResultsEl.append(row);
  if (!result.error) noteLength(result);
  // Follow new rows unless the user scrolled up to look at earlier ones
  const wrap = intResultsEl.closest('.results-wrap');
  if (wrap.scrollHeight - wrap.scrollTop - wrap.clientHeight < 60) wrap.scrollTop = wrap.scrollHeight;
}

function selectResult(result) {
  if (intruder.selected) intruder.selected.row.classList.remove('active');
  intruder.selected = result;
  result.row.classList.add('active');
  intDetail.hidden = false;
  intDetailTitle.textContent = `Request #${result.n}`;
  renderText(intDetailRequest, result.request);
  if (result.error) showMessage(intDetailReply, result.error);
  else if (result.reply.length === 0) showMessage(intDetailReply, '(no reply)');
  else renderText(intDetailReply, result.reply);
}

intToRepeaterBtn.addEventListener('click', () => {
  if (intruder.selected) sendToRepeater(intruder.selected.text, intruder.selected.ending);
});

intCopyBtn.addEventListener('click', async () => {
  if (intruder.results.length === 0) {
    showToast('No results to copy');
    return;
  }
  const quote = (v) => `"${String(v).replace(/"/g, '""')}"`;
  const lines = [['n', 'position', 'payload', 'length', 'ms', 'matched', 'reply'].join(',')];
  for (const r of intruder.results) {
    lines.push([r.n, r.position, quote(r.payload), r.error ? '' : r.reply.length, r.error ? '' : r.totalMs, r.matched ? 1 : 0,
      quote(r.error || oneLine(r.reply, 2000))].join(','));
  }
  await window.uartAPI.copyText(lines.join('\n'));
  showToast(`Copied ${intruder.results.length} rows`);
});

async function startAttack() {
  const parsed = parseTemplate(intTemplate.value);
  const fail = (message) => {
    intProgress.textContent = message;
    logToScreen('ERROR', `Intruder: ${message}`);
  };
  if (!parsed) return fail('A § marker has no partner. Mark each position as §default§.');
  if (parsed.defaults.length === 0) return fail('Mark at least one position with §…§ (select text, then Add §).');
  let payloads;
  try {
    payloads = buildPayloads();
  } catch (err) {
    return fail(err.message);
  }
  const requests = buildRequests(parsed, payloads);
  if (requests.length > MAX_REQUESTS) return fail(`That is ${requests.length} requests; the limit is ${MAX_REQUESTS}.`);

  const ending = intEnding.value;
  const delayMs = clampInt(intDelay.value, 0, 600000, 100);
  const timeoutMs = clampInt(intTimeout.value, 50, 60000, 1000);
  const quietMs = clampInt(intQuiet.value, 10, 10000, 200);
  const match = intMatch.value;
  const matchBytes = match ? parseEscapes(match) : null;
  const matchText = matchBytes ? new TextDecoder('utf-8').decode(matchBytes) : '';

  clearResults();
  intruder.running = true;
  intruder.stopRequested = false;
  state.toolBusy = 'Intruder';
  updateControls();
  const positions = parsed.defaults.length;
  logToScreen('INFO', `Intruder: ${requests.length} request${requests.length === 1 ? '' : 's'} (${intAttack.value === 'ram' ? 'battering ram' : 'sniper'}, ${payloads.length} payload${payloads.length === 1 ? '' : 's'}, ${positions} position${positions === 1 ? '' : 's'}).`);

  let outcome = 'done';
  let matchedAt = null;
  try {
    for (let i = 0; i < requests.length; i++) {
      if (intruder.stopRequested) {
        outcome = 'stopped';
        break;
      }
      if (!state.connectedPath) {
        outcome = 'disconnected';
        break;
      }
      const { position, payload, text } = requests[i];
      const request = buildRequest(text, ending);
      intProgress.textContent = `${i + 1} / ${requests.length}`;
      monitor.log('SENT', text, [LINE_ENDING_LABELS[ending], `intruder ${i + 1}/${requests.length}`].filter(Boolean).join(' · '));
      const result = { n: i + 1, position, payload, text, ending, request, reply: new Uint8Array(), totalMs: 0, matched: false, error: null };
      try {
        Object.assign(result, await exchange(request, timeoutMs, quietMs, 'Intruder'));
        result.matched = Boolean(matchText) && new TextDecoder('utf-8').decode(result.reply).includes(matchText);
      } catch (err) {
        result.error = cleanIpcError(err);
      }
      intruder.results.push(result);
      addResultRow(result);
      if (result.error) {
        outcome = `failed: ${result.error}`;
        break;
      }
      if (result.matched && intStopOnMatch.checked) {
        outcome = 'matched';
        matchedAt = result;
        break;
      }
      if (i < requests.length - 1 && delayMs > 0) await sleep(delayMs);
    }
  } finally {
    intruder.running = false;
    state.toolBusy = null;
    updateControls();
  }

  const sent = intruder.results.length;
  const matches = intruder.results.filter((r) => r.matched).length;
  const summary = `${sent} of ${requests.length} sent${match ? ` · ${matches} matched` : ''}`;
  if (outcome === 'matched') {
    intProgress.textContent = `Stopped on a match at #${matchedAt.n} · ${summary}`;
    selectResult(matchedAt);
  } else if (outcome === 'done') {
    intProgress.textContent = `Finished · ${summary}`;
  } else if (outcome === 'stopped') {
    intProgress.textContent = `Stopped · ${summary}`;
  } else if (outcome === 'disconnected') {
    intProgress.textContent = `Disconnected · ${summary}`;
  } else {
    intProgress.textContent = `Stopped: ${outcome.replace(/^failed: /, '')} · ${summary}`;
  }
  logToScreen(outcome.startsWith('failed') ? 'ERROR' : 'STATUS', `Intruder: ${intProgress.textContent}`);
}

intStartBtn.addEventListener('click', () => {
  if (intruder.running) {
    intruder.stopRequested = true;
    intStartBtn.textContent = 'Stopping…';
    intStartBtn.disabled = true;
  } else {
    startAttack();
  }
});

// ---- Enabled state (called from updateControls) ----

function updateToolControls() {
  const connected = Boolean(state.connectedPath) && !state.connecting && !state.disconnecting;
  const otherBusy = state.probing || state.detectingBaud || state.detectingFraming;
  const notConnected = 'Connect first: the tools talk to the connected device.';

  let repReason = null;
  if (!connected) repReason = notConnected;
  else if (state.toolBusy) repReason = `${state.toolBusy} is using the port.`;
  else if (otherBusy) repReason = 'Busy…';
  setEnabled(repSendBtn, repReason, 'Send the request and wait for the reply (Ctrl+Enter)');
  repSendBtn.textContent = state.toolBusy === 'Repeater' ? 'Waiting…' : 'Send';

  if (intruder.running) {
    if (!intruder.stopRequested) {
      setEnabled(intStartBtn, null, 'Stop after the current request');
      intStartBtn.textContent = 'Stop';
    }
  } else {
    let intReason = null;
    if (!connected) intReason = notConnected;
    else if (state.toolBusy) intReason = `${state.toolBusy} is using the port.`;
    else if (otherBusy) intReason = 'Busy…';
    setEnabled(intStartBtn, intReason, 'Send the template once per payload and position');
    intStartBtn.textContent = 'Start attack';
  }
  intStartBtn.classList.toggle('btn-primary', !intruder.running);
  intStartBtn.classList.toggle('btn-ghost', intruder.running);
}

// ---- Start ----

showPayloadType();
updatePositionsLabel();
renderRepeaterHistory();
updateToolControls();
