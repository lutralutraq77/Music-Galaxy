/* Runs beside the page: hands on what the microphone hears, one channel at 16,000 samples a second, in pieces of a twentieth
   of a second. Speech models want exactly that. */
'use strict';
class Hear extends AudioWorkletProcessor {
  constructor() { super(); this.piece = new Int16Array(800); this.full = 0; this.sum = 0; this.count = 0; this.due = 0; }
  process([input]) {
    if (!input.length) return true;
    for (let i = 0; i < input[0].length; i++) {
      let v = 0; for (const channel of input) v += channel[i];
      this.sum += v / input.length; this.count++; this.due += 16000;
      if (this.due < sampleRate) continue;
      /* the middle of all the samples that one stands for. A headset may have fewer than 16,000: then one is used more than once */
      const middle = Math.max(-1, Math.min(1, this.sum / this.count)) * 32767; this.sum = this.count = 0;
      for (; this.due >= sampleRate; this.due -= sampleRate) {
        this.piece[this.full++] = middle;
        if (this.full === this.piece.length) { this.port.postMessage(this.piece.slice()); this.full = 0; }
      }
    }
    return true;
  }
}
registerProcessor('hear', Hear);
