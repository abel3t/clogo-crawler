// The agent as the desktop app runs it (apps/desktop starts this process and keeps it alive). It keeps the extension
// bridge up all the time (so Setup shows whether the extension runs), and runs the agent when the person presses
// Start. The app's screens talk to it on 127.0.0.1:47824, with the token the app gave it (CLOGO_UI_TOKEN) and only
// from the app's own webview origins.
import { spawn } from 'node:child_process';
import { cpSync, existsSync, readFileSync, rmSync } from 'node:fs';
import { createServer, type IncomingMessage, type ServerResponse } from 'node:http';
import { join } from 'node:path';
import {
  CLOGO_HOME,
  connectAgent,
  forgetToken,
  HubError,
  homePath,
  loadToken,
  type Runner,
  type RunnerEvent,
  saveSecret,
  type TaskPhase,
} from '@clogo-crawler/agent-core';
import type { AgentKind } from '@clogo-crawler/protocol';
import { AGENT_VERSION, assembleRunner, BROWSER_KINDS, browserNow, machineChecks } from './assemble.ts';
import { Bridge, EXTENSION_ID } from './browser/bridge.ts';
import { codexCaptchaSolver } from './browser/captcha-solver.ts';
import { Pace } from './browser/pace.ts';
import { type Capability, checkTools, type Tools } from './capabilities.ts';
import { type AgentConfig, DEFAULT_HUB, EXTENSION_SOURCE, HUBS, loadConfig, saveConfig } from './config.ts';
import { fileLog, LOG_FILE } from './logfile.ts';
import { NetworkGuard, type NetworkMode, PROXY_SECRET, parseProxy, startWarp, warpInstalled } from './network.ts';
import { moveOldPlaces } from './old-places.ts';
import { installPictures, picturesStatus, refreshPictureCode, removePictures } from './pictures-install.ts';

export const UI_PORT = 47824;
const TOKEN = process.env.CLOGO_UI_TOKEN ?? '';
if (TOKEN.length < 16) {
  console.error('CLOGO_UI_TOKEN missing: the desktop app starts this service');
  process.exit(1);
}
// The app's webview: Vite in development, Tauri's own origins once built.
const UI_ORIGINS = new Set(['http://localhost:1430', 'tauri://localhost', 'http://tauri.localhost']);

// Before the settings are read: they may still be in an old place.
const moved = moveOldPlaces(CLOGO_HOME);
let config: AgentConfig = loadConfig();

// --- what the screens show ------------------------------------------------------------------------------------------

type LogLine = { seq: number; at: number; text: string };
const logs: LogLine[] = [];
let seq = 0;
const toFile = fileLog(LOG_FILE);
const log = (text: string) => {
  logs.push({ seq: ++seq, at: Date.now(), text });
  if (logs.length > 500) logs.shift();
  console.log(text);
  toFile(text);
};

type Activity = {
  // Each running task and where it is (TaskPhase; null: just taken).
  running: Map<string, { kind: AgentKind; key: string; at: number; phase: TaskPhase | null; phaseAt: number }>;
  recent: RunnerEvent[];
  counts: Partial<Record<AgentKind, { done: number; failed: number }>>;
};
const activity: Activity = { running: new Map(), recent: [], counts: {} };
const onEvent = (e: RunnerEvent) => {
  const id = `${e.kind}:${e.key}`;
  if (e.type === 'start') activity.running.set(id, { kind: e.kind, key: e.key, at: e.at, phase: null, phaseAt: e.at });
  else if (e.type === 'phase') {
    const r = activity.running.get(id);
    if (r) activity.running.set(id, { ...r, phase: e.phase, phaseAt: e.at });
  } else if (e.type === 'dropped') activity.running.delete(id);
  else {
    activity.running.delete(id);
    activity.recent.unshift(e);
    activity.recent.length = Math.min(activity.recent.length, 50);
    const c = activity.counts[e.kind] ?? { done: 0, failed: 0 };
    if (e.type === 'done') c.done++;
    else c.failed++;
    activity.counts[e.kind] = c;
  }
};

