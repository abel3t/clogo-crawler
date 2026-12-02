// A fresh local D1 (workerd, through wrangler's getPlatformProxy) with the hub's migrations, per test, and a meter of
// the rows D1 reports read and written: the same counts the free plan's daily caps are measured in. Node only.
import { readdirSync, readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { drizzle } from 'drizzle-orm/d1';
import { getPlatformProxy } from 'wrangler';
import type { Db } from '../src/db/client.ts';

const HUB = fileURLToPath(new URL('..', import.meta.url));
const MIGRATIONS = `${HUB}migrations`;

type Meta = { rows_read?: number; rows_written?: number };
type Stmt = {
  bind(...values: unknown[]): Stmt;
  all(): Promise<{ results: Record<string, unknown>[]; meta: Meta }>;
  run(): Promise<{ results: Record<string, unknown>[]; meta: Meta }>;
  first(column?: string): Promise<unknown>;
  raw(options?: { columnNames?: boolean }): Promise<unknown[][]>;
};
type D1 = { prepare(query: string): Stmt; batch(statements: Stmt[]): Promise<unknown[]> };

export type Meter = { read: number; written: number; reset(): void };

// Counts every statement's meta. `raw()` (drizzle's select) reports none, so it runs as `run()` and the rows are
// turned back into arrays: fine for the hub's queries, which never select two columns of the same name.
function metered(d1: D1, meter: Meter): D1 {
  const add = (meta: Meta) => {
    meter.read += meta.rows_read ?? 0;
    meter.written += meta.rows_written ?? 0;
  };
  const wrap = (stmt: Stmt): Stmt => ({
    bind: (...values) => wrap(stmt.bind(...values)),
    all: async () => {
      const r = await stmt.all();
      add(r.meta);
      return r;
    },
    run: async () => {
      const r = await stmt.run();
      add(r.meta);
      return r;
    },
    first: async (column) => {
      const r = await stmt.all();
      add(r.meta);
      const row = r.results[0];
      return row === undefined ? null : column ? row[column] : row;
    },
    raw: async (options) => {
      const r = await stmt.run();
      add(r.meta);
      const rows = r.results.map((row) => Object.values(row));
      const first = r.results[0];
      return options?.columnNames ? [first ? Object.keys(first) : [], ...rows] : rows;
    },
  });
  return { prepare: (query) => wrap(d1.prepare(query)), batch: (s) => d1.batch(s) };
}

export async function openTestDb() {
  const proxy = await getPlatformProxy<{ DB: D1 } & Record<string, unknown>>({
    configPath: `${HUB}wrangler.jsonc`,
    persist: false,
  });
  const raw = proxy.env.DB;
  for (const file of readdirSync(MIGRATIONS)
    .filter((f) => f.endsWith('.sql'))
    .sort()) {
    for (const statement of readFileSync(`${MIGRATIONS}/${file}`, 'utf8').split('--> statement-breakpoint')) {
      if (statement.trim()) await raw.prepare(statement).run();
    }
  }
  const meter: Meter = {
    read: 0,
    written: 0,
    reset() {
      this.read = 0;
      this.written = 0;
    },
  };
  const db = drizzle(metered(raw, meter) as never) as Db;
  // `env`: the Worker's bindings (local D1 unmetered, local R2), for tests that call the Worker itself.
  return { db, meter, env: proxy.env, close: () => proxy.dispose() };
}
