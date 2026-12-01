/**
 * Text-based editing: the transcript of a clip's speech drives cuts. Selecting words and deleting them
 * removes that stretch of source from the clip (and from clips linked to it, such as its detached audio)
 * and closes the gap, as one undoable edit. Pure functions; times in the transcript are source seconds.
 */
import type { Clip, Project } from '@/project/schema/types';
import { flicksToSeconds, frameDuration, secondsToFlicks, type Flicks } from '@/utils/time';
import { rippleDeleteClips } from './edit';
import { clipEnd, splitClip, TimelineError } from './ops';

export interface TranscriptWord {
  text: string;
  start: number;
  end: number;
}

export interface VisibleWord {
  /** Index into the asset's transcript. */
  index: number;
  word: TranscriptWord;
  /** Where the word starts on the timeline. */
  at: Flicks;
}

/** Source window a clip shows, in seconds. */
export function clipSourceWindow(c: Clip): [number, number] {
  const s0 = flicksToSeconds(c.sourceIn);
  return [s0, s0 + flicksToSeconds(c.duration) * c.speed];
}

/** Words the clip actually plays (at least half inside it), with their timeline position. */
export function clipWords(c: Clip, words: readonly TranscriptWord[]): VisibleWord[] {
  if (c.reversed) return [];
  const [a, b] = clipSourceWindow(c);
  const out: VisibleWord[] = [];
  words.forEach((word, index) => {
    const mid = (word.start + word.end) / 2;
    if (mid >= a && mid < b) out.push({ index, word, at: c.start + Math.round(secondsToFlicks(word.start - a) / c.speed) });
  });
  return out;
}

/**
 * Source ranges to remove for the selected words. Each run of selected words is cut from its first
 * word's start to the start of the next word that stays, so the pause after it goes too and the edit
 * sounds natural. A run at the very end is cut to its last word's end plus `tail`.
 */
export function rangesForSelection(words: readonly TranscriptWord[], selected: ReadonlySet<number>, tail = 0.1): [number, number][] {
  const out: [number, number][] = [];
  const order = [...selected].filter((i) => i >= 0 && i < words.length).sort((x, y) => x - y);
  let i = 0;
  while (i < order.length) {
    let j = i;
    while (j + 1 < order.length && order[j + 1] === order[j]! + 1) j++;
    const first = words[order[i]!]!;
    const last = words[order[j]!]!;
    const next = words[order[j]! + 1];
    out.push([first.start, next ? Math.max(last.end, next.start) : last.end + tail]);
    i = j + 1;
  }
  return mergeRanges(out);
}

/** Silences between words longer than `minGap` seconds, keeping `keep` seconds of air on each side. */
export function pauseRanges(words: readonly TranscriptWord[], minGap = 1, keep = 0.25): [number, number][] {
  const out: [number, number][] = [];
  for (let i = 0; i + 1 < words.length; i++) {
    const gap = words[i + 1]!.start - words[i]!.end;
    if (gap >= minGap && gap > 2 * keep) out.push([words[i]!.end + keep, words[i + 1]!.start - keep]);
  }
  return out;
}

export function mergeRanges(ranges: [number, number][]): [number, number][] {
  const sorted = ranges.filter(([a, b]) => b > a).sort((x, y) => x[0] - y[0]);
  const out: [number, number][] = [];
  for (const r of sorted) {
    const last = out[out.length - 1];
    if (last && r[0] <= last[1] + 1e-6) last[1] = Math.max(last[1], r[1]);
    else out.push([r[0], r[1]]);
  }
  return out;
}

/** Clips that play the same source at the same moment as `c` (e.g. its detached audio). */
export function linkedClips(p: Project, c: Clip): Clip[] {
  const frame = frameDuration(p.settings.frameRate);
  const sync = (x: Clip) => x.start - x.sourceIn / x.speed;
  return Object.values(p.clips).filter((x) => x.id === c.id || (x.assetId === c.assetId && !x.reversed && x.speed === c.speed && Math.abs(sync(x) - sync(c)) < frame));
}

/**
 * Remove source ranges (seconds) from a clip and its linked clips, closing the gaps on their tracks.
 * Returns the project and how many seconds of timeline were removed.
 */
export function cutSourceRanges(p: Project, clipId: string, ranges: [number, number][]): [Project, number] {
  const c = p.clips[clipId];
  if (!c) throw new TimelineError('That clip no longer exists.');
  if (c.reversed) throw new TimelineError('Reversed clips can’t be edited from the transcript.');
  const frame = frameDuration(p.settings.frameRate);
  const wanted = mergeRanges(ranges);
  let q = p;
  const remove: string[] = [];
  let removedFlicks = 0;
  for (const original of linkedClips(p, c)) {
    if (p.tracks.find((t) => t.id === original.trackId)?.locked) throw new TimelineError('A track with this clip is locked.');
    let curId: string | null = original.id;
    // Later ranges first, so the clip's left part keeps its id for the earlier ones.
    for (const [s0, s1] of [...wanted].reverse()) {
      if (!curId) break;
      const cur: Clip = q.clips[curId]!;
      const toTimeline = (s: number) => cur.start + Math.round((secondsToFlicks(s) - cur.sourceIn) / cur.speed);
      const t0 = Math.max(cur.start, toTimeline(s0));
      const t1 = Math.min(clipEnd(cur), toTimeline(s1));
      if (t1 - t0 < frame) continue;
      if (t1 < clipEnd(cur) - frame / 2) q = splitClip(q, curId, t1)[0];
      let middle: string = curId;
      if (t0 > cur.start + frame / 2) {
        const [next, right] = splitClip(q, curId, t0);
        q = next;
        middle = right;
      } else curId = null;
      remove.push(middle);
      if (original.id === clipId) removedFlicks += q.clips[middle]!.duration;
    }
  }
  if (!remove.length) return [p, 0];
  return [rippleDeleteClips(q, remove), flicksToSeconds(removedFlicks)];
}