let runner: Runner | null = null;
// Ends when the runner has stopped (and its tasks finished).
let runDone: Promise<void> = Promise.resolve();
let startedAt: number | null = null;
// Why the agent stopped on its own (the hub no longer knows this machine, or wants a newer agent), until it starts
// again or connects again.
let stopNote: string | null = null;
// The hub refused this agent as too old (PROTOCOL_OLD): the app updates itself, then takes work again.
let needsUpdate = false;
let checks: { at: number; list: Capability[]; tools: Tools } | null = null;
const recheck = () => {
  const tools = checkTools();
  checks = { at: Date.now(), list: machineChecks(bridge, net, tools), tools };
  return checks;
};

const extensionVersion = (dir: string) =>
  existsSync(join(dir, 'manifest.json'))
    ? (JSON.parse(readFileSync(join(dir, 'manifest.json'), 'utf8')) as { version: string }).version
    : null;
const SHIPPED = extensionVersion(EXTENSION_SOURCE);

// The extension folder Chrome loads from: brought up to date on start, so an older loaded extension reloads itself.
function saveExtension() {
  rmSync(config.extensionDir, { recursive: true, force: true });
  cpSync(EXTENSION_SOURCE, config.extensionDir, { recursive: true, filter: (f) => !f.endsWith('package.json') });
  return config.extensionDir;
}
if (existsSync(config.extensionDir) && extensionVersion(config.extensionDir) !== SHIPPED) {
  saveExtension();
  log(`extension trong ${config.extensionDir} đã cập nhật lên bản ${SHIPPED}`);
}

function openChromeExtensions() {
  if (process.platform === 'darwin') spawn('open', ['-a', 'Google Chrome', 'chrome://extensions'], { stdio: 'ignore' });
  else if (process.platform === 'win32')
    spawn('cmd', ['/c', 'start', 'chrome', 'chrome://extensions'], { stdio: 'ignore' });
  else spawn('google-chrome', ['chrome://extensions'], { stdio: 'ignore', detached: true }).unref();
}

let onConnect = () => {};
const bridge = new Bridge(log, () => onConnect(), SHIPPED);
bridge.solveCaptcha = codexCaptchaSolver(config.workDir, log);
const net = new NetworkGuard(() => config.network, log);
bridge.plan = () => net.plan();
bridge.pageGapMs = config.pageGapMs;
bridge.pace = new Pace(homePath('work', 'pace.json'), config.pagesPerDay);
// The chosen network, checked every 30 s: a WARP or proxy that stops stops the browser work until it is back.
// It also wakes the work when a network TikTok refused is due its next try.
let usableBefore = false;
const watchNetwork = async () => {
  await net.check().catch(() => null);
  const usable = net.usable();
  if (usable && !usableBefore) runner?.poke();
  usableBefore = usable;
};
setInterval(() => void watchNetwork(), 30_000);
void watchNetwork();

