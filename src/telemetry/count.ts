/**
 * Anonymous export counter (browser side). Sends one tiny message per finished export: where it
 * happened and whether it worked. Off when the browser asks not to be tracked (Global Privacy Control
 * or Do Not Track), when the person turns it off on the privacy page, and everywhere except the
 * production site, so development and tests never count.
 */
import type { ExportEvent } from './export-event';

export const COUNT_ENDPOINT = 'https://veyra.siddhanth-n-vishnubhotla.workers.dev/api/count';
const PRODUCTION_HOSTS = new Set(['veyraedit.pages.dev', 'veyra.siddhanth-n-vishnubhotla.workers.dev']);
const OPT_OUT_KEY = 'veyra-count-off';

export function countingAllowed(): boolean {
  try {
    if (localStorage.getItem(OPT_OUT_KEY) === '1') return false;
  } catch {
    /* storage blocked: fall through to the browser signals */
  }
  const nav = navigator as Navigator & { globalPrivacyControl?: boolean };
  return !nav.globalPrivacyControl && nav.doNotTrack !== '1';
}

export function setCounting(on: boolean): void {
  try {
    if (on) localStorage.removeItem(OPT_OUT_KEY);
    else localStorage.setItem(OPT_OUT_KEY, '1');
  } catch {
    /* nothing to remember it in */
  }
}

/** The tool on the current page, or "editor". */
export function currentWhere(pathname = location.pathname): string {
  const slug = /^\/tools\/([a-z0-9-]+)/.exec(pathname)?.[1];
  if (slug) return slug;
  return pathname.startsWith('/editor') ? 'editor' : 'other';
}

/** Count one export. Never throws and never waits: a failed count is simply lost. */
export function countExport(outcome: ExportEvent['outcome'], code?: string): void {
  try {
    if (!import.meta.env.PROD || !PRODUCTION_HOSTS.has(location.hostname) || !countingAllowed()) return;
    const ev: ExportEvent = { where: currentWhere(), outcome, ...(outcome === 'failed' && code ? { code } : {}) };
    // text/plain keeps it a simple request: no preflight, no cookies, nothing waits for an answer.
    navigator.sendBeacon?.(COUNT_ENDPOINT, new Blob([JSON.stringify(ev)], { type: 'text/plain' }));
  } catch {
    /* counting must never affect the tool */
  }
}
