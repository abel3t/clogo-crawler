import { describe, expect, it } from 'vitest';
import worker from '../src/index.ts';

// Only what these routes reach before a use-case: the per-IP limit, here 2 a run.
const limiter = () => {
  let left = 2;
  return { limit: async () => ({ success: left-- > 0 }) };
};
let env = { OPEN_LIMIT: limiter() } as unknown as Env;
const call = (path: string, init?: RequestInit) =>
  worker.fetch(new Request(`http://hub.test${path}`, init), env, {} as ExecutionContext);

describe('routes', () => {
  it('GET /health trả phiên bản giao thức để agent biết có nói chuyện được không', async () => {
    const res = await call('/health');
    expect(res.status).toBe(200);
    expect(await res.json()).toEqual({ ok: true, protocol: 2 });
  });

  it('đường dẫn lạ: 404 kèm mã lỗi; body không phải JSON: INVALID', async () => {
    expect(await (await call('/nope')).json()).toEqual({ error: { code: 'NOT_FOUND', message: 'not found' } });
    const res = await call('/agent/connect', { method: 'POST', body: 'x' });
    expect(res.status).toBe(400);
    expect(await res.json()).toEqual({ error: { code: 'INVALID', message: 'body is invalid' } });
  });

  it('kết nối: quá nhiều lần từ một IP thì 429 (không đoán key được, không ghi gì vào D1)', async () => {
    env = { OPEN_LIMIT: limiter() } as unknown as Env;
    const ask = () => call('/agent/connect', { method: 'POST', body: 'x' });
    expect((await ask()).status).toBe(400);
    expect((await ask()).status).toBe(400);
    const res = await ask();
    expect(res.status).toBe(429);
    expect(await res.json()).toMatchObject({ error: { code: 'RATE_LIMITED' } });
  });

  it('việc quản trị cần đúng key của hub', async () => {
    env = { OPEN_LIMIT: limiter(), HUB_KEY: 'k'.repeat(40) } as unknown as Env;
    const sync = (key?: string) =>
      call('/admin/keywords/sync', { method: 'POST', headers: key ? { authorization: `Bearer ${key}` } : {} });
    for (const res of [await sync(), await sync('k'.repeat(39))]) {
      expect(res.status).toBe(401);
      expect(await res.json()).toMatchObject({ error: { code: 'KEY_WRONG' } });
    }
  });

  it('bản cập nhật app chỉ cho agent đã kết nối', async () => {
    env = { OPEN_LIMIT: limiter() } as unknown as Env;
    for (const path of ['/agent/app/latest', '/agent/app/files/Clogo-Agent_0.3.1_aarch64.app.tar.gz']) {
      const res = await call(path);
      expect(res.status).toBe(401);
      expect(await res.json()).toMatchObject({ error: { code: 'AGENT_UNKNOWN' } });
    }
  });

  it('export chỉ cho backend, bằng key riêng (không phải key của hub)', async () => {
    env = { OPEN_LIMIT: limiter(), HUB_KEY: 'h'.repeat(40), EXPORT_KEY: 'e'.repeat(40) } as unknown as Env;
    const items = (key?: string) => call('/export/items', key ? { headers: { authorization: `Bearer ${key}` } } : {});
    for (const res of [await items(), await items('h'.repeat(40))]) {
      expect(res.status).toBe(401);
      expect(await res.json()).toMatchObject({ error: { code: 'KEY_WRONG' } });
    }
  });
});
