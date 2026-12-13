/**
 * Monitor: renders the session (received bytes plus app log entries) as text or as a hex dump.
 *
 * Every event is kept (up to a byte/entry budget), so switching between views re-renders the
 * whole session. Received data is streamed: the last line (text) or row (hex) stays open and
 * grows, so prompts without a trailing newline (e.g. "login: ") appear immediately.
 *
 * Loaded as a plain script before renderer.js; exposes `Monitor` on window.
 */
(function () {
  /** Oldest events are dropped beyond these budgets. */
  const MAX_EVENT_BYTES = 2 * 1024 * 1024;
  const MAX_EVENTS = 20000;
  /** Hex rows use 16 bytes when they fit the monitor's width, otherwise 8. */
  const HEX_ROW_SIZES = [16, 8];

  /** A complete or still-incomplete ANSI escape sequence (CSI like ESC[0;32m, or a lone ESC). */
  const ANSI_CSI = /\x1b\[[0-9;?]*[ -/]*[@-~]/g;
  const ANSI_INCOMPLETE_TAIL = /\x1b(\[[0-9;?]*[ -/]*)?$/;

  const timeLabel = (t) => new Date(t).toLocaleTimeString([], { hour12: false });

  /** Shows control characters as visible symbols (U+2400 block); keeps tabs. */
  function visibleControls(s) {
    return s.replace(/[\x00-\x08\x0b-\x1f\x7f]/g, (c) => (c === '\x7f' ? '␡' : String.fromCharCode(0x2400 + c.charCodeAt(0))));
  }

  const hex2 = (b) => b.toString(16).padStart(2, '0').toUpperCase();
  const asciiOf = (b) => (b >= 0x20 && b <= 0x7e ? String.fromCharCode(b) : '.');

  class Monitor {
    /**
     * @param {HTMLElement} container - scrollable element that receives the lines.
     * @param {{ maxLines?: number, onChange?: () => void, onNewDataHidden?: () => void }} options
     *   onChange: called after the content changes (e.g. to update a line count).
     *   onNewDataHidden: called when content is added while the view is not following the bottom.
     */
    constructor(container, options = {}) {
      this.el = container;
      this.maxLines = options.maxLines ?? 5000;
      this.onChange = options.onChange ?? (() => {});
      this.onNewDataHidden = options.onNewDataHidden ?? (() => {});
      this.mode = 'text';
      /** When false, never scroll automatically. */
      this.autoScroll = true;
      this.events = [];
      this.eventBytes = 0;
      this.hexRowSize = 16;
      /** When true, a CR on its own also ends a line (for devices that end lines with CR only). */
      this.crBreaks = false;
      this.resetView();

      // Re-flow hex rows when the monitor is resized across the 16/8-byte threshold
      new ResizeObserver(() => {
        if (this.mode === 'hex' && this.fitHexRowSize() !== this.hexRowSize) this.rerender();
      }).observe(this.el);
    }

    /** Largest hex row size whose line ("time tag hex  |ascii|") fits without horizontal scrolling. */
    fitHexRowSize() {
      const probe = document.createElement('span');
      probe.className = 'msg';
      probe.style.cssText = 'position:absolute;visibility:hidden;white-space:pre';
      probe.textContent = '0'.repeat(100);
      const line = document.createElement('div');
      line.className = 'line';
      line.append(probe);
      this.el.appendChild(line);
      const charWidth = probe.getBoundingClientRect().width / 100;
      line.remove();
      if (!charWidth) return 16;
      const style = getComputedStyle(this.el);
      const usable = this.el.clientWidth - parseFloat(style.paddingLeft) - parseFloat(style.paddingRight);
      // time (8ch) + tag (52px) + gaps (2 x 10px) are fixed; the message needs 4n + 3 characters
      const fixed = 8 * charWidth + 52 + 20;
      return HEX_ROW_SIZES.find((n) => fixed + (4 * n + 3) * charWidth <= usable) ?? HEX_ROW_SIZES.at(-1);
    }

    // ---- Public API ----

    /**
     * Adds an app message (INFO, STATUS, ERROR, SENT, ...). An optional `suffix` (e.g. a line-ending
     * marker) is shown dimmed after the message and is not part of a text selection.
     */
    log(tag, message, suffix = '') {
      this.push({ kind: 'log', tag, message, suffix, time: Date.now() });
    }

    /** Adds received bytes. */
    data(bytes) {
      if (!bytes || bytes.length === 0) return;
      this.push({ kind: 'data', bytes, time: Date.now() });
    }

    /** Switches between 'text' and 'hex' and re-renders the whole session. */
    setMode(mode) {
      if (mode === this.mode) return;
      this.mode = mode;
      this.rerender();
    }

    /**
     * Makes a lone CR end a line too (true) or be ignored (false). Turning it on re-renders, so
     * text already received from a CR-only device is split into lines.
     */
    setCrBreaks(on) {
      if (on === this.crBreaks) return;
      this.crBreaks = on;
      if (on) this.rerender();
    }

    clear() {
      this.events = [];
      this.eventBytes = 0;
      this.rerender();
    }

    get lineCount() {
      return this.el.querySelectorAll('.line').length;
    }

    /** True if the view is scrolled to (or near) the bottom. */
    isAtBottom() {
      return this.el.scrollHeight - this.el.scrollTop - this.el.clientHeight < 24;
    }

    scrollToBottom() {
      this.el.scrollTop = this.el.scrollHeight;
    }

    /** The rendered lines as plain text ("HH:MM:SS TAG message"), e.g. for copying or saving. */
    toText() {
      return [...this.el.querySelectorAll('.line')]
        .map((line) => {
          const time = line.querySelector('.time').textContent;
          const tag = line.querySelector('.tag').textContent;
          const msg = line.querySelector('.msg').textContent;
          const suffix = line.querySelector('.ending')?.textContent;
          return `${time} ${tag.padEnd(6)} ${msg}${suffix ? ` [${suffix}]` : ''}`;
        })
        .join('\n');
    }

    // ---- Event storage ----

    push(event) {
      this.events.push(event);
      this.eventBytes += event.kind === 'data' ? event.bytes.length : event.message.length;
      while (this.events.length > MAX_EVENTS || this.eventBytes > MAX_EVENT_BYTES) {
        const old = this.events.shift();
        this.eventBytes -= old.kind === 'data' ? old.bytes.length : old.message.length;
      }
      const follow = this.autoScroll && this.isAtBottom();
      this.render(event);
      this.trimLines();
      if (follow) this.scrollToBottom();
      else this.onNewDataHidden();
      this.onChange();
    }

    // ---- Rendering ----

    resetView() {
      this.el.replaceChildren();
      this.openLine = null; // the line/row still receiving data
      this.decoder = new TextDecoder('utf-8');
      this.carry = ''; // incomplete escape sequence held back until the next chunk
      this.endedWithCR = false; // the last text chunk ended in CR (its LF may come in the next one)
      this.hexRow = []; // bytes of the open hex row
    }

    rerender() {
      this.resetView();
      if (this.mode === 'hex') this.hexRowSize = this.fitHexRowSize();
      for (const event of this.events) this.render(event);
      this.trimLines();
      this.showEmptyHint();
      this.scrollToBottom();
      this.onChange();
    }

    showEmptyHint() {
      if (this.events.length === 0) {
        const empty = document.createElement('div');
        empty.className = 'empty';
        empty.textContent = 'Incoming data will appear here…';
        this.el.appendChild(empty);
      }
    }

    render(event) {
      const empty = this.el.querySelector('.empty');
      if (empty) empty.remove();
      if (event.kind === 'log') {
        this.closeOpenLine();
        const { msg } = this.appendLine(event.tag, event.message, event.time);
        if (event.suffix) {
          const suffix = document.createElement('span');
          suffix.className = 'ending';
          suffix.textContent = event.suffix;
          msg.after(suffix);
        }
      } else if (this.mode === 'hex') {
        this.renderHex(event);
      } else {
        this.renderText(event);
      }
    }

    renderText(event) {
      let text = this.carry + this.decoder.decode(event.bytes, { stream: true });
      // Hold back an escape sequence split across chunks
      const tail = text.match(ANSI_INCOMPLETE_TAIL);
      this.carry = tail ? tail[0] : '';
      if (tail) text = text.slice(0, -tail[0].length);
      text = text.replace(ANSI_CSI, '');

      if (this.crBreaks) {
        // CR+LF split across chunks: the CR already ended the line, so skip the LF
        if (this.endedWithCR && text.startsWith('\n')) {
          text = text.slice(1);
          this.endedWithCR = false;
        }
        if (text) this.endedWithCR = text.endsWith('\r');
        text = text.replace(/\r\n?/g, '\n');
      }

      const parts = text.split('\n');
      parts.forEach((part, i) => {
        const isLast = i === parts.length - 1;
        const clean = visibleControls(part.replace(/\r/g, ''));
        if (clean || !isLast) {
          if (!this.openLine) this.openLine = this.appendLine('DATA', '', event.time);
          this.openLine.msg.textContent += clean;
        }
        if (!isLast) this.openLine = null; // newline: the line is complete
      });
    }

    renderHex(event) {
      for (const byte of event.bytes) {
        if (!this.openLine) {
          this.openLine = this.appendLine('DATA', '', event.time);
          this.hexRow = [];
        }
        this.hexRow.push(byte);
        this.openLine.msg.textContent = this.hexRowText(this.hexRow);
        if (this.hexRow.length === this.hexRowSize) this.openLine = null;
      }
    }

    hexRowText(row) {
      const hex = row.map(hex2).join(' ').padEnd(this.hexRowSize * 3 - 1, ' ');
      return `${hex}  |${row.map(asciiOf).join('')}|`;
    }

    closeOpenLine() {
      this.openLine = null;
    }

    appendLine(tag, message, time) {
      const line = document.createElement('div');
      line.className = `line ${tag.toLowerCase()}${this.mode === 'hex' && tag === 'DATA' ? ' hex' : ''}`;
      const timeEl = document.createElement('span');
      timeEl.className = 'time';
      timeEl.textContent = timeLabel(time);
      const tagEl = document.createElement('span');
      tagEl.className = 'tag';
      tagEl.textContent = tag;
      const msg = document.createElement('span');
      msg.className = 'msg';
      msg.textContent = message;
      line.append(timeEl, tagEl, msg);
      this.el.appendChild(line);
      return { line, msg };
    }

    trimLines() {
      let excess = this.el.childElementCount - this.maxLines;
      while (excess-- > 0) {
        const first = this.el.firstElementChild;
        if (this.openLine && this.openLine.line === first) this.openLine = null;
        first.remove();
      }
    }
  }

  window.Monitor = Monitor;
})();
