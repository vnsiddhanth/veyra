/**
 * Pure helpers for on-device speech-to-text: reading the 16 kHz audio, cutting it into windows at
 * quiet moments, and turning timed words into readable subtitle cues. No browser APIs, so all of it
 * is unit-tested.
 */
import type { SubtitleCue } from '@/media-engine/subtitles/parse';

export interface Word {
  text: string;
  /** Seconds from the start of the file. */
  start: number;
  end: number;
}

/** Read a 16-bit PCM WAV into one channel of floats (channels are averaged). */
export function wavToFloat32(buf: ArrayBuffer): { samples: Float32Array; sampleRate: number } {
  const v = new DataView(buf);
  const tag = (o: number) => String.fromCharCode(v.getUint8(o), v.getUint8(o + 1), v.getUint8(o + 2), v.getUint8(o + 3));
  if (tag(0) !== 'RIFF' || tag(8) !== 'WAVE') throw new Error('Not a WAV file.');
  let p = 12;
  let channels = 1;
  let sampleRate = 16000;
  let bits = 16;
  let format = 1;
  while (p + 8 <= v.byteLength) {
    const id = tag(p);
    const size = v.getUint32(p + 4, true);
    const body = p + 8;
    if (id === 'fmt ') {
      format = v.getUint16(body, true);
      channels = v.getUint16(body + 2, true);
      sampleRate = v.getUint32(body + 4, true);
      bits = v.getUint16(body + 14, true);
    } else if (id === 'data') {
      if (format !== 1 || bits !== 16) throw new Error('Only 16-bit PCM WAV is supported.');
      const len = Math.min(size, v.byteLength - body);
      const frames = Math.floor(len / (2 * channels));
      const out = new Float32Array(frames);
      for (let i = 0; i < frames; i++) {
        let s = 0;
        for (let c = 0; c < channels; c++) s += v.getInt16(body + (i * channels + c) * 2, true);
        out[i] = s / channels / 32768;
      }
      return { samples: out, sampleRate };
    }
    p = body + size + (size & 1);
  }
  throw new Error('The WAV file has no audio data.');
}

/**
 * Split audio into windows of at most `maxSec` (Whisper reads 30 s at a time), cutting at the
 * quietest 50 ms inside the last `searchSec` of each window, so words are not chopped in half.
 * Returns [start, end) sample indices.
 */
export function quietCuts(samples: Float32Array, sampleRate: number, maxSec = 28, searchSec = 6): [number, number][] {
  const max = Math.floor(maxSec * sampleRate);
  const search = Math.floor(searchSec * sampleRate);
  const step = Math.max(1, Math.floor(0.05 * sampleRate));
  const out: [number, number][] = [];
  let start = 0;
  while (start < samples.length) {
    if (samples.length - start <= max) {
      out.push([start, samples.length]);
      break;
    }
    let best = start + max;
    let bestEnergy = Infinity;
    for (let s = start + max - search; s + step <= start + max; s += step) {
      let e = 0;
      for (let i = s; i < s + step; i++) e += samples[i]! * samples[i]!;
      if (e < bestEnergy) {
        bestEnergy = e;
        best = s + Math.floor(step / 2);
      }
    }
    out.push([start, best]);
    start = best;
  }
  return out;
}

/** Tidy Whisper's word list: trim spaces, drop empty and bracketed non-speech tokens like "[Music]", fix times. */
export function cleanWords(words: Word[]): Word[] {
  const out: Word[] = [];
  for (const w of words) {
    const text = w.text.trim();
    if (!text || /^[[(].*[\])]$/.test(text)) continue;
    const s = Math.max(0, Number.isFinite(w.start) ? w.start : 0);
    // Whisper sometimes gives a word no length; give it a little so it can still be shown and selected.
    const end = Math.max(s + 0.05, Number.isFinite(w.end) ? w.end : s + 0.3);
    out.push({ text, start: s, end });
  }
  return out;
}

export interface CueRules {
  /** Characters per line. */
  lineChars: number;
  /** Lines per cue. */
  lines: number;
  /** Longest a cue stays on screen, in seconds. */
  maxSeconds: number;
  /** A pause at least this long starts a new cue. */
  pauseSeconds: number;
}

