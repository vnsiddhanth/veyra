/**
 * Cloudflare Worker in front of the static site. It serves dist/ (static assets) and one endpoint:
 *
 *   POST /api/count   { where, outcome, code? }  → adds 1 to that day's total. Responds 204.
 *   GET  /api/count                                → totals for the last 30 days, as JSON.
 *
 * Totals live in one Durable Object with SQLite storage: (day, where, outcome, code) → count. Nothing
 * else is stored: no IP address, user agent, cookie, ID or timestamp finer than the day.
 */
import { dayOf, parseExportEvent } from '../src/telemetry/export-event.ts';

interface SqlStorage {
  exec(query: string, ...bindings: unknown[]): { toArray(): Record<string, unknown>[] };
}
interface DurableObjectState {
  storage: { sql: SqlStorage };
}
interface DurableObjectStub {
  fetch(request: Request): Promise<Response>;
}
interface Env {
  ASSETS: { fetch(request: Request): Promise<Response> };
  COUNTER: { idFromName(name: string): unknown; get(id: unknown): DurableObjectStub };
}

/** Pages that may send counts. */
const ORIGINS = new Set(['https://veyraedit.pages.dev', 'https://veyra.siddhanth-n-vishnubhotla.workers.dev']);
const MAX_BODY = 512;

function cors(origin: string | null): Record<string, string> {
  return origin && ORIGINS.has(origin) ? { 'Access-Control-Allow-Origin': origin, Vary: 'Origin' } : {};
}

export async function handleCount(request: Request, env: Pick<Env, 'COUNTER'>, now = Date.now()): Promise<Response> {
  const origin = request.headers.get('Origin');
  const stub = env.COUNTER.get(env.COUNTER.idFromName('totals'));
  if (request.method === 'OPTIONS') return new Response(null, { status: 204, headers: { ...cors(origin), 'Access-Control-Allow-Methods': 'GET, POST', 'Access-Control-Max-Age': '86400' } });
  if (request.method === 'GET') {
    const res = await stub.fetch(new Request('https://counter/totals'));
    return new Response(res.body, { status: res.status, headers: { 'Content-Type': 'application/json', 'Cache-Control': 'public, max-age=300', ...cors(origin) } });
  }
  if (request.method !== 'POST') return new Response('Method not allowed', { status: 405 });
  // Only our own pages count; anything else is ignored without saying why.
  if (!origin || !ORIGINS.has(origin)) return new Response(null, { status: 204 });
  const text = await request.text();
  if (text.length > MAX_BODY) return new Response(null, { status: 413 });
  let raw: unknown;
  try {
    raw = JSON.parse(text);
  } catch {
    return new Response(null, { status: 400, headers: cors(origin) });
  }
  const ev = parseExportEvent(raw);
  if (!ev) return new Response(null, { status: 400, headers: cors(origin) });
  await stub.fetch(new Request('https://counter/add', { method: 'POST', body: JSON.stringify({ day: dayOf(now), ...ev, code: ev.code ?? '' }) }));
  return new Response(null, { status: 204, headers: cors(origin) });
}

export default {
  async fetch(request: Request, env: Env): Promise<Response> {
    const url = new URL(request.url);
    if (url.pathname === '/api/count') return handleCount(request, env);
    return env.ASSETS.fetch(request);
  },
};

/** One instance holds every total. SQLite-backed, so it is available on Cloudflare's free plan. */
export class ExportCounter {
  private readonly sql: SqlStorage;
  constructor(state: DurableObjectState) {
    this.sql = state.storage.sql;
    this.sql.exec(`CREATE TABLE IF NOT EXISTS totals (
      day TEXT NOT NULL, place TEXT NOT NULL, outcome TEXT NOT NULL, code TEXT NOT NULL, n INTEGER NOT NULL,
      PRIMARY KEY (day, place, outcome, code))`);
  }

  async fetch(request: Request): Promise<Response> {
    const url = new URL(request.url);
    if (url.pathname === '/add' && request.method === 'POST') {
      const e = (await request.json()) as { day: string; where: string; outcome: string; code: string };
      this.sql.exec('INSERT INTO totals (day, place, outcome, code, n) VALUES (?, ?, ?, ?, 1) ON CONFLICT (day, place, outcome, code) DO UPDATE SET n = n + 1', e.day, e.where, e.outcome, e.code);
      return new Response(null, { status: 204 });
    }
    if (url.pathname === '/totals') {
      const since = dayOf(Date.now() - 30 * 86_400_000);
      const rows = this.sql.exec('SELECT day, place AS "where", outcome, code, n FROM totals WHERE day >= ? ORDER BY day, place', since).toArray();
      return Response.json({ since, rows });
    }
    return new Response('Not found', { status: 404 });
  }
}