function state() {
  const saved = config.hub ? loadToken(config.hub) : null;
  checks ??= recheck();
  // The browser kinds change with the extension and the network, the rest only when rechecked (Codex, Claude take a
  // second).
  const browser = browserNow(bridge, net);
  const list = checks.list.map((c) =>
    BROWSER_KINDS.includes(c.kind) ? { ...c, ok: c.ok || browser.ok, why: browser.why } : c,
  );
  return {
    version: AGENT_VERSION,
    config,
    agentId: saved?.agentId ?? null,
    hubs: HUBS,
    defaultHub: HUBS[DEFAULT_HUB],
    stopNote,
    needsUpdate,
    extension: {
      id: EXTENSION_ID,
      shipped: SHIPPED,
      saved: existsSync(config.extensionDir),
      dir: config.extensionDir,
      connected: bridge.connected(),
      version: bridge.lastHello?.version ?? null,
      loggedIn: bridge.lastHello?.loggedIn ?? false,
      waiting: bridge.waiting,
    },
    // Pages opened today, the day's most, and a break under way (pace.ts).
    pace: {
      today: bridge.pace?.today() ?? 0,
      perDay: config.pagesPerDay,
      resting: bridge.pace?.resting() ?? null,
    },
    network: {
      ...net.status,
      ok: net.usable(),
      why: net.why(),
      blocked: net.blocked,
      blockedUntil: net.blockedUntil,
      warp: warpInstalled(),
    },
    checks: list,
    checkedAt: checks.at,
    // What the picture kinds need beyond this machine: the downloaded picture part, Codex and Claude on paid plans.
    pictures: picturesStatus(),
    tools: checks.tools,
    running: !!runner,
    // Stop pressed: taking nothing more, waiting for what runs to end.
    stopping: runner?.isStopping() ?? false,
    startedAt,
    tasks: [...activity.running.values()],
    recent: activity.recent,
    counts: activity.counts,
    lastLog: seq,
    // The whole log, on disk (the screens show the last lines only).
    logFile: LOG_FILE,
  };
}

// --- actions --------------------------------------------------------------------------------------------------------

// Also how a machine moves to another hub (staging → production, or a hub started afresh): one connected to several
// keeps a token for each, and uses the one it connected to last. `key`: the hub's key, traded for this machine's own
// token and not kept; left empty, a hub this machine already has a token for is switched to as it is.
async function connect(hub: string, name: string, key: string) {
  if (runner) throw new Error('đang nhận việc: bấm Dừng trước khi đổi hub');
  hub = hub.trim().replace(/\/$/, '');
  if (!/^https?:\/\/[^/\s]+$/.test(hub)) throw new Error('địa chỉ hub phải có dạng https://tên-miền');
  if (!key && !loadToken(hub)) throw new Error('cần key của hub (máy này chưa kết nối hub này lần nào)');
  if (key) {
    const agentId = await connectAgent(hub, name, key).catch((err) => {
      if (err instanceof HubError && err.code === 'KEY_WRONG') throw new Error('key không đúng với hub này');
      if (err instanceof HubError && err.code === 'RATE_LIMITED') throw new Error('thử sai nhiều quá: chờ một phút');
      throw err;
    });
    log(`đã kết nối hub ${hub}: agent ${agentId}`);
  } else log(`chuyển sang hub ${hub} (máy đã kết nối hub này trước đây)`);
  config = saveConfig({ hub, name });
  stopNote = null;
}

// Start pressed, or the app opening while it was taking work. One at a time: both can come at once.
let starting: Promise<void> | null = null;
function start() {
  starting ??= startRunner().finally(() => {
    starting = null;
  });
  return starting;
}

async function startRunner() {
  if (runner) return;
  const hub = config.hub;
  if (!hub) throw new Error('chưa có hub: kết nối trước');
  const saved = loadToken(hub);
  if (!saved) throw new Error('máy chưa được duyệt trên hub');
  const made = await assembleRunner({ hub, token: saved.token, config, bridge, net, log, onEvent });
  const current = made.runner;
  runner = current;
  startedAt = Date.now();
  stopNote = null;
  config = saveConfig({ keepRunning: true });
  onConnect = () => runner?.poke();
  log(
    `bắt đầu nhận việc: ${Object.entries(made.slots)
      .map(([k, n]) => `${k}×${n}`)
      .join(' ')}`,
  );
  runDone = current
    .run()
    .catch((err) => {
      log(`agent dừng vì lỗi: ${String(err).slice(0, 200)}`);
      if (!(err instanceof HubError)) return;
      // Not taken up again when the app opens: it would only fail the same way.
      if (err.code === 'AGENT_UNKNOWN') {
        forgetToken(hub);
        config = saveConfig({ keepRunning: false });
        stopNote = `Hub ${hub} không còn nhận ra máy này (máy bị thu hồi, hoặc hub đã làm lại từ đầu): kết nối lại ở bước 1.`;
      } else if (err.code === 'PROTOCOL_OLD') {
        // keepRunning stays: the app updates itself (it looks at once) and takes work again on the new version.
        needsUpdate = true;
        stopNote = 'Hub cần bản agent mới hơn: app đang tự cập nhật, xong sẽ nhận việc lại.';
      }
    })
    .finally(() => {
      runner = null;
      startedAt = null;
      log('đã dừng nhận việc');
    });
}

