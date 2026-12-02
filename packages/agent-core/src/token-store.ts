// Where an agent keeps its token for a hub: the macOS Keychain, else a file only its user can read.
import { spawnSync } from 'node:child_process';
import { chmodSync, existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { dirname } from 'node:path';
import { homePath } from './home.ts';

const SERVICE = 'clogo-crawler-agent';
// CLOGO_AGENT_TOKENS: keep tokens in this file instead (tests, a throwaway local hub), never the Keychain.
const FILE = process.env.CLOGO_AGENT_TOKENS ?? homePath('tokens.json');

export type Saved = { agentId: string; token: string };

const keychain = process.platform === 'darwin' && !process.env.CLOGO_AGENT_TOKENS;

function readFileStore(): Record<string, Saved> {
  return existsSync(FILE) ? (JSON.parse(readFileSync(FILE, 'utf8')) as Record<string, Saved>) : {};
}

export function saveToken(hub: string, saved: Saved) {
  const account = new URL(hub).origin;
  if (keychain) {
    const r = spawnSync('security', [
      'add-generic-password',
      '-U',
      '-s',
      SERVICE,
      '-a',
      account,
      '-w',
      JSON.stringify(saved),
    ]);
    if (r.status === 0) return;
  }
  mkdirSync(dirname(FILE), { recursive: true });
  writeFileSync(FILE, JSON.stringify({ ...readFileStore(), [account]: saved }, null, 2));
  chmodSync(FILE, 0o600);
}

export function loadToken(hub: string): Saved | null {
  const account = new URL(hub).origin;
  if (keychain) {
    const r = spawnSync('security', ['find-generic-password', '-s', SERVICE, '-a', account, '-w'], {
      encoding: 'utf8',
    });
    if (r.status === 0 && r.stdout.trim()) return JSON.parse(r.stdout.trim()) as Saved;
  }
  return readFileStore()[account] ?? null;
}

// The hub no longer knows this token (revoked, or a hub started afresh): forgotten, so the app asks to connect again.
export function forgetToken(hub: string) {
  const account = new URL(hub).origin;
  if (keychain) spawnSync('security', ['delete-generic-password', '-s', SERVICE, '-a', account]);
  const all = readFileStore();
  if (!(account in all)) return;
  delete all[account];
  writeFileSync(FILE, JSON.stringify(all, null, 2));
}

// Other things this machine keeps secret (a proxy URL with its password): the same Keychain service, under `name`.
export function saveSecret(name: string, value: string | null) {
  if (keychain) {
    if (value === null) spawnSync('security', ['delete-generic-password', '-s', SERVICE, '-a', `secret:${name}`]);
    else spawnSync('security', ['add-generic-password', '-U', '-s', SERVICE, '-a', `secret:${name}`, '-w', value]);
    return;
  }
  const all = readFileStore() as Record<string, unknown>;
  const key = `secret:${name}`;
  if (value === null) delete all[key];
  else all[key] = value;
  mkdirSync(dirname(FILE), { recursive: true });
  writeFileSync(FILE, JSON.stringify(all, null, 2));
  chmodSync(FILE, 0o600);
}

export function loadSecret(name: string): string | null {
  if (keychain) {
    const r = spawnSync('security', ['find-generic-password', '-s', SERVICE, '-a', `secret:${name}`, '-w'], {
      encoding: 'utf8',
    });
    return r.status === 0 && r.stdout.trim() ? r.stdout.trim() : null;
  }
  const v = (readFileStore() as Record<string, unknown>)[`secret:${name}`];
  return typeof v === 'string' ? v : null;
}
