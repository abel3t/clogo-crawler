// An agent put together from this machine's settings: what it can do, its executors and its runner. Shared by the
// CLI (cli.ts) and the desktop app's service (service.ts).
import { existsSync, readdirSync, rmSync, statSync } from 'node:fs';
import { join } from 'node:path';
import { type Executor, hubClient, Runner, type RunnerEvent } from '@clogo-crawler/agent-core';
import { type AgentKind, PROTOCOL_VERSION } from '@clogo-crawler/protocol';
import type { Bridge } from './browser/bridge.ts';
import { browserState, type Capability, capabilities, type Tools } from './capabilities.ts';
import type { AgentConfig } from './config.ts';
import { browserPage, browserSearch } from './executors/browser.ts';
import { imagesExecutor } from './executors/images.ts';
import { renderExecutor } from './executors/render.ts';
import { tryonExecutor } from './executors/tryon.ts';
import type { NetworkGuard } from './network.ts';
import { loadPipeline, type Models } from './pipeline.ts';

export const AGENT_VERSION = '0.3.4';
export const BROWSER_KINDS: AgentKind[] = ['search', 'pdp', 'refresh'];

export const browserNow = (bridge: Bridge, net: NetworkGuard) =>
  browserState({ connected: bridge.connected(), held: bridge.held() }, { usable: net.usable(), why: net.why() });

// What this machine can do, the extension and the network as they are now.
export function machineChecks(bridge: Bridge, net: NetworkGuard, tools?: Tools): Capability[] {
  return capabilities({ browser: browserNow(bridge, net), tools });
}

export async function assembleRunner(o: {
  hub: string;
  token: string;
  config: AgentConfig;
  bridge: Bridge;
  net: NetworkGuard;
  log: (line: string) => void;
  onEvent?: (e: RunnerEvent) => void;
  wanted?: AgentKind[];
  keepTaskDirs?: boolean;
}) {
  const usesBrowser = (k: AgentKind) => BROWSER_KINDS.includes(k);
  // The browser kinds count as possible here; they are asked for only while the extension runs (`available`).
  const caps = capabilities({ browser: { ok: true, why: 'qua extension' } });
  const able = caps
    .filter((c) => c.ok && (!o.wanted || o.wanted.includes(c.kind)) && (o.config.slots[c.kind] ?? 0) > 0)
    .map((c) => c.kind);
  if (!able.length) throw new Error('máy này không làm được loại việc nào (xem phần Thiết lập)');

  const dataDir = join(o.config.workDir, 'pipeline-data');
  removeLeftovers(dataDir);
  const p = await loadPipeline(
    dataDir,
    able.some((k) => !BROWSER_KINDS.includes(k)),
  );
  // The models load once, on the first task that needs them (a few seconds, ~1 GB of memory).
  let models: Promise<Models> | null = null;
  const getModels = () => {
    models ??= p.loadModels();
    return models;
  };
  const executors: Partial<Record<AgentKind, Executor>> = {
    search: browserSearch(p, o.bridge),
    pdp: browserPage(p, o.bridge),
    refresh: browserPage(p, o.bridge),
    images: imagesExecutor(p, getModels),
    render: renderExecutor(p, getModels),
    tryon: tryonExecutor(p),
  };
  const slots: Partial<Record<AgentKind, number>> = {};
  for (const k of able) slots[k] = o.config.slots[k] ?? 1;
  const runner = new Runner({
    hub: hubClient(o.hub, o.token),
    // The network as the guard last saw it, so the hub's list of agents says what each one crawls through.
    info: () => ({ version: AGENT_VERSION, protocol: PROTOCOL_VERSION, network: o.net.status.mode }),
    slots,
    executors,
    workDir: o.config.workDir,
    log: o.log,
    onEvent: (e) => {
      // Browser outcomes tell the guard whether TikTok refuses this network.
      if (usesBrowser(e.kind) && (e.type === 'done' || e.type === 'fail')) {
        o.net.noteOutcome(e.type === 'fail' ? e.reason : null, e.type === 'fail' ? e.detail : '', e.kind !== 'search');
      }
      o.onEvent?.(e);
    },
    keepTaskDirs: !!o.keepTaskDirs,
    available: (kind) => (usesBrowser(kind) ? browserNow(o.bridge, o.net).ok : true),
  });
  return { runner, slots, usesBrowser };
}

// What a task cut off mid-way left in the pipeline's data folder (a product's photos, drawings, try-on pictures, each
// removed once packed or used): a day old, it belongs to no task still running.
const LEFTOVER_MS = 24 * 3_600_000;
function removeLeftovers(dataDir: string, now = Date.now()) {
  for (const sub of ['images', 'renders', 'tryon']) {
    const dir = join(dataDir, sub);
    if (!existsSync(dir)) continue;
    for (const name of readdirSync(dir)) {
      const path = join(dir, name);
      if (now - statSync(path).mtimeMs > LEFTOVER_MS) rmSync(path, { recursive: true, force: true });
    }
  }
}