export const DEFAULT_CUE_RULES: CueRules = { lineChars: 42, lines: 2, maxSeconds: 6, pauseSeconds: 0.8 };

/** Wrap text into at most `lines` lines of about `lineChars`, balancing line lengths. */
export function wrapLines(text: string, lineChars: number, lines: number): string {
  if (text.length <= lineChars || lines < 2) return text;
  const words = text.split(' ');
  // Split where the two lines come out most even.
  let best = 1;
  let bestDiff = Infinity;
  for (let i = 1; i < words.length; i++) {
    const a = words.slice(0, i).join(' ').length;
    const b = words.slice(i).join(' ').length;
    const diff = Math.abs(a - b) + (Math.max(a, b) > lineChars ? 1000 : 0);
    if (diff < bestDiff) {
      bestDiff = diff;
      best = i;
    }
  }
  return `${words.slice(0, best).join(' ')}\n${words.slice(best).join(' ')}`;
}

/** Group timed words into subtitle cues that are easy to read: short lines, sensible breaks, no cue too long. */
export function wordsToCues(words: Word[], rules: CueRules = DEFAULT_CUE_RULES): SubtitleCue[] {
  const cues: SubtitleCue[] = [];
  const limit = rules.lineChars * rules.lines;
  let cur: Word[] = [];
  const flush = () => {
    if (!cur.length) return;
    const text = cur.map((w) => w.text).join(' ').replace(/\s+([,.!?;:])/g, '$1');
    cues.push({ start: cur[0]!.start, end: cur[cur.length - 1]!.end, text: wrapLines(text, rules.lineChars, rules.lines) });
    cur = [];
  };
  for (const w of words) {
    if (cur.length) {
      const first = cur[0]!;
      const last = cur[cur.length - 1]!;
      const len = cur.map((x) => x.text).join(' ').length + 1 + w.text.length;
      const sentenceEnd = /[.!?…。]$/.test(last.text) && len > rules.lineChars * 0.5;
      if (len > limit || w.end - first.start > rules.maxSeconds || w.start - last.end >= rules.pauseSeconds || sentenceEnd) flush();
    }
    cur.push(w);
  }
  flush();
  // Never let one cue overlap the next.
  for (let i = 0; i + 1 < cues.length; i++) if (cues[i]!.end > cues[i + 1]!.start) cues[i]!.end = cues[i + 1]!.start;
  return cues;
}

/** Whisper's languages most people here will want first; null means detect automatically. */
export const LANGUAGES: readonly (readonly [string, string])[] = [
  ['auto', 'Detect automatically'],
  ['en', 'English'],
  ['hi', 'Hindi'],
  ['te', 'Telugu'],
  ['ta', 'Tamil'],
  ['kn', 'Kannada'],
  ['ml', 'Malayalam'],
  ['bn', 'Bengali'],
  ['mr', 'Marathi'],
  ['gu', 'Gujarati'],
  ['pa', 'Punjabi'],
  ['ur', 'Urdu'],
  ['es', 'Spanish'],
  ['fr', 'French'],
  ['de', 'German'],
  ['pt', 'Portuguese'],
  ['it', 'Italian'],
  ['ar', 'Arabic'],
  ['ja', 'Japanese'],
  ['ko', 'Korean'],
  ['zh', 'Chinese'],
  ['ru', 'Russian'],
];

export interface SpeechModel {
  id: string;
  label: string;
  repo: string;
  /** Download size of the model files, in bytes (8-bit weights plus tokenizer and configs). */
  bytes: number;
  hint: string;
}

export const MODELS: SpeechModel[] = [
  { id: 'tiny', label: 'Fast', repo: 'onnx-community/whisper-tiny_timestamped', bytes: 41_500_000, hint: 'Quickest. Fine for clear English.' },
  { id: 'base', label: 'Balanced', repo: 'onnx-community/whisper-base_timestamped', bytes: 77_700_000, hint: 'Better with accents and other languages.' },
  { id: 'small', label: 'Accurate', repo: 'onnx-community/whisper-small_timestamped', bytes: 249_800_000, hint: 'Best for Indian languages and noisy audio. Slow on older laptops.' },
];

/** The speech engine (ONNX Runtime for the web) is fetched once with the first model. */
export const ENGINE_BYTES = 28_000_000;
