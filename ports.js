/**
 * Serial port detection for the "Detect" button (main process only).
 *
 * Combines uart.js `listPorts()` (real hardware: USB adapters, COM ports, ...) with,
 * on Linux, pseudo-terminals from /dev/pts so virtual ports created by `socat` show up too.
 * Entries that cannot be a usable serial port are filtered out and counted instead.
 */

const fs = require('fs');
const path = require('path');

/**
 * Linux registers a fixed number of /dev/ttyS* nodes whether or not a UART exists
 * behind them; the kernel reports type 0 (PORT_UNKNOWN) for the empty ones.
 */
function isPlaceholderTtyS(portPath) {
  if (process.platform !== 'linux') return false;
  const name = path.basename(portPath);
  if (!/^ttyS\d+$/.test(name)) return false;
  try {
    return fs.readFileSync(`/sys/class/tty/${name}/type`, 'utf8').trim() === '0';
  } catch {
    return false; // cannot tell: keep it
  }
}

/**
 * Returns the set of /dev/pts numbers that are some process's controlling terminal,
 * i.e. terminal windows / SSH sessions rather than socat-style virtual serial ports.
 */
function controllingPtsNumbers() {
  const result = new Set();
  let pids = [];
  try {
    pids = fs.readdirSync('/proc').filter((d) => /^\d+$/.test(d));
  } catch {
    return result;
  }
  for (const pid of pids) {
    let stat;
    try {
      stat = fs.readFileSync(`/proc/${pid}/stat`, 'utf8');
    } catch {
      continue; // process exited
    }
    // Fields after the command name, which is wrapped in parentheses and may contain spaces
    const fields = stat.slice(stat.lastIndexOf(')') + 2).split(' ');
    const ttyNr = parseInt(fields[4], 10); // field 7 of /proc/<pid>/stat
    if (!ttyNr) continue;
    const major = (ttyNr >> 8) & 0xfff;
    const minor = (ttyNr & 0xff) | ((ttyNr >> 12) & 0xfff00);
    if (major >= 136 && major <= 143) {
      result.add((major - 136) * 256 + minor); // Unix98 pty slaves
    }
  }
  return result;
}

/** Lists /dev/pts entries that are not terminal sessions. Linux only. */
function listVirtualPorts() {
  if (process.platform !== 'linux') return { ports: [], hiddenTerminals: 0 };
  let names;
  try {
    names = fs.readdirSync('/dev/pts').filter((n) => /^\d+$/.test(n));
  } catch {
    return { ports: [], hiddenTerminals: 0 };
  }
  const terminals = controllingPtsNumbers();
  const ports = [];
  let hiddenTerminals = 0;
  for (const n of names) {
    if (terminals.has(Number(n))) {
      hiddenTerminals++;
    } else {
      ports.push({ path: `/dev/pts/${n}`, group: 'virtual', detail: 'Pseudo-terminal (e.g. socat)' });
    }
  }
  return { ports, hiddenTerminals };
}

/** Builds a short human-readable description from serialport metadata. */
function describeHardware(p) {
  const parts = [];
  if (p.manufacturer) parts.push(p.manufacturer);
  if (p.vendorId && p.productId) parts.push(`${p.vendorId}:${p.productId}`);
  if (p.serialNumber) parts.push(`S/N ${p.serialNumber}`);
  return parts.join(' · ') || 'Serial port';
}

const byPath = (a, b) => a.path.localeCompare(b.path, undefined, { numeric: true });

/**
 * Detects candidate serial ports.
 *
 * @param listPorts - uart.js `listPorts` function.
 * @returns `{ ports, hidden }` where each port is `{ path, group: 'hardware' | 'virtual', detail }`
 *   (USB/identified devices first) and `hidden` counts filtered-out entries.
 */
async function detectPorts(listPorts) {
  const raw = await listPorts();

  let placeholders = 0;
  const hardware = [];
  for (const p of raw) {
    if (isPlaceholderTtyS(p.path)) {
      placeholders++;
      continue;
    }
    hardware.push({ path: p.path, group: 'hardware', detail: describeHardware(p), identified: Boolean(p.vendorId) });
  }
  // Identified (USB) devices first, then the rest, each in natural path order
  hardware.sort((a, b) => Number(b.identified) - Number(a.identified) || byPath(a, b));

  const virtual = listVirtualPorts();
  virtual.ports.sort(byPath);

  return {
    ports: [...hardware.map(({ identified, ...p }) => p), ...virtual.ports],
    hidden: { placeholders, terminals: virtual.hiddenTerminals },
  };
}

module.exports = { detectPorts };
