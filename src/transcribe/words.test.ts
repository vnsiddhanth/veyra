import { describe, expect, it } from 'vitest';
import { cleanWords, quietCuts, wavToFloat32, wordsToCues, wrapLines, type Word } from './words';

function wav(samples: number[], sampleRate = 16000, channels = 1): ArrayBuffer {
  const data = samples.length * 2;
  const b = new ArrayBuffer(44 + data);
  const v = new DataView(b);
  const s = (o: number, t: string) => [...t].forEach((c, i) => v.setUint8(o + i, c.charCodeAt(0)));
  s(0, 'RIFF');
  v.setUint32(4, 36 + data, true);
  s(8, 'WAVE');
  s(12, 'fmt ');
  v.setUint32(16, 16, true);
  v.setUint16(20, 1, true);
  v.setUint16(22, channels, true);
  v.setUint32(24, sampleRate, true);
  v.setUint32(28, sampleRate * channels * 2, true);
  v.setUint16(32, channels * 2, true);
  v.setUint16(34, 16, true);
  s(36, 'data');
  v.setUint32(40, data, true);
  samples.forEach((x, i) => v.setInt16(44 + i * 2, x, true));
  return b;
}

describe('wavToFloat32', () => {
  it('reads mono 16-bit samples as floats', () => {
    const r = wavToFloat32(wav([0, 16384, -32768]));
    expect(r.sampleRate).toBe(16000);
    expect([...r.samples]).toEqual([0, 0.5, -1]);
  });
  it('averages stereo channels', () => {
    expect([...wavToFloat32(wav([16384, 0, -16384, -16384], 8000, 2)).samples]).toEqual([0.25, -0.5]);
  });
  it('rejects other files', () => expect(() => wavToFloat32(new ArrayBuffer(44))).toThrow(/Not a WAV/));
});

describe('quietCuts', () => {
  it('keeps short audio whole', () => expect(quietCuts(new Float32Array(1600), 16000)).toEqual([[0, 1600]]));
  it('cuts long audio at the quiet moment, and covers every sample once', () => {
    const sr = 100;
    const a = new Float32Array(sr * 70).fill(0.5);
    // A silent stretch at 25 s.
    a.fill(0, 25 * sr, 25 * sr + 20);
    const cuts = quietCuts(a, sr, 28, 6);
    expect(cuts[0]![1]).toBeGreaterThanOrEqual(25 * sr);
    expect(cuts[0]![1]).toBeLessThanOrEqual(25 * sr + 20);
    for (let i = 1; i < cuts.length; i++) expect(cuts[i]![0]).toBe(cuts[i - 1]![1]);
    expect(cuts.at(-1)![1]).toBe(a.length);
    expect(cuts.every(([s, e]) => e - s <= 28 * sr)).toBe(true);
  });
});

describe('cleanWords', () => {
  it('drops non-speech tags, trims and orders times', () => {
    expect(
      cleanWords([
        { text: ' [Music]', start: 0, end: 1 },
        { text: ' Hello', start: 1, end: 1.4 },
        { text: ' there', start: 1.2, end: 1.2 },
        { text: '  ', start: 2, end: 2.1 },
      ]),
    ).toEqual([
      { text: 'Hello', start: 1, end: 1.4 },
      { text: 'there', start: 1.2, end: 1.25 },
    ]);
  });
});

const w = (text: string, start: number, end: number): Word => ({ text, start, end });

describe('wordsToCues', () => {
  it('breaks at pauses and sentence ends, and wraps long lines', () => {
    const cues = wordsToCues([
      w('Welcome', 0, 0.4),
      w('to', 0.4, 0.5),
      w('the', 0.5, 0.6),
      w('show,', 0.6, 0.9),
      w('everyone.', 0.9, 1.4),
      w('Today', 3, 3.3),
      w('we', 3.3, 3.4),
      w('cook', 3.4, 3.7),
    ]);
    expect(cues).toEqual([
      { start: 0, end: 1.4, text: 'Welcome to the show, everyone.' },
      { start: 3, end: 3.7, text: 'Today we cook' },
    ]);
  });
  it('never makes a cue longer than six seconds or two lines', () => {
    const words = Array.from({ length: 60 }, (_, i) => w(`word${i}`, i * 0.3, i * 0.3 + 0.25));
    const cues = wordsToCues(words);
    for (const c of cues) {
      expect(c.end - c.start).toBeLessThanOrEqual(6);
      expect(c.text.split('\n').length).toBeLessThanOrEqual(2);
      for (const line of c.text.split('\n')) expect(line.length).toBeLessThanOrEqual(42);
    }
    expect(cues.map((c) => c.text.replace('\n', ' ')).join(' ')).toBe(words.map((x) => x.text).join(' '));
  });
  it('keeps cues from overlapping', () => {
    const cues = wordsToCues([w('a.', 0, 2), w('b', 1.5, 2.5)], { lineChars: 1, lines: 1, maxSeconds: 6, pauseSeconds: 5 });
    expect(cues[0]!.end).toBeLessThanOrEqual(cues[1]!.start);
  });
});

describe('wrapLines', () => {
  it('splits into two even lines', () => expect(wrapLines('one two three four five six seven eight nine ten eleven', 42, 2)).toBe('one two three four five six\nseven eight nine ten eleven'));
  it('leaves short text alone', () => expect(wrapLines('short', 42, 2)).toBe('short'));
});
