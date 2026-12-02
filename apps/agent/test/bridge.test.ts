import { afterEach, describe, expect, it } from 'vitest';
import { Bridge, EXTENSION_ID, PageFailed } from '../src/browser/bridge.ts';

let bridge: Bridge;
afterEach(() => bridge?.stop());

const ext = (path: string, body?: unknown, origin = `chrome-extension://${EXTENSION_ID}`) =>
  fetch(`http://127.0.0.1:${bridge.port()}${path}`, {
    method: 'POST',
    headers: { origin, 'content-type': 'application/json' },
    body: JSON.stringify(body ?? {}),
  });

describe('cầu nối với extension', () => {
  it('chỉ trả lời đúng extension của mình; extension báo thì agent biết đang chạy, có đăng nhập TikTok không', async () => {
    bridge = new Bridge(() => {});
    await bridge.start(0);
    expect((await ext('/ext/hello', {}, 'https://evil.test')).status).toBe(403);
    // A GET (no Origin from Chrome) is never answered.
    expect((await fetch(`http://127.0.0.1:${bridge.port()}/ext/next`)).status).toBe(403);
    expect((await ext('/ext/hello', {}, 'chrome-extension://aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa')).status).toBe(403);
    expect(bridge.connected()).toBe(false);
    expect((await ext('/ext/hello', { version: '0.1.0', loggedIn: false })).status).toBe(200);
    expect(bridge.connected()).toBe(true);
    expect(bridge.lastHello).toMatchObject({ version: '0.1.0', loggedIn: false });
    expect(bridge.connected(Date.now() + 80_000)).toBe(false);
  });

  it('agent xin mở trang → extension nhận → trả dữ liệu trang; captcha không giải thì báo lỗi captcha', async () => {
    bridge = new Bridge(() => {});
    bridge.pageGapMs = 0;
    await bridge.start(0);
    const page = bridge.open('pdp', 'https://shop.tiktok.com/vn/pdp/x/1729575180679613130');
    const job = (await (await ext('/ext/next')).json()) as { jobId: string; kind: string; url: string };
    expect(job).toMatchObject({ kind: 'pdp', url: 'https://shop.tiktok.com/vn/pdp/x/1729575180679613130' });
    const data = { finalUrl: job.url, router: '{}', pageText: 'Áo len', cards: [] };
    await ext('/ext/result', { jobId: job.jobId, data });
    expect(await page).toEqual(data);

    const blocked = bridge.open('search', 'https://shop.tiktok.com/vn/s?q=ao');
    blocked.catch(() => {}); // checked below; handled now so the rejection is never unhandled
    const next = (await (await ext('/ext/next')).json()) as { jobId: string };
    await ext('/ext/state', { jobId: next.jobId, waiting: 'captcha' });
    await ext('/ext/result', { jobId: next.jobId, error: 'captcha' });
    await expect(blocked).rejects.toBeInstanceOf(PageFailed);
    await expect(blocked).rejects.toMatchObject({ reason: 'captcha' });
  });

  it('việc bị bỏ (mất lease, tắt app): trang chưa giao cho extension thì không bao giờ mở', async () => {
    bridge = new Bridge(() => {});
    bridge.pageGapMs = 0;
    await bridge.start(0);
    const stop = new AbortController();
    const dropped = bridge.open('pdp', 'https://shop.tiktok.com/vn/pdp/x/1', { signal: stop.signal });
    stop.abort();
    await expect(dropped).rejects.toMatchObject({ message: 'the task was given up' });
    const kept = bridge.open('pdp', 'https://shop.tiktok.com/vn/pdp/x/2');
    kept.catch(() => {}); // checked below
    const job = (await (await ext('/ext/next')).json()) as { jobId: string; url: string };
    expect(job.url).toBe('https://shop.tiktok.com/vn/pdp/x/2');
    await ext('/ext/result', { jobId: job.jobId, error: 'error' });
    await expect(kept).rejects.toBeInstanceOf(PageFailed);
  });
});

describe('giữ an toàn cho tài khoản TikTok', () => {
  it('profile đang đăng nhập TikTok thì không giao trang nào; đăng xuất thì giao lại', async () => {
    bridge = new Bridge(() => {});
    bridge.pageGapMs = 0;
    await bridge.start(0);
    await ext('/ext/hello', { version: '0.2.5', loggedIn: true });
    expect(bridge.held()).toBe('LOGGED_IN');
    const page = bridge.open('pdp', 'https://shop.tiktok.com/vn/pdp/x/1');
    page.catch(() => {}); // settled below
    expect((await ext('/ext/next')).status).toBe(204);
    await ext('/ext/hello', { version: '0.2.5', loggedIn: false });
    expect(bridge.held()).toBeNull();
    const job = (await (await ext('/ext/next')).json()) as { jobId: string; url: string };
    expect(job.url).toBe('https://shop.tiktok.com/vn/pdp/x/1');
    // Signed in again before the page came up: the extension refuses it.
    await ext('/ext/result', { jobId: job.jobId, error: 'logged_in' });
    await expect(page).rejects.toMatchObject({ reason: 'logged_in' });
  });
});
