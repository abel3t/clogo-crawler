import { randomBytes } from 'node:crypto';
import { createServer, type IncomingMessage } from 'node:http';

export interface ComputerBrowser {
  loggedIn(): Promise<boolean>;
  evaluate<T>(expression: string): Promise<T>;
  send<T = unknown>(method: string, params?: object): Promise<T>;
}
const sleep = (ms: number) => new Promise<void>((resolve) => setTimeout(resolve, ms));

export type TrialState = 'captcha' | 'ready' | 'loading' | 'region_blocked';
const coordinate = { type: 'number', minimum: 0, maximum: 1000 };
const schema = (properties: object) => ({
  type: 'object',
  properties,
  required: Object.keys(properties),
  additionalProperties: false,
});
export const COMPUTER_TOOLS = [
  {
    name: 'screenshot',
    description: 'See the trial tab. Coordinates for click/drag are normalized 0..1000 across the full screenshot.',
    inputSchema: schema({}),
  },
  {
    name: 'click',
    description: 'Click the visible challenge in this tab only. Never click a login or navigation control.',
    inputSchema: schema({ x: coordinate, y: coordinate }),
  },
  {
    name: 'drag',
    description: 'Drag from one point to another, then release. At most three drags per trial.',
    inputSchema: schema({ fromX: coordinate, fromY: coordinate, toX: coordinate, toY: coordinate }),
  },
  { name: 'status', description: 'Read the independently checked challenge state.', inputSchema: schema({}) },
];

export class CaptchaComputer {
  calls = 0;
  drags = 0;
  active = true;
  // For the attempt's folder: each screenshot Codex saw, and each tool call with how long it took, so a failed
  // attempt shows what the challenge was and where the time went.
  onScreenshot: ((png: string) => void) | null = null;
  onCall: ((line: string) => void) | null = null;
  private busy = false;
  // How long each mouse event of the current call took, in seconds, for onCall.
  private steps: number[] = [];

  constructor(
    private readonly chrome: ComputerBrowser,
    private readonly inspect: () => Promise<TrialState>,
    private readonly maxDrags = 3,
    private readonly signal?: AbortSignal,
  ) {}

  async call(name: string, args: Record<string, unknown>) {
    if (this.busy) throw new Error('chỉ thực hiện một thao tác mỗi lần');
    this.busy = true;
    const started = Date.now();
    let outcome = 'error';
    try {
      const result = await this.execute(name, args);
      outcome = result.content.map((c) => ('text' in c ? c.text : c.type)).join(' ');
      return result;
    } catch (err) {
      outcome = String(err).slice(0, 120);
      throw err;
    } finally {
      this.busy = false;
      const steps = this.steps.length ? ` (chuột: ${this.steps.map((x) => x.toFixed(1)).join(' ')})` : '';
      this.steps = [];
      this.onCall?.(
        `${name} ${JSON.stringify(args)} ${((Date.now() - started) / 1000).toFixed(1)}s → ${outcome}${steps}`,
      );
    }
  }

  private async mouse(event: object) {
    const started = Date.now();
    try {
      return await this.chrome.send('Input.dispatchMouseEvent', event);
    } finally {
      this.steps.push((Date.now() - started) / 1000);
    }
  }

