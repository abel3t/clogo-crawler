// The agent's side of the Chrome extension (apps/extension): a small server on 127.0.0.1 the extension asks for pages
// to open and hands their data to. Only the extension with our fixed ID is answered: every call is a POST, on which
// Chrome sets the extension's Origin (a web page cannot claim it; on a GET Chrome sends no Origin at all). One page at
// a time: the extension opens them one by one.

import { randomUUID } from 'node:crypto';
import { createServer, type IncomingMessage, type Server, type ServerResponse } from 'node:http';
import type { Pace } from './pace.ts';

export const EXTENSION_ID = 'iffgdeohohjfbdngcobdahobcigmoflf';
export const BRIDGE_PORT = 47823;
// The extension says hello every 30 s (its alarm); past this it is taken as gone.
const SEEN_FOR_MS = 75_000;
// /ext/next waits this long for a page before answering "nothing".
const LONG_POLL_MS = 20_000;

export type PageKind = 'pdp' | 'search';
export type RawPage = {
  finalUrl: string;
  router: string | null;
  pageText: string;
  cards: {
    id: string;
    url: string;
    title: string | null;
    text: string;
    labels: string[];
    icons: string[];
    image: string | null;
  }[];
};
// `logged_in`: the profile is signed in to TikTok, and the extension refused to open the page with that account.
export type PageError = 'captcha' | 'region_blocked' | 'network' | 'logged_in' | 'timeout' | 'error';
export class PageFailed extends Error {
  constructor(
    readonly reason: PageError,
    detail?: string,
  ) {
    super(detail ?? reason);
  }
}

type Job = { jobId: string; kind: PageKind; url: string; taken: boolean };
type Waiting = { job: Job; resolve: (p: RawPage) => void; reject: (e: Error) => void; timer: NodeJS.Timeout };

export class Bridge {
  private server: Server | null = null;
  private readonly jobs: Waiting[] = [];
  private pollers: (() => void)[] = [];
  lastHello: { at: number; version: string; loggedIn: boolean } | null = null;

  // At least this long between two pages handed to the extension (one page after another, never a burst): a plain
  // rate limit, set in Settings (pageGapMs).
  pageGapMs = 5000;
  private lastHandedAt = 0;
  private gapMs = 0;
  // Varies the gap, takes breaks, caps the day (pace.ts); none in the tests that hand pages straight out.
  pace: Pace | null = null;

  // The network the extension must use (network.ts NetworkPlan), sent with every hello and every page.
  plan: () => unknown = () => null;

  // What the page the extension has open waits for (a captcha, a sign-in), for the app to show; null once it moved on.
  waiting: { url: string; what: string; since: number } | null = null;

  // `onConnect`: the extension (re)appeared, so the browser kinds can be asked for now. `expectedVersion`: the
  // extension this agent ships; an older one loaded in Chrome reloads itself from its folder (kept up to date by the
  // app), so nobody has to.
  constructor(
    private readonly log: (line: string) => void,
    private readonly onConnect: () => void = () => {},
    private readonly expectedVersion: string | null = null,
  ) {}

  // The extension is running in a Chrome on this computer (seen in the last ~75 s).
  connected(now = Date.now()) {
    return !!this.lastHello && now - this.lastHello.at < SEEN_FOR_MS;
  }

  // Why no page is handed out now though the extension runs: its profile is signed in to TikTok (crawling with an
  // account gets the account banned), or the machine rests (pace.ts). Null when pages may be opened.
  held(now = Date.now()): string | null {
    if (this.lastHello?.loggedIn) return 'LOGGED_IN';
    return this.pace?.resting(now) ?? null;
  }

  start(port = BRIDGE_PORT): Promise<void> {
    this.server = createServer((req, res) => void this.handle(req, res));
    return new Promise((resolve, reject) => {
      this.server?.once('error', reject);
      this.server?.listen(port, '127.0.0.1', () => resolve());
    });
  }

  stop() {
    this.server?.close();
  }

  // The port it listens on (the tests start it on a free one).
  port(): number {
    const addr = this.server?.address();
    return typeof addr === 'object' && addr ? addr.port : BRIDGE_PORT;
  }

  // Opens `url` in the extension's Chrome and returns the page's data; rejects with PageFailed. `timeoutMs` covers a
  // person solving a captcha (the extension waits for them up to 10 minutes). `signal`: the task was given up; a page
  // not yet handed out is never opened, and the answer to one already open is let go.
  open(kind: PageKind, url: string, opts: { timeoutMs?: number; signal?: AbortSignal } = {}): Promise<RawPage> {
    return new Promise((resolve, reject) => {
      const job: Job = { jobId: randomUUID(), kind, url, taken: false };
      const givenUp = () => new PageFailed('error', 'the task was given up');
      if (opts.signal?.aborted) return reject(givenUp());
      const timer = setTimeout(
        () => this.settle(job.jobId, new PageFailed('timeout', 'the extension did not answer')),
        opts.timeoutMs ?? 13 * 60_000,
      );
      this.jobs.push({ job, resolve, reject, timer });
      opts.signal?.addEventListener('abort', () => this.settle(job.jobId, givenUp()), { once: true });
      for (const wake of this.pollers.splice(0)) wake();
    });
  }

