import { type ChildProcess, spawn } from 'node:child_process';
import { existsSync, readFileSync, rmSync } from 'node:fs';
import { join } from 'node:path';

export const sleep = (ms: number) => new Promise<void>((resolve) => setTimeout(resolve, ms));

// A separate profile is required by Chrome's remote-debugging policy and keeps personal accounts out of the trial.
export class TrialChrome {
  private child: ChildProcess | null = null;
  private socket: WebSocket | null = null;
  private nextId = 0;
  private readonly pending = new Map<number, { resolve: (value: unknown) => void; reject: (err: Error) => void }>();
  private sessionId = '';

  async start(profile: string, proxy: string | null) {
    const executable =
      process.env.CLOGO_CHROME ??
      (process.platform === 'darwin'
        ? '/Applications/Google Chrome.app/Contents/MacOS/Google Chrome'
        : process.platform === 'win32'
          ? 'C:\\Program Files\\Google\\Chrome\\Application\\chrome.exe'
          : 'google-chrome');
    const portFile = join(profile, 'DevToolsActivePort');
    rmSync(portFile, { force: true });
    let launchError: Error | null = null;
    this.child = spawn(
      executable,
      [
        `--user-data-dir=${profile}`,
        '--remote-debugging-port=0',
        '--remote-debugging-address=127.0.0.1',
        '--no-first-run',
        '--no-default-browser-check',
        '--disable-extensions',
        ...(proxy ? [`--proxy-server=${proxy}`, '--proxy-bypass-list=127.0.0.1;localhost'] : ['--no-proxy-server']),
        'about:blank',
      ],
      { stdio: 'ignore' },
    );
    this.child.once('error', (err) => {
      launchError = err;
    });
    for (let i = 0; i < 100 && !existsSync(portFile); i++) {
      if (launchError) throw launchError;
      if (this.child.exitCode !== null) throw new Error('Chrome không khởi động; đóng Chrome thử trước đó rồi thử lại');
      await sleep(100);
    }
    if (!existsSync(portFile)) throw new Error('Chrome không mở cổng điều khiển trong 10 giây');
    const [port, path] = readFileSync(portFile, 'utf8').trim().split('\n');
    const socket = new WebSocket(`ws://127.0.0.1:${port}${path}`);
    this.socket = socket;
    socket.addEventListener('message', (event) => {
      const message = JSON.parse(String(event.data));
      const waiter = this.pending.get(message.id);
      if (!waiter) return;
      this.pending.delete(message.id);
      if (message.error) waiter.reject(new Error(message.error.message));
      else waiter.resolve(message.result);
    });
    socket.addEventListener('close', () => {
      for (const waiter of this.pending.values()) waiter.reject(new Error('Chrome đã đóng'));
      this.pending.clear();
    });
    await new Promise<void>((resolve, reject) => {
      socket.addEventListener('open', () => resolve(), { once: true });
      socket.addEventListener('error', () => reject(new Error('không kết nối được Chrome')), { once: true });
    });
    const { targetId } = await this.send<{ targetId: string }>('Target.createTarget', { url: 'about:blank' }, false);
    this.sessionId = (
      await this.send<{ sessionId: string }>('Target.attachToTarget', { targetId, flatten: true }, false)
    ).sessionId;
    await this.send('Page.enable');
  }

  send<T = unknown>(method: string, params: object = {}, inTab = true): Promise<T> {
    return new Promise((resolve, reject) => {
      const id = ++this.nextId;
      const timer = setTimeout(() => {
        this.pending.delete(id);
        reject(new Error(`Chrome quá hạn: ${method}`));
      }, 15_000);
      this.pending.set(id, {
        resolve: (value) => {
          clearTimeout(timer);
          resolve(value as T);
        },
        reject: (err) => {
          clearTimeout(timer);
          reject(err);
        },
      });
      this.socket?.send(JSON.stringify({ id, method, params, ...(inTab ? { sessionId: this.sessionId } : {}) }));
    });
  }

  async evaluate<T>(expression: string): Promise<T> {
    const result = await this.send<{ exceptionDetails?: unknown; result: { value: T } }>('Runtime.evaluate', {
      expression,
      returnByValue: true,
      awaitPromise: true,
    });
    if (result.exceptionDetails) throw new Error('không đọc được trang Chrome');
    return result.result.value;
  }

  async loggedIn() {
    const { cookies } = await this.send<{ cookies: { name: string; domain: string; value: string }[] }>(
      'Storage.getCookies',
      {},
      false,
    );
    return cookies.some(
      (cookie: { name: string; domain: string; value: string }) =>
        /(^|\.)tiktok\.com$/.test(cookie.domain) &&
        /^(sessionid|sessionid_ss|sid_tt)$/.test(cookie.name) &&
        cookie.value,
    );
  }

  async checkNetwork(url = 'https://www.cloudflare.com/cdn-cgi/trace') {
    const { frameTree } = await this.send<{ frameTree: { frame: { id: string } } }>('Page.getFrameTree');
    const { resource } = await this.send<{ resource: { success: boolean; httpStatusCode?: number; stream?: string } }>(
      'Network.loadNetworkResource',
      {
        frameId: frameTree.frame.id,
        url,
        options: { disableCache: true, includeCredentials: false },
      },
    );
    if (resource.stream) await this.send('IO.close', { handle: resource.stream });
    if (!resource.success || resource.httpStatusCode !== 200) throw new Error('mạng trong Chrome đã hỏng: dừng');
  }

  async navigate(url: string) {
    if (await this.loggedIn()) throw new Error('profile đang đăng nhập TikTok: dừng thử');
    const previous = await this.evaluate<string>('location.href');
    const result = await this.send<{ errorText?: string }>('Page.navigate', { url });
    if (result.errorText) throw new Error(`mạng Chrome lỗi: ${result.errorText}`);
    for (let i = 0; i < 120; i++) {
      await sleep(250);
      if (
        await this.evaluate<boolean>(
          `document.readyState === 'complete' && location.href !== 'about:blank' && (location.href !== ${JSON.stringify(previous)} || location.href === ${JSON.stringify(url)})`,
        )
      )
        return;
    }
    throw new Error('trang không tải xong trong 30 giây');
  }

  async close() {
    this.socket?.close();
    this.child?.kill('SIGTERM');
  }
}
