import { drizzle } from 'drizzle-orm/d1';
import type { BaseSQLiteDatabase } from 'drizzle-orm/sqlite-core';

// D1 in the Worker, libsql in the tests: the repositories take either.
// biome-ignore lint/suspicious/noExplicitAny: both drivers' databases, whatever their result types.
export type Db = BaseSQLiteDatabase<any, any, any>;

// The D1 binding's type, without naming the Workers global (the tests type-check against Node).
export type D1 = Parameters<typeof drizzle>[0];

export const dbOf = (env: { DB: D1 }): Db => drizzle(env.DB);
