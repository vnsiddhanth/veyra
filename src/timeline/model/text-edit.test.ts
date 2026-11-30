import { describe, expect, it } from 'vitest';
import { checkIntegrity } from '@/project/schema/validate';
import { makeProject, trackId } from '@/test/fixtures';
import { flicksToSeconds, secondsToFlicks } from '@/utils/time';
import { clipEnd, insertClip } from './ops';
import { clipWords, cutSourceRanges, mergeRanges, pauseRanges, rangesForSelection, type TranscriptWord } from './text-edit';

const S = secondsToFlicks;
const sec = (f: number) => Math.round(flicksToSeconds(f) * 1000) / 1000;

/** "one two three four five six" spoken at 1 s intervals from 0.5 s, each word 0.6 s long. */
const WORDS: TranscriptWord[] = ['one', 'two', 'three', 'four', 'five', 'six'].map((text, i) => ({ text, start: 0.5 + i, end: 1.1 + i }));

/** V1: the video clip at 2 s on the timeline, showing source 0–8 s. */
function setup() {
  const p0 = makeProject();
  const [p, id] = insertClip(p0, { trackId: trackId(p0, 'V1'), assetId: 'vid', start: S(2), duration: S(8), sourceIn: 0 });
  return { p, id };
}

const layout = (p: ReturnType<typeof setup>['p'], track: string) =>
  p.tracks.find((t) => t.name === track)!.clipIds.map((id) => {
    const c = p.clips[id]!;
    return [sec(c.start), sec(clipEnd(c)), sec(c.sourceIn)];
  });

describe('rangesForSelection', () => {
  it('cuts from the first selected word to the next kept word, merging runs', () => {
    expect(rangesForSelection(WORDS, new Set([1, 2]))).toEqual([[1.5, 3.5]]);
    expect(rangesForSelection(WORDS, new Set([0, 3]))).toEqual([
      [0.5, 1.5],
      [3.5, 4.5],
    ]);
  });
  it('ends a cut of the last word just after it', () => {
    const [a, b] = rangesForSelection(WORDS, new Set([5]))[0]!;
    expect(a).toBeCloseTo(5.5);
    expect(b).toBeCloseTo(6.2);
  });
  it('ignores indexes outside the transcript', () => expect(rangesForSelection(WORDS, new Set([-1, 99]))).toEqual([]));
});

describe('pauseRanges', () => {
  it('finds long silences and keeps a little air around words', () => {
    const w: TranscriptWord[] = [
      { text: 'a', start: 0, end: 1 },
      { text: 'b', start: 1.2, end: 2 },
      { text: 'c', start: 4, end: 5 },
    ];
    expect(pauseRanges(w, 1, 0.25)).toEqual([[2.25, 3.75]]);
  });
});

describe('mergeRanges', () => {
  it('sorts, joins overlaps and drops empty ranges', () =>
    expect(
      mergeRanges([
        [5, 6],
        [1, 2],
        [1.5, 3],
        [4, 4],
      ]),
    ).toEqual([
      [1, 3],
      [5, 6],
    ]));
});

describe('clipWords', () => {
  it('lists the words the clip plays with their timeline time', () => {
    const { p, id } = setup();
    const trimmed = { ...p.clips[id]!, sourceIn: S(2), duration: S(3) }; // source 2–5 s
    const v = clipWords(trimmed, WORDS);
    expect(v.map((x) => x.word.text)).toEqual(['three', 'four', 'five']);
    expect(sec(v[0]!.at)).toBe(2.5); // timeline 2 s + (2.5 − 2)
  });
});

describe('cutSourceRanges', () => {
  it('removes the words and closes the gap, in one valid project', () => {
    const { p, id } = setup();
    // Delete "two three": source 1.5–3.5 s → timeline 3.5–5.5 s.
    const [q, removed] = cutSourceRanges(p, id, rangesForSelection(WORDS, new Set([1, 2])));
    expect(removed).toBeCloseTo(2, 2);
    expect(layout(q, 'V1')).toEqual([
      [2, 3.5, 0],
      [3.5, 8, 3.5],
    ]);
    expect(() => checkIntegrity(q)).not.toThrow();
  });

  it('handles several cuts and a cut at the very start of the clip', () => {
    const { p, id } = setup();
    const [q, removed] = cutSourceRanges(p, id, [
      [0, 1],
      [4, 5],
    ]);
    expect(removed).toBeCloseTo(2, 2);
    expect(layout(q, 'V1')).toEqual([
      [2, 5, 1],
      [5, 8, 5],
    ]);
  });

  it('cuts the detached audio in step so sound stays in sync', () => {
    const { p, id } = setup();
    // Its sound on A1, in sync (as "Detach audio" makes it).
    const [withAudio] = insertClip(p, { trackId: trackId(p, 'A1'), assetId: 'vid', start: S(2), duration: S(8), sourceIn: 0 });
    const [q] = cutSourceRanges(withAudio, id, [[1.5, 3.5]]);
    expect(layout(q, 'A1')).toHaveLength(2);
    expect(layout(q, 'V1')).toEqual(layout(q, 'A1'));
  });

  it('later clips on the track move left by the removed time', () => {
    const { p, id } = setup();
    const [p2, other] = insertClip(p, { trackId: trackId(p, 'V1'), assetId: 'img', start: S(10), duration: S(1) });
    const [q] = cutSourceRanges(p2, id, [[1.5, 3.5]]);
    expect(sec(q.clips[other]!.start)).toBe(8);
  });

  it('does nothing for ranges outside the clip, and refuses reversed clips', () => {
    const { p, id } = setup();
    expect(cutSourceRanges(p, id, [[20, 21]])[0]).toBe(p);
    const rev = { ...p, clips: { ...p.clips, [id]: { ...p.clips[id]!, reversed: true } } };
    expect(() => cutSourceRanges(rev, id, [[1, 2]])).toThrow(/Reversed/);
  });
});