  private settle(jobId: string, out: RawPage | Error) {
    const i = this.jobs.findIndex((w) => w.job.jobId === jobId);
    if (i < 0) return;
    const [w] = this.jobs.splice(i, 1);
    if (!w) return;
    clearTimeout(w.timer);
    if (out instanceof Error) w.reject(out);
    else w.resolve(out);
  }

  private async handle(req: IncomingMessage, res: ServerResponse) {
    const send = (status: number, body?: unknown) => {
      res.writeHead(status, { 'content-type': 'application/json' });
      res.end(body === undefined ? '' : JSON.stringify(body));
    };
    if (req.method !== 'POST' || req.headers.origin !== `chrome-extension://${EXTENSION_ID}`) {
      return send(403, { error: 'not our extension' });
    }
    const body = req.method === 'POST' ? await readJson(req) : null;
    const path = (req.url ?? '').split('?')[0];
    if (path === '/ext/hello') {
      const b = body as { version?: string; loggedIn?: boolean };
      const wasConnected = this.connected();
      const wasLoggedIn = this.lastHello?.loggedIn;
      this.lastHello = { at: Date.now(), version: String(b.version ?? ''), loggedIn: !!b.loggedIn };
      if (wasConnected && wasLoggedIn !== !!b.loggedIn) {
        this.log(
          b.loggedIn ? 'profile vừa đăng nhập TikTok: ngừng mở trang' : 'profile đã đăng xuất TikTok: mở trang lại',
        );
      }
      if (!wasConnected) {
        this.log(`extension đã kết nối (bản ${b.version ?? '?'}, ${b.loggedIn ? 'đã' : 'chưa'} đăng nhập TikTok)`);
        this.onConnect();
      }
      return send(200, {
        ok: true,
        network: this.plan(),
        ...(this.expectedVersion ? { expectedVersion: this.expectedVersion } : {}),
      });
    }
    if (path === '/ext/next') {
      if (this.lastHello) this.lastHello.at = Date.now();
      const next = () => this.jobs.find((w) => !w.job.taken)?.job;
      let job = next();
      if (!job) {
        await new Promise<void>((resolve) => {
          const timer = setTimeout(resolve, LONG_POLL_MS);
          this.pollers.push(() => {
            clearTimeout(timer);
            resolve();
          });
        });
        job = next();
      }
      if (!job || this.held()) return send(204);
      const wait = this.lastHandedAt + this.gapMs - Date.now();
      if (wait > 0) await new Promise((r) => setTimeout(r, wait));
      // Taken by another poll while this one waited.
      if (job.taken) return send(204);
      this.lastHandedAt = Date.now();
      this.gapMs = this.pace ? this.pace.opened(this.pageGapMs, this.lastHandedAt) : this.pageGapMs;
      job.taken = true;
      this.log(`→ extension mở ${job.url}`);
      return send(200, { jobId: job.jobId, kind: job.kind, url: job.url, network: this.plan() });
    }
    if (path === '/ext/state') {
      const b = body as { jobId: string; waiting: string };
      const w = this.jobs.find((x) => x.job.jobId === b.jobId);
      this.waiting = { url: w?.job.url ?? '', what: b.waiting, since: Date.now() };
      this.log(`\u0007⚠ cần bạn: giải captcha trong Chrome (${w?.job.url ?? ''})`);
      return send(200, { ok: true });
    }
    if (path === '/ext/result') {
      const b = body as { jobId: string; data?: RawPage; error?: PageError; detail?: string };
      this.waiting = null;
      this.log(`← extension: ${b.data ? 'đã đọc trang' : `${b.error}${b.detail ? ` (${b.detail})` : ''}`}`);
      this.settle(b.jobId, b.data ? b.data : new PageFailed(b.error ?? 'error', b.detail));
      return send(200, { ok: true });
    }
    return send(404, { error: 'not found' });
  }
}

function readJson(req: IncomingMessage): Promise<unknown> {
  return new Promise((resolve) => {
    const chunks: Buffer[] = [];
    req.on('data', (c) => chunks.push(c));
    req.on('end', () => {
      try {
        resolve(JSON.parse(Buffer.concat(chunks).toString('utf8')));
      } catch {
        resolve(null);
      }
    });
  });
}
