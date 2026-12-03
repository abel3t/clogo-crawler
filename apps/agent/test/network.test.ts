import { createServer, type Server } from 'node:net';
import { afterEach, describe, expect, it } from 'vitest';
import { NetworkGuard, type NetworkMode, parseProxy } from '../src/network.ts';

let server: Server | null = null;
afterEach(() => server?.close());
const listen = () =>
  new Promise<number>((resolve) => {
    const s = createServer((c) => c.end());
    server = s;
    s.listen(0, '127.0.0.1', () => resolve((s.address() as { port: number }).port));
  });

const guard = (mode: NetworkMode, proxyUrl: string | null = null) =>
  new NetworkGuard(
    () => mode,
    () => {},
    async () => '203.0.113.7',
    () => proxyUrl,
  );

describe('mạng cho việc trình duyệt', () => {
  it('đọc proxy; SOCKS có mật khẩu bị từ chối vì Chrome không gửi được', () => {
    expect(parseProxy('http://u:p%40ss@10.0.0.1:8080')).toEqual({
      scheme: 'http',
      host: '10.0.0.1',
      port: 8080,
      username: 'u',
      password: 'p@ss',
    });
    expect(parseProxy('socks5h://127.0.0.1:40000')).toMatchObject({ scheme: 'socks5', port: 40000 });
    expect(() => parseProxy('socks5://u:p@1.2.3.4:1080')).toThrow(/SOCKS có mật khẩu/);
    expect(() => parseProxy('ftp://1.2.3.4:21')).toThrow();
    expect(() => parseProxy('http://1.2.3.4')).toThrow(/cổng/);
  });

  it('chưa chọn thì không dùng được; trực tiếp chỉ khi chọn; extension được bảo khoá hay đi thẳng', async () => {
    const none = guard('none');
    await none.check();
    expect(none.usable()).toBe(false);
    expect(none.plan()).toEqual({ mode: 'none', proxy: null, expect: null });
    const direct = guard('direct');
    await direct.check();
    expect(direct.usable()).toBe(true);
    expect(direct.plan()).toEqual({ mode: 'direct', proxy: null, expect: null });
  });

  it('proxy: dùng được khi cổng mở, và trang phải ra bằng IP khác IP nhà; proxy tắt thì dừng, không đi mạng nhà', async () => {
    const port = await listen();
    const up = guard('proxy', `http://127.0.0.1:${port}`);
    await up.check();
    expect(up.usable()).toBe(true);
    expect(up.plan()).toEqual({
      mode: 'proxy',
      proxy: { scheme: 'http', host: '127.0.0.1', port },
      expect: { notIp: '203.0.113.7' },
    });
    server?.close();
    server = null;
    await up.check();
    expect(up.usable()).toBe(false);
    expect(up.status.why).toMatch(/không kết nối được proxy/);
    // WARP: its SOCKS, and the trace must say warp=on.
    expect(guard('warp').plan()).toMatchObject({ proxy: { scheme: 'socks5', port: 40000 }, expect: { warp: 'on' } });
  });

  it('TikTok chặn vùng 3 lần liên tiếp thì ngừng mạng này cho tới khi thử lại; một trang đọc được thì đếm lại', async () => {
    const g = guard('direct');
    await g.check();
    g.noteOutcome('region_blocked');
    g.noteOutcome('region_blocked');
    g.noteOutcome(null);
    g.noteOutcome('region_blocked');
    g.noteOutcome('region_blocked');
    expect(g.usable()).toBe(true);
    g.noteOutcome('region_blocked');
    expect(g.usable()).toBe(false);
    expect(g.blocked).toMatch(/chọn mạng khác/);
    g.retry();
    expect(g.usable()).toBe(true);
  });

  it('mạng bị chặn vùng tự thử lại sau 15, 30, rồi 60 phút; một trang đọc được thì gỡ chặn', async () => {
    const g = guard('direct');
    await g.check();
    const t0 = Date.now();
    const min = 60_000;
    for (let i = 0; i < 3; i++) g.noteOutcome('region_blocked', '', true, t0);
    expect(g.usable(t0)).toBe(false);
    expect(g.why(t0)).toMatch(/tự thử lại sau 15 phút/);
    expect(g.usable(t0 + 15 * min)).toBe(true);
    // The try is refused: one page is enough to rest again, longer.
    g.noteOutcome('region_blocked', '', true, t0 + 15 * min);
    expect(g.usable(t0 + 15 * min + 1)).toBe(false);
    expect(g.usable(t0 + 45 * min)).toBe(true);
    g.noteOutcome('region_blocked', '', true, t0 + 45 * min);
    expect(g.usable(t0 + 104 * min)).toBe(false);
    expect(g.usable(t0 + 105 * min)).toBe(true);
    g.noteOutcome('region_blocked', '', true, t0 + 105 * min);
    expect(g.usable(t0 + 165 * min), 'then every hour').toBe(true);
    // Pages refused while it rests (opened before it) do not push the try further away.
    g.noteOutcome('region_blocked', '', true, t0 + 106 * min);
    expect(g.usable(t0 + 165 * min)).toBe(true);
    // A page read: the network works again, and the next block starts at 15 minutes.
    g.noteOutcome(null, '', true, t0 + 165 * min);
    expect(g.usable(t0 + 165 * min)).toBe(true);
    const t1 = t0 + 200 * min;
    g.noteOutcome('region_blocked', '', true, t1);
    expect(g.usable(t1), 'three in a row again before it rests').toBe(true);
    g.noteOutcome('region_blocked', '', true, t1);
    g.noteOutcome('region_blocked', '', true, t1);
    expect(g.usable(t1 + 14 * min)).toBe(false);
    expect(g.usable(t1 + 15 * min)).toBe(true);
  });

  it('trang tìm kiếm vẫn mở được không xoá chuỗi trang sản phẩm bị chặn vùng', async () => {
    const g = guard('warp');
    await g.check();
    g.noteOutcome('region_blocked');
    g.noteOutcome(null, '', false);
    g.noteOutcome('region_blocked');
    g.noteOutcome(null, '', false);
    g.noteOutcome('region_blocked');
    expect(g.blocked).toMatch(/chọn mạng khác/);
  });

  it('trang bị từ chối vì mạng không có hiệu lực: nghỉ việc trình duyệt 2 phút, rồi chạy lại', async () => {
    const g = guard('direct');
    await g.check();
    g.noteOutcome('network', 'trang sẽ đi bằng mạng của máy');
    expect(g.usable()).toBe(false);
    expect(g.why()).toMatch(/mạng không có hiệu lực: trang sẽ đi bằng mạng của máy \(thử lại sau 1\d\d giây\)/);
    expect(g.usable(Date.now() + 121_000)).toBe(true);
  });
});
