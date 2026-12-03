// The desktop app updating itself: the hub hands connected agents the newest release from releases/ in FILES (the
// routes' agent check is in routes.test.ts).
import { describe, expect, it } from 'vitest';
import type { FileBucket } from '../src/features/files/schema.ts';
import { getLatestReleaseUseCase } from '../src/features/releases/usecases/get-latest-release.ts';
import { readReleaseFileUseCase } from '../src/features/releases/usecases/read-release-file.ts';

const bucket = (files: Record<string, string | Uint8Array>): FileBucket => ({
  async get(key) {
    const v = files[key];
    if (v === undefined) return null;
    const bytes = typeof v === 'string' ? new TextEncoder().encode(v) : v;
    const body = new ReadableStream({
      start(c) {
        c.enqueue(bytes);
        c.close();
      },
    });
    return { body, size: bytes.length };
  },
  async put() {},
});
const PACKAGE = 'Clogo-Agent_0.3.1_aarch64.app.tar.gz';
const latest = JSON.stringify({
  version: '0.3.1',
  notes: 'tự thử lại mạng bị chặn',
  pub_date: '2026-12-03T00:00:00Z',
  platforms: { 'darwin-aarch64': { signature: 'c2ln', url: PACKAGE } },
});

describe('app tự cập nhật qua hub', () => {
  it('chưa phát hành bản nào: null (204); có rồi: bản mới nhất, link tải trỏ về hub', async () => {
    expect(await getLatestReleaseUseCase(bucket({}), 'https://hub.test')).toBeNull();
    expect(await getLatestReleaseUseCase(bucket({ 'releases/latest.json': latest }), 'https://hub.test')).toEqual({
      version: '0.3.1',
      notes: 'tự thử lại mạng bị chặn',
      pub_date: '2026-12-03T00:00:00Z',
      platforms: {
        'darwin-aarch64': { signature: 'c2ln', url: `https://hub.test/agent/app/files/${PACKAGE}` },
      },
    });
  });

  it('tải file của bản phát hành: chỉ file trong releases/, không phải latest.json', async () => {
    const files = bucket({
      [`releases/${PACKAGE}`]: new Uint8Array([1, 2, 3]),
      'releases/latest.json': latest,
      'items/vn/tiktok/1/page.json': '{}',
    });
    const got = await readReleaseFileUseCase(files, PACKAGE);
    expect(got.size).toBe(3);
    expect([...new Uint8Array(await new Response(got.body).arrayBuffer())]).toEqual([1, 2, 3]);
    for (const name of ['../items/vn/tiktok/1/page.json', 'latest.json', 'nope.tar.gz', '']) {
      await expect(readReleaseFileUseCase(files, name)).rejects.toMatchObject({ code: 'NOT_FOUND' });
    }
  });
});
