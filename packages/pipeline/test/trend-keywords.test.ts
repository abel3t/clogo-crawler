// Trend photos into keywords: what reaches reference/keywords.txt, and where. Claude's own reading is not tested here.
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { describe, it } from 'vitest';
import { addToGroup, knownKeywords, newKeywords, type TrendPhoto } from '../src/stages/trend-keywords.ts';

const FILE = `# notes
[đồ tết: 11-2]
set dạ tweed nữ
áo dài cách tân nữ

# summer notes
[xuân hè: 3-8]
váy linen nữ

# all year notes
[quanh năm]
áo thun nam

[bỏ]
áo cũ nữ
`;

const photo = (items: Partial<TrendPhoto['items'][number]>[]): TrendPhoto => ({
  file: 'a.jpg',
  items: items.map((i) => ({ garment: 'x', inScope: true, keywords: [], trend: 'x', ...i })),
});

describe('trend keywords', () => {
  it('knows every keyword in the file, retired ones too, by the hub key', () => {
    const known = knownKeywords(FILE);
    assert.deepEqual([...known], ['set dạ tweed nữ', 'áo dài cách tân nữ', 'váy linen nữ', 'áo thun nam', 'áo cũ nữ']);
  });

  it('keeps each new keyword once and drops known, out-of-scope, prohibited and Chinese ones', () => {
    const fresh = newKeywords(
      [
        photo([{ keywords: ['Áo khoác  tweed nữ', 'set dạ tweed nữ', 'áo cũ nữ'] }]),
        photo([
          { keywords: ['áo khoác tweed nữ', 'chân váy mã diện'] },
          { inScope: false, keywords: ['túi xách nữ'] },
          { keywords: ['đồ ngủ lụa nữ', 'áo lót ren', '小香风外套'] },
        ]),
      ],
      knownKeywords(FILE),
    );
    assert.deepEqual(fresh, ['áo khoác tweed nữ', 'chân váy mã diện']);
  });

  it('adds a new group above [quanh năm] and its notes, after the season groups', () => {
    const out = addToGroup(FILE, '[xuân trung quốc: 1-4]', ['áo khoác tweed nữ']);
    const lines = out.split('\n');
    const at = lines.indexOf('[xuân trung quốc: 1-4]');
    assert.ok(at > lines.indexOf('váy linen nữ'));
    assert.equal(lines[at + 1], 'áo khoác tweed nữ');
    assert.ok(lines.indexOf('# all year notes') > at);
    assert.ok(lines.indexOf('[quanh năm]') > at);
  });

  it('adds to an existing group before the blank line and notes that lead into the next', () => {
    const out = addToGroup(FILE, '[đồ tết: 11-2]', ['áo khoác tweed nữ']);
    assert.match(out, /áo dài cách tân nữ\náo khoác tweed nữ\n\n# summer notes\n\[xuân hè/);
    assert.equal(addToGroup(FILE, '[đồ tết: 11-2]', []), FILE);
  });

  it('leaves the real keywords file readable to the hub after adding a group', () => {
    const real = readFileSync(fileURLToPath(new URL('../../../reference/keywords.txt', import.meta.url)), 'utf8');
    const out = addToGroup(real, '[xuân trung quốc: 1-4]', ['áo khoác tweed cổ tròn nữ']);
    const lines = out.split('\n');
    const at = lines.indexOf('[xuân trung quốc: 1-4]');
    assert.ok(at > 0 && at < lines.indexOf('[quanh năm]'));
    assert.equal(knownKeywords(out).size, knownKeywords(real).size + 1);
  });
});
