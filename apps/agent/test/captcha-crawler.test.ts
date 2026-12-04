import { afterEach, describe, expect, it, vi } from 'vitest';
// @ts-expect-error The extension ships plain JavaScript without a TypeScript build.
import { tryCaptchaAgent } from '../../extension/captcha.js';
import { Bridge, EXTENSION_ID } from '../src/browser/bridge.ts';
import { CaptchaSession } from '../src/browser/captcha-session.ts';
import { solveThreeTimes } from '../src/browser/captcha-solver.ts';

afterEach(() => {
  vi.unstubAllGlobals();
});

describe('captcha trong crawler', () => {
  it('thử tối đa 3 lần, kể cả agent lỗi; dừng sớm khi đã giải được', async () => {
    const session = new CaptchaSession();
    vi.spyOn(session, 'inspect').mockResolvedValue('captcha');
    const attempt = vi.fn(async () => {
      throw new Error('agent chưa giải được');
    });
    await solveThreeTimes(session, session.controller.signal, attempt, () => {});
    expect(attempt).toHaveBeenCalledTimes(3);
    attempt.mockReset();
    vi.mocked(session.inspect)
      .mockReset()
      .mockResolvedValueOnce('captcha')
      .mockResolvedValueOnce('captcha')
      .mockResolvedValueOnce('captcha')
      .mockResolvedValueOnce('ready');
    await solveThreeTimes(session, session.controller.signal, attempt, () => {});
    expect(attempt).toHaveBeenCalledTimes(2);
  });

  it('huỷ việc thì không thử lần tiếp theo, lệnh chờ và kết quả cũ đều mất hiệu lực', async () => {
    const session = new CaptchaSession();
    vi.spyOn(session, 'inspect').mockResolvedValue('captcha');
    const pending = session.send('Page.captureScreenshot');
    const command = session.take();
    const attempt = vi.fn(async () => {
      session.finish('cancelled');
    });
    const solving = solveThreeTimes(session, session.controller.signal, attempt, () => {});
    await expect(solving).rejects.toThrow();
    await expect(pending).rejects.toThrow('đã dừng');
    expect(attempt).toHaveBeenCalledTimes(1);
    expect(session.take()).toBeNull();
    expect(session.answer(command?.id ?? '', { data: 'old screenshot' })).toBe(false);
    expect(session.current(command?.id ?? '')).toBe(false);
    await expect(session.send('Input.dispatchMouseEvent', { type: 'mousePressed' })).rejects.toThrow('đã dừng');
  });

  it('kết thúc một lượt agent không huỷ phiên, nhưng vô hiệu lệnh của lượt đó', async () => {
    const session = new CaptchaSession();
    const stop = new AbortController();
    const pending = session.scoped(stop.signal).send('Page.captureScreenshot');
    session.take();
    stop.abort();
    await expect(pending).rejects.toThrow('đã dừng');
    expect(session.phase).toBe('agent');
    const state = session.inspect();
    const next = session.take();
    expect(next?.action).toEqual({ type: 'state' });
    session.answer(next?.id ?? '', 'captcha');
    expect(await state).toBe('captcha');
    session.finish('human');
  });

  it('ba lần thất bại → cùng việc chờ người giải → đọc trang tiếp sau khi người giải xong', async () => {
    const log = vi.fn();
    const bridge = new Bridge(log);
    const moves = vi.fn();
    bridge.solveCaptcha = (session, signal) =>
      solveThreeTimes(
        session,
        signal,
        async (browser) => {
          await browser.send('Input.dispatchMouseEvent', { type: 'mouseMoved', x: 100, y: 200 });
        },
        () => {},
      );
    await bridge.start(0);
    const ext = (path: string, body: object) =>
      fetch(`http://127.0.0.1:${bridge.port()}${path}`, {
        method: 'POST',
        headers: { origin: `chrome-extension://${EXTENSION_ID}`, 'content-type': 'application/json' },
        body: JSON.stringify(body),
      });
    try {
      const page = bridge.open('pdp', 'https://shop.tiktok.com/vn/pdp/1729575180679613130');
      const job = await (await ext('/ext/next', {})).json();
      expect(job.captchaAgent).toBe(true);
      await ext('/ext/captcha/start', { jobId: job.jobId });
      // A replay cannot create a second solver for the same page.
      await ext('/ext/captcha/start', { jobId: job.jobId });
      let phase = 'agent';
      for (let i = 0; i < 30 && phase === 'agent'; i++) {
        const next = await (await ext('/ext/captcha/next', { jobId: job.jobId })).json();
        phase = next.phase;
        if (next.command) {
          if (next.command.action.type === 'mouse') moves();
          await ext('/ext/captcha/result', {
            jobId: job.jobId,
            id: next.command.id,
            result: next.command.action.type === 'state' ? 'captcha' : {},
          });
        }
      }
      expect(phase).toBe('human');
      expect(moves).toHaveBeenCalledTimes(3);
      await ext('/ext/state', { jobId: job.jobId, waiting: 'captcha' });
      expect(bridge.waiting).toMatchObject({ what: 'captcha', url: job.url });
      const data = { finalUrl: job.url, router: '{}', pageText: 'Áo dài', cards: [] };
      await ext('/ext/result', { jobId: job.jobId, data });
      expect(await page).toEqual(data);
      expect(log).toHaveBeenCalledWith(`captcha: đã giải tay; crawler tiếp tục (${job.url})`);
      expect(bridge.waiting).toBeNull();
      expect((await (await ext('/ext/captcha/next', { jobId: job.jobId })).json()).phase).toBe('cancelled');
      expect((await ext('/ext/state', { jobId: job.jobId, waiting: 'captcha' })).status).toBe(409);
    } finally {
      bridge.stop();
    }
  });

  it.each([true, false])('chỉ ghi captcha đã qua khi Chrome đọc được trang, dữ liệu trả về: %s', async (readable) => {
    const log = vi.fn();
    const bridge = new Bridge(log);
    bridge.solveCaptcha = async (session) => {
      session.attempt = 2;
    };
    await bridge.start(0);
    const ext = (path: string, body: object) =>
      fetch(`http://127.0.0.1:${bridge.port()}${path}`, {
        method: 'POST',
        headers: { origin: `chrome-extension://${EXTENSION_ID}`, 'content-type': 'application/json' },
        body: JSON.stringify(body),
      });
    try {
      const url = 'https://shop.tiktok.com/vn/s?q=ao';
      const page = bridge.open('search', url);
      page.catch(() => {});
      const job = await (await ext('/ext/next', {})).json();
      await ext('/ext/captcha/start', { jobId: job.jobId });
      const next = await (await ext('/ext/captcha/next', { jobId: job.jobId })).json();
      await ext('/ext/captcha/result', { jobId: job.jobId, id: next.command.id, result: 'ready' });
      expect((await (await ext('/ext/captcha/next', { jobId: job.jobId })).json()).phase).toBe('done');
      const success = `captcha: đã qua sau lượt agent 2/3; crawler tiếp tục (${url})`;
      expect(log).not.toHaveBeenCalledWith(success);
      const outcome = readable
        ? { data: { finalUrl: url, router: '{}', pageText: 'Áo', cards: [] } }
        : { error: 'network' };
      await ext('/ext/result', { jobId: job.jobId, ...outcome });
      if (readable) {
        await expect(page).resolves.toHaveProperty('finalUrl', url);
        expect(log).toHaveBeenCalledWith(success);
      } else {
        await expect(page).rejects.toMatchObject({ reason: 'network' });
        expect(log).not.toHaveBeenCalledWith(success);
        expect(log).toHaveBeenCalledWith(`captcha: chưa qua (network) (${url})`);
      }
    } finally {
      bridge.stop();
    }
  });
});

