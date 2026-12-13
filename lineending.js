/**
 * LineEndingDetector: works out which line ending a device sends (CR+LF, LF or CR) by counting
 * the line breaks in the bytes it receives. A CR+LF pair split across two chunks is counted once.
 *
 * Loaded as a plain script before renderer.js; exposes `LineEndingDetector` on window.
 */
(function () {
  const CR = 0x0d;
  const LF = 0x0a;

  class LineEndingDetector {
    /**
     * @param {{ minBreaks?: number, minShare?: number, minTextShare?: number }} options
     *   minBreaks: line breaks to see before deciding.
     *   minShare: share of those breaks the winning ending must have.
     *   minTextShare: share of bytes that must be text; binary data gives no verdict.
     */
    constructor(options = {}) {
      this.minBreaks = options.minBreaks ?? 5;
      this.minShare = options.minShare ?? 0.8;
      this.minTextShare = options.minTextShare ?? 0.8;
      this.reset();
    }

    reset() {
      this.counts = { crlf: 0, lf: 0, cr: 0 };
      this.pendingCR = false; // last byte seen was CR: its meaning depends on the next byte
      this.bytes = 0;
      this.textBytes = 0;
    }

    get breaks() {
      return this.counts.crlf + this.counts.lf + this.counts.cr;
    }

    /** Counts the line breaks in a chunk of received bytes. */
    add(bytes) {
      for (const b of bytes) {
        this.bytes++;
        if ((b >= 0x20 && b < 0x7f) || b === 0x09 || b === CR || b === LF || b >= 0x80) this.textBytes++;
        if (this.pendingCR) {
          this.pendingCR = false;
          if (b === LF) {
            this.counts.crlf++;
            continue;
          }
          this.counts.cr++;
        }
        if (b === CR) this.pendingCR = true;
        else if (b === LF) this.counts.lf++;
      }
    }

    /**
     * The ending the device uses ('crlf' | 'lf' | 'cr'), or null while there is too little data,
     * the data looks binary, or the endings are mixed.
     */
    result() {
      const total = this.breaks;
      if (total < this.minBreaks) return null;
      if (this.textBytes / this.bytes < this.minTextShare) return null;
      const [ending, count] = Object.entries(this.counts).sort((a, b) => b[1] - a[1])[0];
      return count / total >= this.minShare ? ending : null;
    }
  }

  window.LineEndingDetector = LineEndingDetector;
})();
