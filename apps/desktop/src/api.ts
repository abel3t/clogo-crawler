// The agent service the app started (src-tauri/src/lib.rs): its address and the token it was given, then plain HTTP.
import { invoke } from '@tauri-apps/api/core';
import { useEffect, useRef, useState } from 'react';

export type Kind = 'search' | 'pdp' | 'refresh' | 'images' | 'render' | 'tryon';
export type NetworkMode = 'none' | 'direct' | 'warp' | 'proxy';
export type TaskPhase = 'download' | 'work' | 'upload' | 'report';

export type Config = {
  hub: string | null;
  name: string;
  network: NetworkMode;
  pageGapMs: number;
  pagesPerDay: number;
  slots: Partial<Record<Kind, number>>;
  workDir: string;
  extensionDir: string;
  keepRunning: boolean;
  // The setup guide was finished on this machine (agent config.ts).
  setupDone: boolean;
};

export type TaskEvent =
  | { type: 'done'; kind: Kind; key: string; at: number; accepted: boolean }
  | { type: 'fail'; kind: Kind; key: string; at: number; reason: string; detail: string };

export type AgentState = {
  version: string;
  config: Config;
  agentId: string | null;
  // The deployed hubs (production, staging) and a local one, by name.
  hubs: Record<string, string>;
  // Where a new machine connects unless the person picks another.
  defaultHub: string;
  stopNote: string | null;
  extension: {
    id: string;
    shipped: string | null;
    saved: boolean;
    dir: string;
    connected: boolean;
    version: string | null;
    loggedIn: boolean;
    waiting: { url: string; what: string; since: number; attempt?: number } | null;
  }; // Pages opened today, the day's most, and a break under way (agent pace.ts).
  pace: { today: number; perDay: number; resting: string | null };

  network: {
    mode: NetworkMode;
    ok: boolean;
    why: string;
    label: string | null;
    checkedAt: number;
    blocked: string | null;
    // When the agent tries the blocked network again by itself (ms).
    blockedUntil: number | null;
    // Cloudflare WARP is installed on this machine.
    warp: boolean;
  };
  checks: { kind: Kind; ok: boolean; why: string }[];
  checkedAt: number;
  // The picture part (agent pictures-install.ts): repo (run from the repository: always there), unsupported (not an
  // Apple silicon Mac), missing, installing, ready, outdated (to download again after an app update).
  pictures: {
    state: 'repo' | 'unsupported' | 'missing' | 'installing' | 'ready' | 'outdated';
    step?: 'libs' | 'models';
    mb?: number;
    expectedMb?: number;
    error?: string | null;
  };
  // Codex and Claude Code, signed in on a paid plan.
  tools: { codex: { ok: boolean; why: string }; claude: { ok: boolean; why: string } };
  running: boolean;
  stopping: boolean;
  startedAt: number | null;
  // Where each task is (agent-core TaskPhase); null: just taken.
  tasks: { kind: Kind; key: string; at: number; phase: TaskPhase | null; phaseAt: number }[];
  recent: TaskEvent[];
  counts: Partial<Record<Kind, { done: number; failed: number }>>;
  lastLog: number;
  // The whole log on disk, rotated (the screen shows the last lines).
  logFile: string;
  // The hub wants a newer agent (PROTOCOL_OLD): the app looks for its update more often.
  needsUpdate: boolean;
};

type Info = { port: number; token: string; error: string | null };
let info: Promise<Info> | null = null;
const serviceInfo = () => {
  info ??= invoke<Info>('service_info');
  return info;
};

export async function call<T>(method: 'GET' | 'POST', path: string, body?: unknown): Promise<T> {
  const { port, token } = await serviceInfo();
  const res = await fetch(`http://127.0.0.1:${port}${path}`, {
    method,
    headers: { 'content-type': 'application/json', 'x-clogo-token': token },
    ...(body === undefined ? {} : { body: JSON.stringify(body) }),
  });
  const json = (await res.json()) as T & { error?: string };
  if (!res.ok) throw new Error(json.error ?? `HTTP ${res.status}`);
  return json;
}

export const restartService = () => {
  info = null;
  return invoke('service_restart');
};

// The service's state, read every second and a half; `error` while it cannot be reached (starting, or stopped).
export function useAgentState() {
  const [state, setState] = useState<AgentState | null>(null);
  const [error, setError] = useState<string | null>(null);
  const timer = useRef<number>(0);
  useEffect(() => {
    let alive = true;
    const tick = async () => {
      try {
        const s = await call<AgentState>('GET', '/ui/state');
        if (!alive) return;
        setState(s);
        setError(null);
      } catch (err) {
        const started = await serviceInfo().catch(() => null);
        if (alive) setError(started?.error ?? String(err instanceof Error ? err.message : err));
      }
      if (alive) timer.current = window.setTimeout(tick, 1500);
    };
    void tick();
    return () => {
      alive = false;
      window.clearTimeout(timer.current);
    };
  }, []);
  return { state, error, refresh: (s: AgentState) => setState(s) };
}

// The app updating itself (src-tauri update_check / update_install): asked of the hub this machine is connected to.
// `check` downloads a newer release before answering; null: none newer, or not connected yet.
export type AppUpdate = { version: string; notes: string | null };
export const appUpdate = {
  check: async () => {
    const source = await call<{ hub: string; token: string } | null>('GET', '/ui/update/source');
    return source ? invoke<AppUpdate | null>('update_check', source) : null;
  },
  install: () => invoke<void>('update_install'),
};

// Whether the app opens when the person logs in to this machine (src-tauri/src/lib.rs).
export const loginItem = {
  get: () => invoke<boolean>('login_item_get'),
  set: (on: boolean) => invoke<boolean>('login_item_set', { on }),
};

export type LogLine = { seq: number; at: number; text: string };