describe('giao tab Chrome lại cho người dùng', () => {
  function extension(phase: 'human' | 'cancelled' = 'human', off: string | null = null) {
    const sendCommand = vi.fn(async () => ({}));
    const detach = vi.fn(async () => {});
    vi.stubGlobal('chrome', { debugger: { attach: vi.fn(async () => {}), sendCommand, detach } });
    let poll = 0;
    const post = vi.fn(async (path: string) => ({
      json: async () => {
        if (path === '/ext/captcha/start') return { phase: 'agent' };
        if (path === '/ext/captcha/next')
          return ++poll === 1
            ? {
                phase: 'agent',
                command: {
                  id: 'mouse',
                  expiresAt: Date.now() + 5000,
                  action: { type: 'mouse', event: { type: 'mousePressed', button: 'left', buttons: 1, x: 20, y: 30 } },
                },
              }
            : { phase };
        return { ok: true };
      },
    }));
    return {
      sendCommand,
      detach,
      ports: {
        post,
        inPage: vi.fn(async () => 'captcha'),
        loggedIn: vi.fn(async () => false),
        checkNetwork: vi.fn(async () => off),
      },
    };
  }

  it('thả chuột và ngắt debugger trước khi cho giải tay', async () => {
    const mock = extension();
    expect(await tryCaptchaAgent({ id: 7 }, { jobId: 'job', network: { mode: 'proxy' } }, mock.ports)).toBe(false);
    expect(mock.sendCommand).toHaveBeenLastCalledWith(
      { tabId: 7 },
      'Input.dispatchMouseEvent',
      expect.objectContaining({ type: 'mouseReleased', buttons: 0 }),
    );
    expect(mock.detach).toHaveBeenCalledWith({ tabId: 7 });
    expect(mock.sendCommand.mock.invocationCallOrder.at(-1)).toBeLessThan(mock.detach.mock.invocationCallOrder[0] ?? 0);
  });

  it('huỷ việc hoặc proxy hỏng thì dừng, không chuyển sang giải tay hay mạng khác', async () => {
    const cancelled = extension('cancelled');
    await expect(tryCaptchaAgent({ id: 7 }, { jobId: 'job' }, cancelled.ports)).rejects.toMatchObject({
      reason: 'error',
    });
    expect(cancelled.detach).toHaveBeenCalled();
    const network = extension('human', 'proxy hỏng');
    const plan = { mode: 'proxy' };
    await expect(tryCaptchaAgent({ id: 7 }, { jobId: 'job', network: plan }, network.ports)).rejects.toMatchObject({
      reason: 'network',
    });
    expect(network.ports.checkNetwork).toHaveBeenCalledWith(plan);
    expect(network.sendCommand).not.toHaveBeenCalled();
  });
});
