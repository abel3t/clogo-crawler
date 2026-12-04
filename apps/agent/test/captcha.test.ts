import { describe, expect, it, vi } from 'vitest';
import { CaptchaComputer, computerServer } from '../src/browser/captcha-computer.ts';
import type { TrialChrome } from '../src/experiments/chrome.ts';
import { proxyCandidates } from '../src/experiments/proxyscrape.ts';

function fakeChrome(loggedIn = false) {
  return {
    loggedIn: vi.fn(async () => loggedIn),
    evaluate: vi.fn(async () => ({ width: 1200, height: 800 })),
    send: vi.fn(async () => ({ data: 'cG5n' })),
  };
}

describe('bản thử captcha tách khỏi crawler', () => {
  it('không điều khiển khi đăng nhập, ngoài thử thách, sau khi dừng hoặc tọa độ sai', async () => {
    const chrome = fakeChrome(true);
    const computer = new CaptchaComputer(chrome as unknown as TrialChrome, async () => 'captcha');
    await expect(computer.call('click', { x: 20, y: 30 })).rejects.toThrow('đăng nhập');
    chrome.loggedIn.mockResolvedValue(false);
    await expect(computer.call('click', { x: -1, y: 30 })).rejects.toThrow('tọa độ');
    await expect(computer.call('drag', { fromX: 20, fromY: 30, toX: Number.NaN, toY: 40 })).rejects.toThrow('tọa độ');
    await expect(computer.call('evaluate', {})).rejects.toThrow('không được phép');
    const ready = new CaptchaComputer(chrome as unknown as TrialChrome, async () => 'ready');
    await expect(ready.call('click', { x: 20, y: 30 })).rejects.toThrow('ready');
    computer.active = false;
    await expect(computer.call('screenshot', {})).rejects.toThrow('đã dừng');
    expect(chrome.send).not.toHaveBeenCalled();
  });

  it('đổi tọa độ ảnh sang viewport và luôn thả chuột nếu kéo bị lỗi', async () => {
    const chrome = fakeChrome();
    chrome.send.mockRejectedValueOnce(new Error('không di chuột được'));
    const computer = new CaptchaComputer(chrome as unknown as TrialChrome, async () => 'captcha');
    await expect(computer.call('click', { x: 500, y: 250 })).rejects.toThrow();
    expect(chrome.send).toHaveBeenCalledWith('Input.dispatchMouseEvent', { type: 'mouseMoved', x: 600, y: 200 });
    chrome.send.mockClear();
    chrome.send
      .mockResolvedValueOnce({ data: '' })
      .mockResolvedValueOnce({ data: '' })
      .mockRejectedValueOnce(new Error('mất kết nối'));
    await expect(computer.call('drag', { fromX: 100, fromY: 100, toX: 200, toY: 100 })).rejects.toThrow('mất kết nối');
    expect(chrome.send).toHaveBeenLastCalledWith(
      'Input.dispatchMouseEvent',
      expect.objectContaining({ type: 'mouseReleased', buttons: 0 }),
    );
    computer.drags = 3;
    await expect(computer.call('drag', { fromX: 100, fromY: 100, toX: 200, toY: 100 })).rejects.toThrow('3 lần');
  });

  it('MCP cần token riêng và từ chối yêu cầu của web page dù biết token', async () => {
    const chrome = fakeChrome();
    const server = await computerServer(
      new CaptchaComputer(chrome as unknown as TrialChrome, async () => 'captcha'),
      '<html>fixture</html>',
    );
    try {
      const request = (token: string, origin?: string) =>
        fetch(`${server.url}/mcp`, {
          method: 'POST',
          headers: { authorization: `Bearer ${token}`, ...(origin ? { origin } : {}) },
          body: JSON.stringify({ jsonrpc: '2.0', id: 1, method: 'tools/list' }),
        });
      expect((await request('wrong')).status).toBe(403);
      expect((await request(server.token, 'https://shop.tiktok.com')).status).toBe(403);
      const response = await request(server.token);
      expect(response.status).toBe(200);
      expect((await response.json()).result.tools.map((tool: { name: string }) => tool.name)).toEqual([
        'screenshot',
        'click',
        'drag',
        'status',
      ]);
    } finally {
      server.close();
    }
  });

  it('chỉ nhận proxy công khai có giao thức, bỏ dữ liệu lỗi và địa chỉ mạng riêng', () => {
    expect(
      proxyCandidates(
        'http://1.2.3.4:8080\nsocks5://8.8.8.8:1080\nhttp://1.2.3.4:8080\nhttp://127.0.0.1:22\nhttp://192.168.1.2:80\nhttp://10.1.2.3:80\nhttp://100.64.1.2:80\nhttp://999.2.3.4:80\nhttp://user:pass@1.2.3.4:80\n<html>error</html>',
      ),
    ).toEqual(['http://1.2.3.4:8080', 'socks5://8.8.8.8:1080']);
  });
});
