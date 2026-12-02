// One migrations folder serves both the tests' local SQLite (drizzle migrator) and D1 (wrangler d1 migrations apply).
import { defineConfig } from 'drizzle-kit';

export default defineConfig({
  dialect: 'sqlite',
  schema: './src/db/schema.ts',
  out: './migrations',
});
