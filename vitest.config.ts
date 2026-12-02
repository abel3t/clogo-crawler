import { defineConfig } from 'vitest/config';

export default defineConfig({
  test: {
    include: ['apps/*/test/**/*.test.ts', 'packages/*/test/**/*.test.ts'],
    // The hub's tests run on a local D1 and the pipeline's decode pictures, all at once: a long one can pass 5 s when
    // the machine is busy.
    testTimeout: 20_000,
  },
});