// Stop pressed: not taken up again when the app opens. `now`: what runs is handed back to the hub at once (ready for
// another agent, the attempt not counted) rather than let finish.
// What this machine can do changed (the picture part downloaded): the runner takes its kinds when it starts, so one
// taking work starts again once what runs is done.
async function restartForNewKinds() {
  checks = null;
  if (!runner) return;
  log('máy làm được thêm việc: nhận việc lại sau khi việc đang chạy xong');
  runner.stop();
  await runDone;
  await start();
}

async function stop(now: boolean) {
  config = saveConfig({ keepRunning: false });
  if (!runner) return;
  if (now) {
    log('dừng ngay: trả việc đang chạy về hub');
    await runner.release();
  } else {
    log('đang dừng: không nhận việc mới, chờ việc đang chạy xong');
    runner.stop();
  }
}

// --- the screens' API -----------------------------------------------------------------------------------------------

function readJson(req: IncomingMessage): Promise<Record<string, unknown>> {
  return new Promise((resolve) => {
    const chunks: Buffer[] = [];
    req.on('data', (c) => chunks.push(c));
    req.on('end', () => {
      try {
        resolve(JSON.parse(Buffer.concat(chunks).toString('utf8') || '{}'));
      } catch {
        resolve({});
      }
    });
  });
}

async function handle(req: IncomingMessage, res: ServerResponse) {
  const origin = req.headers.origin ?? '';
  const cors: Record<string, string> = UI_ORIGINS.has(origin)
    ? {
        'access-control-allow-origin': origin,
        'access-control-allow-headers': 'content-type, x-clogo-token',
        'access-control-allow-methods': 'GET, POST',
      }
    : {};
  const send = (status: number, body: unknown) => {
    res.writeHead(status, { 'content-type': 'application/json', ...cors });
    res.end(JSON.stringify(body));
  };
  if (req.method === 'OPTIONS') return send(204, {});
  if (!UI_ORIGINS.has(origin) || req.headers['x-clogo-token'] !== TOKEN) return send(403, { error: 'not the app' });
  const url = new URL(req.url ?? '/', 'http://127.0.0.1');
  const body = req.method === 'POST' ? await readJson(req) : {};
  try {
    switch (`${req.method} ${url.pathname}`) {
      case 'GET /ui/state':
        return send(200, state());
      case 'GET /ui/logs': {
        const after = Number(url.searchParams.get('after') ?? 0);
        return send(200, { lines: logs.filter((l) => l.seq > after) });
      }
      // Where the app looks for its own updates (src-tauri update_check): the hub this machine is connected to, with
      // its token (the hub hands releases to connected agents only). Null: not connected yet.
      case 'GET /ui/update/source': {
        const saved = config.hub ? loadToken(config.hub) : null;
        return send(200, config.hub && saved ? { hub: config.hub, token: saved.token } : null);
      }
      case 'POST /ui/connect':
        await connect(String(body.hub ?? ''), String(body.name ?? config.name), String(body.key ?? '').trim());
        return send(200, state());
      case 'POST /ui/start':
        await start();
        return send(200, state());
      case 'POST /ui/stop':
        await stop(body.now === true);
        return send(200, state());
      case 'POST /ui/config': {
        // The hub changes only by connecting again; keepRunning only by Start and Stop.
        const { hub: _hub, keepRunning: _keep, ...patch } = body as Partial<AgentConfig>;
        config = saveConfig(patch);
        bridge.pageGapMs = config.pageGapMs;
        if (bridge.pace) bridge.pace.perDay = config.pagesPerDay;
        checks = null;
        return send(200, state());
      }
      case 'POST /ui/recheck':
        checks = null;
        await net.check();
        return send(200, state());
      // The network for the browser work; a proxy's URL goes to the Keychain, never to agent.json.
      case 'POST /ui/network': {
        const mode = String(body.mode) as NetworkMode;
        if (!['none', 'direct', 'warp', 'proxy'].includes(mode)) throw new Error('mạng không hợp lệ');
        if (mode === 'proxy' && typeof body.proxyUrl === 'string' && body.proxyUrl.trim()) {
          parseProxy(body.proxyUrl);
          saveSecret(PROXY_SECRET, body.proxyUrl.trim());
        }
        config = saveConfig({ network: mode });
        net.retry();
        await net.check();
        checks = null;
        log(`mạng cho việc trình duyệt: ${net.status.why}`);
        runner?.poke();
        return send(200, state());
      }
      case 'POST /ui/network/warp-start':
        await startWarp();
        await net.check();
        runner?.poke();
        return send(200, state());
      case 'POST /ui/network/retry':
        net.retry();
        await net.check();
        runner?.poke();
        return send(200, state());
      // ~1 GB: answered at once, the screens follow its progress in the state.
      case 'POST /ui/pictures/install':
        void installPictures(log)
          .then(restartForNewKinds)
          .catch(() => {
            checks = null;
          });
        return send(200, state());
      case 'POST /ui/pictures/remove':
        if (runner) throw new Error('đang nhận việc: bấm Dừng trước khi gỡ bộ AI xử lý ảnh');
        removePictures();
        checks = null;
        log('đã gỡ bộ AI xử lý ảnh');
        return send(200, state());
      case 'POST /ui/extension/save':
        return send(200, { dir: saveExtension() });
      // chrome://extensions cannot be opened as a link: Chrome is asked to open it.
      case 'POST /ui/extension/open-chrome':
        openChromeExtensions();
        return send(200, { ok: true });
      default:
        return send(404, { error: 'not found' });
    }
  } catch (err) {
    log(String(err instanceof Error ? err.message : err));
    return send(400, { error: String(err instanceof Error ? err.message : err) });
  }
}

