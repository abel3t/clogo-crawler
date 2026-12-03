// The network the browser work goes through (Settings → Mạng). Chosen by the person, never guessed: until one is
// chosen no TikTok page is opened, and a chosen WARP or proxy that stops working stops the browser work; nothing ever
// falls back to the machine's own connection. Only "direct" uses it, and only when chosen.
// The extension applies it to its own Chrome profile (chrome.proxy), so the rest of the machine is untouched, and
// checks before every page that it is in effect (extension/background.js ensureNetwork).
import { spawn } from 'node:child_process';
import { existsSync } from 'node:fs';
import { connect } from 'node:net';
import { loadSecret } from '@clogo-crawler/agent-core';

export type NetworkMode = 'none' | 'direct' | 'warp' | 'proxy';
export type ProxySpec = {
  scheme: 'http' | 'https' | 'socks4' | 'socks5';
  host: string;
  port: number;
  username?: string;
  password?: string;
};

// What the extension is told: the proxy to set (null: none, the profile goes direct), and what the page check must
// see on Cloudflare's trace: WARP on, or an address that is not this machine's own.
export type NetworkPlan = {
  mode: NetworkMode;
  proxy: ProxySpec | null;
  expect: { warp: 'on' } | { notIp: string } | null;
};

// Cloudflare WARP in proxy mode: a SOCKS5 server on this machine; the Mac's own traffic is untouched.
export const WARP_PROXY: ProxySpec = { scheme: 'socks5', host: '127.0.0.1', port: 40000 };
const WARP_CLI = ['/usr/local/bin/warp-cli', '/opt/homebrew/bin/warp-cli', '/usr/bin/warp-cli'];
export const PROXY_SECRET = 'proxy';

export function parseProxy(url: string): ProxySpec {
  const u = new URL(url.trim());
  const scheme = u.protocol.replace(':', '').replace('socks5h', 'socks5');
  if (!['http', 'https', 'socks4', 'socks5'].includes(scheme)) {
    throw new Error('proxy phải bắt đầu bằng http://, https://, socks4:// hoặc socks5://');
  }
  if (!u.port) throw new Error('proxy cần cổng, ví dụ socks5://1.2.3.4:1080');
  // Chrome sends no credentials to a SOCKS proxy: one that needs them would fail on every page.
  if (scheme.startsWith('socks') && u.username)
    throw new Error('Chrome không hỗ trợ SOCKS có mật khẩu: dùng proxy http(s)');
  return {
    scheme: scheme as ProxySpec['scheme'],
    host: u.hostname,
    port: Number(u.port),
    ...(u.username ? { username: decodeURIComponent(u.username) } : {}),
    ...(u.password ? { password: decodeURIComponent(u.password) } : {}),
  };
}

// "socks5://host:port", without the password: what the screens show.
export const proxyLabel = (p: ProxySpec) => `${p.scheme}://${p.host}:${p.port}${p.username ? ' (có mật khẩu)' : ''}`;

function portOpen(host: string, port: number, ms = 1500): Promise<boolean> {
  return new Promise((resolve) => {
    const s = connect({ host, port });
    const done = (ok: boolean) => {
      s.destroy();
      resolve(ok);
    };
    s.setTimeout(ms, () => done(false));
    s.once('connect', () => done(true));
    s.once('error', () => done(false));
  });
}

const warpCli = () => WARP_CLI.find((p) => existsSync(p)) ?? null;
// Offered as a choice only where it is installed: a friend's Mac without it sees the machine's own network and a proxy.
export const warpInstalled = () => warpCli() !== null;

function run(cmd: string, args: string[]): Promise<string> {
  return new Promise((resolve, reject) => {
    const child = spawn(cmd, args);
    let out = '';
    child.stdout.on('data', (b) => {
      out += b;
    });
    child.stderr.on('data', (b) => {
      out += b;
    });
    child.on('error', reject);
    child.on('close', (code) => (code === 0 ? resolve(out) : reject(new Error(out.trim() || `${cmd} ${code}`))));
  });
}

// Puts WARP in proxy mode and connects it (the person pressed "Bật WARP").
export async function startWarp(): Promise<void> {
  const cli = warpCli();
  if (!cli) throw new Error('chưa cài Cloudflare WARP (không thấy warp-cli)');
  await run(cli, ['mode', 'proxy']);
  await run(cli, ['connect']);
  for (let i = 0; i < 30 && !(await portOpen(WARP_PROXY.host, WARP_PROXY.port)); i++) {
    await new Promise((r) => setTimeout(r, 500));
  }
}

// This machine's own address, as Cloudflare sees it: a proxy's exit must differ from it.
async function ownIp(): Promise<string | null> {
  try {
    const res = await fetch('https://www.cloudflare.com/cdn-cgi/trace', { signal: AbortSignal.timeout(5000) });
    return (await res.text()).match(/^ip=(.+)$/m)?.[1] ?? null;
  } catch {
    return null;
  }
}

// How long browser work rests on a network TikTok refuses, before trying one page again: longer each time it is still
// refused, then every hour.
export const BLOCK_WAITS = [15 * 60_000, 30 * 60_000, 60 * 60_000];

export type NetworkStatus = { mode: NetworkMode; ok: boolean; why: string; label: string | null; checkedAt: number };

