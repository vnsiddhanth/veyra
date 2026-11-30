/**
 * The export-counter Worker, end to end in Node: requests go through `handleCount` into a real
 * ExportCounter backed by SQLite (node:sqlite standing in for the Durable Object's storage).
 */
import { DatabaseSync } from 'node:sqlite';
import { beforeEach, describe, expect, it } from 'vitest';
import { ExportCounter, handleCount } from '../../worker/index.ts';

function makeEnv() {
  const db = new DatabaseSync(':memory:');
  const sql = {
    exec(query: string, ...bindings: unknown[]) {
      if (!bindings.length && !/^\s*select/i.test(query)) {
        db.exec(query);
        return { toArray: () => [] };
      }
      const st = db.prepare(query);
      if (/^\s*select/i.test(query)) {
        const rows = st.all(...(bindings as never[])) as Record<string, unknown>[];
        return { toArray: () => rows };
      }
      st.run(...(bindings as never[]));
      return { toArray: () => [] };
    },
  };
  const counter = new ExportCounter({ storage: { sql } });
  const env = { COUNTER: { idFromName: () => 'id', get: () => ({ fetch: (r: Request) => counter.fetch(r) }) } };
  return { env, db };
}

const post = (body: unknown, origin: string | null = 'https://veyraedit.pages.dev') =>
  new Request('https://veyra.example/api/count', { method: 'POST', body: typeof body === 'string' ? body : JSON.stringify(body), headers: origin ? { Origin: origin } : {} });

describe('export counter worker', () => {
  let env: ReturnType<typeof makeEnv>['env'];
  let db: DatabaseSync;
  beforeEach(() => ({ env, db } = makeEnv()));

  const totals = () => db.prepare('SELECT day, place, outcome, code, n FROM totals ORDER BY place, outcome').all();

  it('adds one to the day’s total for that tool and outcome, and stores nothing else', async () => {
    const now = Date.UTC(2026, 10, 30, 12);
    for (let i = 0; i < 3; i++) expect((await handleCount(post({ where: 'compress-video', outcome: 'ok' }), env, now)).status).toBe(204);
    await handleCount(post({ where: 'editor', outcome: 'failed', code: 'out-of-memory', fileName: 'secret.mp4' }), env, now);
    expect(totals()).toEqual([
      { day: '2026-11-30', place: 'compress-video', outcome: 'ok', code: '', n: 3 },
      { day: '2026-11-30', place: 'editor', outcome: 'failed', code: 'out-of-memory', n: 1 },
    ]);
    // The table has exactly these columns: no IP, browser, file or time detail anywhere.
    const cols = (db.prepare('PRAGMA table_info(totals)').all() as { name: string }[]).map((c) => c.name);
    expect(cols).toEqual(['day', 'place', 'outcome', 'code', 'n']);
  });

  it('answers our own pages with CORS and ignores other sites', async () => {
    const ok = await handleCount(post({ where: 'trim-video', outcome: 'ok' }), env);
    expect(ok.headers.get('Access-Control-Allow-Origin')).toBe('https://veyraedit.pages.dev');
    await handleCount(post({ where: 'trim-video', outcome: 'ok' }, 'https://evil.example'), env);
    await handleCount(post({ where: 'trim-video', outcome: 'ok' }, null), env);
    expect(totals()).toHaveLength(1);
    expect((totals()[0] as { n: number }).n).toBe(1);
  });

  it('rejects malformed and oversized bodies without storing them', async () => {
    expect((await handleCount(post('not json'), env)).status).toBe(400);
    expect((await handleCount(post({ where: 'trim-video', outcome: 'perhaps' }), env)).status).toBe(400);
    expect((await handleCount(post('x'.repeat(2000)), env)).status).toBe(413);
    expect(totals()).toHaveLength(0);
  });

  it('reports the last 30 days as JSON', async () => {
    const day = Date.now();
    await handleCount(post({ where: 'gif-maker', outcome: 'ok' }), env, day);
    await handleCount(post({ where: 'gif-maker', outcome: 'ok' }), env, day);
    const res = await handleCount(new Request('https://veyra.example/api/count'), env);
    expect(res.status).toBe(200);
    const data = (await res.json()) as { rows: { where: string; outcome: string; n: number }[] };
    expect(data.rows).toEqual([expect.objectContaining({ where: 'gif-maker', outcome: 'ok', n: 2 })]);
  });

  it('refuses other methods', async () => {
    expect((await handleCount(new Request('https://veyra.example/api/count', { method: 'DELETE' }), env)).status).toBe(405);
  });
});
