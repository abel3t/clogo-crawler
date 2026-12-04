// Offline title-gate pilot. Within each split, rows follow a fixed synthetic nearest-neighbour order
// for "animal-print top". Labels are [eligible, relevant]; all other product facts are assumed valid.
import assert from 'node:assert/strict';
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { distinctStylePhotos } from '../src/style-photos.ts';
import { prohibitedTitle } from '../src/title-policy.ts';

// The relevant subset of the title policy at 54c2a61. No other baseline policy term occurs in these fixtures.
const baseline = /bra\b|sỉ|đồng phục|đồ lót/iu;
const splits = {
  development: [
    ['Áo thun zebra', true, true],
    ['Áo bra họa tiết', false, false],
    ['Áo thun họa tiết báo', true, true],
    ['Đồng phục áo thun', false, false],
    ['Áo thun trơn', true, false],
  ],
  heldOut: [
    ['Áo sơ mi in hình cobra', true, true],
    ['Áo thun đồng phục'.normalize('NFD'), false, false],
    ['Áo thun in hổ', true, true],
    ['Áo thun giá sỉ', false, false],
    ['Áo thun kẻ ngang', true, false],
    ['Áo BRA-ren', false, false],
  ],
};
for (const [split, rows] of Object.entries(splits)) {
  for (const [version, reject] of [
    ['baseline', (title) => baseline.test(title)],
    ['pilot', prohibitedTitle],
  ]) {
    const accepted = rows.filter(([title]) => !reject(title));
    const correct = rows.filter(([title, eligible]) => !reject(title) === eligible).length;
    const relevant = accepted.slice(0, 2).filter(([, , label]) => label).length;
    console.log(split, version, { accepted: accepted.length, total: rows.length, correct, relevantAt2: relevant });
    if (version === 'pilot') {
      assert.equal(correct, rows.length);
      assert.equal(relevant, 2);
    }
  }
}

const dir = mkdtempSync(join(tmpdir(), 'clogo-gallery-'));
try {
  const files = ['front', 'front', 'back', 'banner'].map((bytes, i) => {
    const path = join(dir, String(i));
    writeFileSync(path, bytes);
    return path;
  });
  assert.deepEqual(distinctStylePhotos(files, 3), [files[0], files[2]]);
  assert.deepEqual(distinctStylePhotos([files[0], files[2]], 3), [files[0], files[2]]);
  assert.deepEqual(distinctStylePhotos([], 3), []);
} finally {
  rmSync(dir, { recursive: true, force: true });
}