export class NetworkGuard {
  status: NetworkStatus = { mode: 'none', ok: false, why: 'chưa kiểm', label: null, checkedAt: 0 };
  // Set after TikTok refused this network a few times in a row ("not available in your country or region"). Browser
  // work rests until `until`, then one page tries again: refused again rests longer (BLOCK_WAITS), a page read clears
  // it. Choosing a network again or "Thử lại" clears it at once.
  private block: { why: string; until: number } | null = null;
  private blockRound = 0;
  private home: string | null = null;
  private regionStreak = 0;
  // A page refused for the network (the extension found it not in effect): browser work rests a while, rather than
  // failing every few seconds.
  private down: { why: string; until: number } | null = null;

  // `homeIp`: how this machine's own address is found (Cloudflare's trace; the tests give their own).
  constructor(
    private readonly mode: () => NetworkMode,
    private readonly log: (line: string) => void,
    private readonly homeIp: () => Promise<string | null> = ownIp,
    private readonly proxyUrl: () => string | null = () => loadSecret(PROXY_SECRET),
  ) {}

  proxy(): ProxySpec | null {
    const mode = this.mode();
    if (mode === 'warp') return WARP_PROXY;
    if (mode !== 'proxy') return null;
    const url = this.proxyUrl();
    try {
      return url ? parseProxy(url) : null;
    } catch {
      return null;
    }
  }

  plan(): NetworkPlan {
    const mode = this.mode();
    const proxy = this.proxy();
    const expect =
      mode === 'warp' ? { warp: 'on' as const } : mode === 'proxy' && this.home ? { notIp: this.home } : null;
    return { mode, proxy, expect };
  }

  // Browser work may run now.
  usable(now = Date.now()) {
    return this.status.ok && !this.blockedAt(now) && !(this.down && this.down.until > now);
  }

  // Why TikTok refuses this network, while browser work rests for it.
  get blocked() {
    return this.blockedAt(Date.now());
  }

  // When browser work tries this network again by itself (null: not blocked).
  get blockedUntil() {
    return this.blocked ? (this.block?.until ?? null) : null;
  }

  private blockedAt(now: number) {
    return this.block && this.block.until > now ? this.block.why : null;
  }

  // Why browser work does not run, for the screens.
  why(now = Date.now()) {
    const blocked = this.blockedAt(now);
    if (blocked && this.block)
      return `${blocked} (tự thử lại sau ${Math.ceil((this.block.until - now) / 60_000)} phút)`;
    if (this.down && this.down.until > now)
      return `${this.down.why} (thử lại sau ${Math.ceil((this.down.until - now) / 1000)} giây)`;
    return this.status.why;
  }

  async check(): Promise<NetworkStatus> {
    const mode = this.mode();
    const was = this.status.ok;
    let ok = false;
    let why: string;
    let label: string | null = null;
    if (mode === 'none') why = 'chưa chọn mạng cho việc trình duyệt (Cài đặt → Mạng)';
    else if (mode === 'direct') {
      ok = true;
      why = 'mạng trực tiếp của máy này (đã chọn)';
    } else {
      const p = this.proxy();
      if (!p) why = mode === 'proxy' ? 'chưa nhập proxy' : 'WARP chưa sẵn sàng';
      else {
        label = proxyLabel(p);
        this.home ??= await this.homeIp();
        ok = await portOpen(p.host, p.port);
        why = ok
          ? `${mode === 'warp' ? 'WARP' : 'proxy'} ${label}`
          : mode === 'warp'
            ? 'WARP chưa bật (bấm Bật WARP, hoặc mở app Cloudflare WARP)'
            : `không kết nối được proxy ${label}`;
      }
    }
    this.status = { mode, ok, why, label, checkedAt: Date.now() };
    if (was !== ok && mode !== 'none') this.log(ok ? `mạng sẵn sàng: ${why}` : `mạng không dùng được: ${why}`);
    return this.status;
  }

  // A browser task's outcome: three region blocks in a row mean this network is refused by TikTok; a page refused for
  // the network rests browser work 2 minutes.
  // `page`: the outcome of a product page (pdp, refresh), not a search. TikTok can refuse a network's product pages
  // while still showing it search results: a search that works must not clear a run of refused product pages, or the
  // guard never trips and the agent keeps opening pages it cannot read.
  noteOutcome(reason: string | null, detail = '', page = true, now = Date.now()) {
    if (reason === 'network') {
      this.down = { why: `mạng không có hiệu lực: ${detail}`, until: now + 2 * 60_000 };
      this.log(this.down.why);
    }
    if (reason === 'region_blocked') {
      this.regionStreak++;
      // A block whose rest is over: this page was the try, and one refusal is enough to rest again.
      const tried = this.block !== null && this.block.until <= now;
      if (tried || (this.regionStreak >= 3 && !this.blockedAt(now))) {
        const wait = BLOCK_WAITS[Math.min(this.blockRound, BLOCK_WAITS.length - 1)] ?? 60 * 60_000;
        this.blockRound++;
        this.block = {
          why: 'TikTok không cho mạng này xem trang ("not available in your country or region"): chọn mạng khác',
          until: now + wait,
        };
        this.log(`${this.block.why}; tự thử lại sau ${wait / 60_000} phút`);
      }
    } else if (reason === null && page) {
      this.regionStreak = 0;
      if (this.block) this.log('TikTok mở lại trang cho mạng này');
      this.block = null;
      this.blockRound = 0;
    }
  }

  retry() {
    this.block = null;
    this.blockRound = 0;
    this.down = null;
    this.regionStreak = 0;
  }
}
