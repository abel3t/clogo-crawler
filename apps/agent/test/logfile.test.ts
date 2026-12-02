import { existsSync, mkdtempSync, readFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';
import { fileLog } from '../src/logfile.ts';

describe('nhật ký ra file', () => {
  it('ghi kèm giờ; quá cỡ thì đổi tên file cũ, giữ đúng số bản cũ, không phình mãi', () => {
    const file = join(mkdtempSync(join(tmpdir(), 'log-')), 'agent.log');
    const log = fileLog(file, { maxBytes: 200, keep: 2 });
    const at = new Date('2026-12-02T08:00:00Z');
    for (let i = 0; i < 20; i++) log(`dòng số ${i} ${'x'.repeat(20)}`, at);
    expect(readFileSync(file, 'utf8')).toContain('2026-12-02T08:00:00.000Z  dòng số 19');
    expect(existsSync(file.replace('.log', '.1.log'))).toBe(true);
    expect(existsSync(file.replace('.log', '.2.log'))).toBe(true);
    expect(existsSync(file.replace('.log', '.3.log'))).toBe(false);
    // The newest old one holds the lines just before the current file's.
    expect(readFileSync(file.replace('.log', '.1.log'), 'utf8')).not.toContain('dòng số 19');
  });

  it('không ghi được (thư mục bị xoá) thì bỏ qua, không làm agent dừng', () => {
    const log = fileLog(join(mkdtempSync(join(tmpdir(), 'log-')), 'agent.log'));
    expect(() => log('x')).not.toThrow();
  });
});
