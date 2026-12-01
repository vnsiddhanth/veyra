/**
 * The anonymous export counter's only message, shared by the page and the server so both agree on
 * exactly what may be sent. Nothing about the file — not its name, size, length, format or content —
 * and nothing about the person. No cookies, no IDs, no IP addresses stored.
 */

export type ExportOutcome = 'ok' | 'failed';

export interface ExportEvent {
  /** Where it happened: a tool's slug, or "editor". */
  where: string;
  outcome: ExportOutcome;
  /** For failures only: the engine's error category (e.g. "unsupported-codec"). Never a message. */
  code?: string;
}

const SLUG = /^[a-z0-9-]{1,48}$/;

/** Validate untrusted input; returns a clean event or null. Extra fields are dropped. */
export function parseExportEvent(raw: unknown): ExportEvent | null {
  if (!raw || typeof raw !== 'object') return null;
  const r = raw as Record<string, unknown>;
  if (typeof r.where !== 'string' || !SLUG.test(r.where)) return null;
  if (r.outcome !== 'ok' && r.outcome !== 'failed') return null;
  const ev: ExportEvent = { where: r.where, outcome: r.outcome };
  if (r.outcome === 'failed' && typeof r.code === 'string' && SLUG.test(r.code)) ev.code = r.code;
  return ev;
}

/** Calendar day in UTC, the only time detail kept. */
export function dayOf(ms: number): string {
  return new Date(ms).toISOString().slice(0, 10);
}
