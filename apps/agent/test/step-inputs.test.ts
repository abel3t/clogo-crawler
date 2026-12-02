import { readFileSync } from 'node:fs';
import { STEP_INPUTS } from '@clogo-crawler/protocol';
import { describe, expect, it } from 'vitest';

// The hub hands a step download URLs only for the files STEP_INPUTS names: an executor reading any other file would
// find it missing on a real hub, though every unit test passes. Read off the executors' own code.
const reads = (file: string) => {
  const code = readFileSync(new URL(`../src/executors/${file}`, import.meta.url), 'utf8');
  const names = [...code.matchAll(/inputs\['([^']+)'\]/g)].map((m) => m[1]);
  return [...new Set([...names, ...(code.includes('readProduct(inputs)') ? ['page.json'] : [])])].sort();
};

describe('file mỗi bước đọc', () => {
  it('đúng những file hub đưa link (STEP_INPUTS), không thiếu, không thừa', () => {
    for (const [file, kind] of [
      ['images.ts', 'images'],
      ['render.ts', 'render'],
      ['tryon.ts', 'tryon'],
    ] as const) {
      expect([file, reads(file)]).toEqual([file, [...STEP_INPUTS[kind]].sort()]);
    }
  });
});
