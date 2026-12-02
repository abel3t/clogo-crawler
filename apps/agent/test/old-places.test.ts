import { existsSync, mkdirSync, mkdtempSync, readFileSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';
import { moveOldPlaces } from '../src/old-places.ts';

const put = (file: string, text: string) => {
  mkdirSync(join(file, '..'), { recursive: true });
  writeFileSync(file, text);
};

describe('gom các thư mục cũ về một chỗ', () => {
  it('chuyển cấu hình, token, mô hình, việc đang chờ gửi, nhật ký; sửa đường dẫn cũ trong cấu hình; xoá chỗ cũ', () => {
    const root = mkdtempSync(join(tmpdir(), 'home-'));
    const old = {
      config: join(root, '.config/clogo-crawler'),
      cache: join(root, '.cache/clogo-crawler'),
      logs: join(root, 'Library/Logs/Clogo Agent'),
      downloadsExtension: join(root, 'Downloads/Clogo Crawler extension'),
      home: join(root, 'Clogo Crawler'),
    };
    const home = join(root, '.clogo-crawler');
    put(
      join(old.config, 'agent.json'),
      JSON.stringify({
        name: 'mac',
        workDir: join(old.cache, 'agent'),
        extensionDir: old.downloadsExtension,
        pipelineDir: '/x',
      }),
    );
    put(join(old.config, 'agent-tokens.json'), '{}');
    put(join(old.cache, 'models/m.onnx'), 'model');
    put(join(old.cache, 'agent/spool/done-1.json'), '{"kind":"done"}');
    put(join(old.cache, 'pipeline-data/images/1/x.jpg'), 'x');
    put(join(old.logs, 'agent.log'), 'old line\n');
    put(join(old.downloadsExtension, 'manifest.json'), '{"name":"Clogo crawler"}');

    const done = moveOldPlaces(home, old);
    expect(done).toEqual(expect.arrayContaining(['cấu hình', 'token', 'mô hình ảnh', 'thư mục làm việc', 'nhật ký']));
    expect(JSON.parse(readFileSync(join(home, 'config.json'), 'utf8'))).toEqual({
      name: 'mac',
      workDir: join(home, 'work'),
      extensionDir: join(home, 'extension'),
    });
    // A result not sent yet is not lost.
    expect(readFileSync(join(home, 'work/spool/done-1.json'), 'utf8')).toBe('{"kind":"done"}');
    expect(readFileSync(join(home, 'models/m.onnx'), 'utf8')).toBe('model');
    expect(readFileSync(join(home, 'logs/agent.log'), 'utf8')).toBe('old line\n');
    for (const gone of Object.values(old)) expect(existsSync(gone)).toBe(false);

    // Run again: nothing to do.
    expect(moveOldPlaces(home, old)).toEqual([]);
  });

  it('không đè thứ đã có ở chỗ mới; không xoá một thư mục Downloads không phải của mình', () => {
    const root = mkdtempSync(join(tmpdir(), 'home-'));
    const old = {
      config: join(root, '.config/clogo-crawler'),
      cache: join(root, '.cache/clogo-crawler'),
      logs: join(root, 'logs-old'),
      downloadsExtension: join(root, 'Downloads/Clogo Crawler extension'),
      home: join(root, 'Clogo Crawler'),
    };
    const home = join(root, '.clogo-crawler');
    put(join(home, 'config.json'), '{"name":"new"}');
    put(join(old.config, 'agent.json'), '{"name":"old"}');
    put(join(old.downloadsExtension, 'notes.txt'), 'mine');
    moveOldPlaces(home, old);
    expect(JSON.parse(readFileSync(join(home, 'config.json'), 'utf8'))).toEqual({ name: 'new' });
    expect(existsSync(join(old.downloadsExtension, 'notes.txt'))).toBe(true);
  });

  it('thư mục chung cũ (không ẩn) chuyển nguyên sang thư mục ẩn, đường dẫn trong cấu hình đổi theo', () => {
    const root = mkdtempSync(join(tmpdir(), 'home-'));
    const visible = join(root, 'Clogo Crawler');
    const old = {
      config: join(root, '.config/clogo-crawler'),
      cache: join(root, '.cache/clogo-crawler'),
      logs: join(root, 'logs-old'),
      downloadsExtension: join(root, 'Downloads/x'),
      home: visible,
    };
    const home = join(root, '.clogo-crawler');
    put(
      join(visible, 'config.json'),
      JSON.stringify({ workDir: join(visible, 'work'), extensionDir: join(visible, 'extension') }),
    );
    put(join(visible, 'work/held/t.json'), '{}');
    expect(moveOldPlaces(home, old)).toEqual([`chuyển ${visible}`]);
    expect(JSON.parse(readFileSync(join(home, 'config.json'), 'utf8'))).toEqual({
      workDir: join(home, 'work'),
      extensionDir: join(home, 'extension'),
    });
    expect(existsSync(join(home, 'work/held/t.json'))).toBe(true);
    expect(existsSync(visible)).toBe(false);
  });
});