if (refreshPictureCode()) log('bộ AI xử lý ảnh: đã cập nhật theo bản app');
if (moved.length) log(`đã gom về ${CLOGO_HOME}: ${moved.join(', ')}`);
await bridge.start().catch((err) => log(`không mở được cổng cho extension: ${String(err).slice(0, 120)}`));
createServer((req, res) => void handle(req, res)).listen(UI_PORT, '127.0.0.1', () =>
  log(`agent ${AGENT_VERSION} sẵn sàng (giao diện ở cổng ${UI_PORT}, extension ở cổng 47823)`),
);

// Taking work when the app was last closed (or the machine went off): take it again. A task left unfinished then is
// handed back to the hub as the runner starts (agent-core runner, held/).
if (config.setupDone && config.keepRunning && config.hub && loadToken(config.hub)) {
  log('lần trước đang nhận việc: nhận tiếp');
  void start().catch((err) => log(`chưa nhận việc lại được: ${String(err instanceof Error ? err.message : err)}`));
}

// The app closing (it waits ~6 s before killing this process): what runs is handed back to the hub, not abandoned
// until its lease runs out. keepRunning is left as it is, so the app takes work again when it opens.
let closing = false;
const close = () => {
  if (closing) return;
  closing = true;
  void (runner?.release(4000) ?? Promise.resolve()).finally(() => process.exit(0));
};
for (const sig of ['SIGTERM', 'SIGINT'] as const) process.on(sig, close);
// The app gone without telling it (killed, crashed, restarted while developing): this process would go on taking work
// with no window to show it, and hold the ports the next start needs. Its parent changes when the app dies.
const parent = process.ppid;
setInterval(() => {
  if (process.ppid !== parent) {
    log('app đã đóng: trả việc về hub và tắt');
    close();
  }
}, 2000).unref();
