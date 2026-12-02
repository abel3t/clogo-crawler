// This machine's agent settings: ~/.clogo-crawler/config.json (agent-core home.ts). Written by the desktop app's Settings screen,
// read by the CLI too. No secret here: the hub token is in the Keychain (agent-core token-store), and no TikTok
// password is kept anywhere (the person signs in by hand in the crawler's Chrome profile).
import { existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { hostname } from 'node:os';
import { dirname, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { homePath } from '@clogo-crawler/agent-core';
import type { AgentKind } from '@clogo-crawler/protocol';
import type { NetworkMode } from './network.ts';

export type AgentConfig = {
  hub: string | null;
  name: string;
  // The network the browser work goes through (network.ts). 'none' until the person picks one: no page is opened.
  // A proxy's URL is in the Keychain (secret "proxy"), not here.
  network: NetworkMode;
  // At least this long between two TikTok pages (ms); pace.ts makes it up to 2.4 times that, at random.
  pageGapMs: number;
  // TikTok pages this machine opens in a day at most (pace.ts).
  pagesPerDay: number;
  // Tasks of each kind at once; 0 = never this kind on this machine.
  slots: Partial<Record<AgentKind, number>>;
  workDir: string;
  // Where the Chrome extension is kept for "Load unpacked"; the app keeps it up to date there.
  extensionDir: string;
  // Taking work when the app was last closed (or the machine went off): it takes work again as soon as it opens.
  // Set by Start, cleared by Stop.
  keepRunning: boolean;
  // The setup guide was finished on this machine: until then the app shows it, and takes no work on opening. Kept here
  // rather than in the window, so every build of the app on this machine sees the same.
  setupDone: boolean;
};

// The deployed hubs (apps/hub/wrangler.jsonc): production for real work, staging to try a hub change first, local for
// `pnpm dev:hub`. Any other address can still be typed.
export const HUBS = {
  production: 'https://clogo-crawler-hub.efashion-api.workers.dev',
  staging: 'https://clogo-crawler-hub-staging.efashion-api.workers.dev',
  local: 'http://localhost:8787',
} as const;

// The hub a new machine connects to unless the person picks another (Settings → Advanced): staging while production
// is not running yet; production then. One place to change.
export const DEFAULT_HUB: keyof typeof HUBS = 'staging';

// CLOGO_AGENT_CONFIG: another file (tests, a second agent on the same machine).
export const CONFIG_FILE = process.env.CLOGO_AGENT_CONFIG ?? homePath('config.json');

// The extension as shipped with this agent (apps/extension).
export const EXTENSION_SOURCE = resolve(dirname(fileURLToPath(import.meta.url)), '../../extension');

// The browser kinds one page at a time each: the extension opens pages one by one.
export const DEFAULT_SLOTS: Partial<Record<AgentKind, number>> = {
  search: 1,
  pdp: 1,
  refresh: 1,
  images: 2,
  render: 3,
  tryon: 2,
};

export const defaults = (): AgentConfig => ({
  hub: null,
  name: hostname().replace(/\.local$/, ''),
  network: 'none',
  pageGapMs: 5000,
  pagesPerDay: 400,
  slots: DEFAULT_SLOTS,
  workDir: homePath('work'),
  // Chrome loads it from here each time it starts ("Load unpacked" once), so it must stay.
  extensionDir: homePath('extension'),
  keepRunning: false,
  setupDone: false,
});

export function loadConfig(): AgentConfig {
  const saved = existsSync(CONFIG_FILE) ? (JSON.parse(readFileSync(CONFIG_FILE, 'utf8')) as Partial<AgentConfig>) : {};
  const base = defaults();
  // Settings an older version kept: crawling never uses a TikTok account now.
  const { tiktokLogin: _l, tiktokAccount: _a, ...kept } = saved as Partial<AgentConfig> & Record<string, unknown>;
  // Saved before setupDone existed: a machine that was taking work had been set up.
  const setupDone = saved.setupDone ?? !!saved.keepRunning;
  return { ...base, ...kept, setupDone, slots: { ...base.slots, ...saved.slots } };
}

export function saveConfig(patch: Partial<AgentConfig>): AgentConfig {
  const next = { ...loadConfig(), ...patch };
  mkdirSync(dirname(CONFIG_FILE), { recursive: true });
  writeFileSync(CONFIG_FILE, JSON.stringify(next, null, 2));
  return next;
}
