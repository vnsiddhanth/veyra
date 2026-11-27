import type { MediaErrorCode } from '@/media-engine';

export interface Fix {
  label: string;
  hint: string;
  /** A page to open in a new tab, so the current tool keeps its file and settings. */
  href?: string;
  /** Hide in Chrome and Edge, where it would tell people to switch to the browser they already use. */
  notInChromium?: boolean;
}

export interface Recovery {
  /** Plain-language headline. The engine's own message stays visible underneath. */
  title: string;
  fixes: Fix[];
}

const TRY_AGAIN: Fix = { label: 'Try again', hint: 'Your file and settings are still here. Press the button below again.' };
const OTHER_BROWSER: Fix = { label: 'Try Chrome or Edge', hint: 'They support the most formats. See what this browser can do.', href: '/compatibility', notInChromium: true };
const REPAIR: Fix = { label: 'Repair the file', hint: 'Rewrites it into a clean container without re-encoding.', href: '/tools/repair-video' };

/** Suggested next steps for an engine error in this browser. Returns null when there is nothing to suggest. */
export function recoveryFor(code: MediaErrorCode, chromium = false): Recovery | null {
  const r = recoveryByCode(code);
  return r && { ...r, fixes: r.fixes.filter((f) => !(chromium && f.notInChromium)) };
}

/** Chrome, Edge and other Chromium browsers, which support the most formats. */
export function isChromium(userAgent: string): boolean {
  return /Chrome\/|Chromium\/|Edg\//.test(userAgent) && !/Firefox\//.test(userAgent);
}

function recoveryByCode(code: MediaErrorCode): Recovery | null {
  switch (code) {
    case 'unsupported-codec':
      return {
        title: 'This browser can’t read the format',
        fixes: [OTHER_BROWSER, { label: 'Use a different copy', hint: 'Export it again as MP4 (H.264) from the app or phone that made it.' }],
      };
    case 'unsupported-container':
      return { title: 'This file type isn’t supported', fixes: [REPAIR, OTHER_BROWSER] };
    case 'corrupt':
      return {
        title: 'This file looks damaged',
        fixes: [REPAIR, { label: 'Use the original', hint: 'If the recording was interrupted, a copy from the camera or phone may be complete.' }],
      };
    case 'no-tracks':
      return {
        title: 'Something this tool needs is missing',
        fixes: [{ label: 'Choose another file', hint: 'Check the file has the picture or sound this tool works on.' }],
      };
    case 'not-media':
      return { title: 'This doesn’t look like a video or audio file', fixes: [{ label: 'Choose another file', hint: 'Pick a video or audio file, such as MP4, MOV, WebM or MP3.' }] };
    case 'no-encoder':
      return {
        title: 'This browser can’t create that output',
        fixes: [
          { label: 'Pick another format or size', hint: 'A different format, codec or a lower resolution usually works.' },
          OTHER_BROWSER,
        ],
      };
    case 'out-of-memory':
    case 'too-large':
      return {
        title: 'This is too much for this device right now',
        fixes: [
          { label: 'Free up memory', hint: 'Close other tabs and apps, then try again.' },
          { label: 'Work on a shorter piece', hint: 'Split the video first, then process each part.', href: '/tools/split-video' },
        ],
      };
    case 'worker-crashed':
      return { title: 'Processing stopped unexpectedly', fixes: [TRY_AGAIN, { label: 'Free up memory', hint: 'Close other tabs and apps, then try again.' }] };
    case 'storage':
      return { title: 'Browser storage is full', fixes: [{ label: 'Clear old files', hint: 'See and remove what this site stores on your device.', href: '/privacy' }, TRY_AGAIN] };
    case 'validation-failed':
      return { title: 'The result didn’t pass our checks', fixes: [TRY_AGAIN, { label: 'Pick another format', hint: 'A different output format often avoids the problem.' }] };
    case 'unknown':
      return { title: 'Something went wrong', fixes: [TRY_AGAIN] };
    case 'cancelled':
      return null;
  }
}