  private async execute(name: string, args: Record<string, unknown>) {
    if (!this.active || this.signal?.aborted || ++this.calls > 40)
      throw new Error('phiên giải đã dừng hoặc hết 40 thao tác');
    if (await this.chrome.loggedIn()) throw new Error('phát hiện đăng nhập TikTok: dừng');
    const state = await this.inspect();
    if (name === 'status') return { content: [{ type: 'text', text: state }] };
    if (name === 'screenshot') {
      const shot = await this.chrome.send<{ data: string }>('Page.captureScreenshot', {
        format: 'png',
        captureBeyondViewport: false,
      });
      this.onScreenshot?.(shot.data);
      return { content: [{ type: 'image', mimeType: 'image/png', data: shot.data }] };
    }
    if (state !== 'captcha') throw new Error(`không thao tác khi trạng thái là ${state}`);
    if (name !== 'click' && name !== 'drag') throw new Error('công cụ không được phép');
    const keys = name === 'click' ? ['x', 'y'] : ['fromX', 'fromY', 'toX', 'toY'];
    for (const key of keys) {
      const value = args[key];
      if (typeof value !== 'number' || !Number.isFinite(value) || value < 0 || value > 1000)
        throw new Error(`tọa độ sai: ${key}`);
    }
    if (name === 'drag' && ++this.drags > this.maxDrags) throw new Error(`đã thử kéo ${this.maxDrags} lần: dừng`);
    const viewport = await this.chrome.evaluate<{ width: number; height: number }>(
      '({width: innerWidth, height: innerHeight})',
    );
    const x = (value: unknown) => (Number(value) * viewport.width) / 1000;
    const y = (value: unknown) => (Number(value) * viewport.height) / 1000;
    const from = name === 'click' ? { x: x(args.x), y: y(args.y) } : { x: x(args.fromX), y: y(args.fromY) };
    const to = name === 'click' ? from : { x: x(args.toX), y: y(args.toY) };
    await this.mouse({ type: 'mouseMoved', ...from });
    await this.mouse({
      type: 'mousePressed',
      button: 'left',
      buttons: 1,
      clickCount: 1,
      ...from,
    });
    try {
      if (name === 'drag')
        for (let i = 1; i <= 20; i++) {
          if (!this.active || this.signal?.aborted) throw new Error('phiên giải đã dừng');
          await this.mouse({
            type: 'mouseMoved',
            button: 'left',
            buttons: 1,
            x: from.x + ((to.x - from.x) * i) / 20,
            y: from.y + ((to.y - from.y) * i) / 20,
          });
          await sleep(30);
        }
    } finally {
      await this.mouse({
        type: 'mouseReleased',
        button: 'left',
        buttons: 0,
        clickCount: 1,
        ...to,
      });
    }
    await sleep(1000);
    return { content: [{ type: 'text', text: await this.inspect() }] };
  }
}

async function jsonBody(req: IncomingMessage) {
  const chunks: Buffer[] = [];
  let bytes = 0;
  for await (const chunk of req) {
    bytes += chunk.length;
    if (bytes > 32_768) throw new Error('request quá lớn');
    chunks.push(chunk);
  }
  return JSON.parse(Buffer.concat(chunks).toString('utf8'));
}

// The token is per run; a web page cannot drive the browser through this loopback endpoint.
export async function computerServer(computer: CaptchaComputer, fixture?: string) {
  const token = randomBytes(32).toString('hex');
  const server = createServer(async (req, res) => {
    if (fixture && req.method === 'GET' && req.url === '/fixture') {
      res.writeHead(200, { 'content-type': 'text/html; charset=utf-8' });
      return res.end(fixture);
    }
    if (req.url !== '/mcp' || req.headers.authorization !== `Bearer ${token}` || req.headers.origin) {
      res.writeHead(403);
      return res.end();
    }
    if (req.method !== 'POST') {
      res.writeHead(405);
      return res.end();
    }
    let id: unknown = null;
    try {
      const message = await jsonBody(req);
      id = message.id;
      if (id === undefined) {
        res.writeHead(202);
        return res.end();
      }
      let result: unknown;
      if (message.method === 'initialize')
        result = {
          protocolVersion: '2024-11-05',
          capabilities: { tools: {} },
          serverInfo: { name: 'clogo-captcha-trial', version: '1.0.0' },
        };
      else if (message.method === 'ping') result = {};
      else if (message.method === 'tools/list') result = { tools: COMPUTER_TOOLS };
      else if (message.method === 'tools/call') {
        try {
          result = await computer.call(message.params?.name, message.params?.arguments ?? {});
        } catch (err) {
          result = { isError: true, content: [{ type: 'text', text: String(err) }] };
        }
      } else throw new Error('method không hỗ trợ');
      res.writeHead(200, { 'content-type': 'application/json' });
      res.end(JSON.stringify({ jsonrpc: '2.0', id, result }));
    } catch (err) {
      res.writeHead(400, { 'content-type': 'application/json' });
      res.end(JSON.stringify({ jsonrpc: '2.0', id, error: { code: -32600, message: String(err) } }));
    }
  });
  await new Promise<void>((resolve, reject) => {
    server.once('error', reject);
    server.listen(0, '127.0.0.1', resolve);
  });
  const address = server.address();
  if (!address || typeof address === 'string') throw new Error('không mở được cổng MCP');
  return {
    url: `http://127.0.0.1:${address.port}`,
    token,
    close: () => {
      server.closeAllConnections();
      server.close();
    },
  };
}
