// Publishes a new version of the desktop app to the hubs, which hand it to the connected agents (the app updates itself:
// src-tauri update_check, hub /agent/app/latest).
//
//   pnpm release:mac 0.3.1 [--hub staging|production|both] [--notes "what changed"]
//
// 1. Writes the version where it lives (tauri.conf.json, Cargo.toml, the agent's AGENT_VERSION).
// 2. Builds the app and the DMG (build:mac) with the updater's signing key, which also makes the update package
//    (Clogo Agent.app.tar.gz) and its signature.
// 3. Puts the package in each hub's FILES bucket under releases/, then releases/latest.json, which makes it the newest.
//
// The signing key is ~/.tauri/clogo-agent.key (TAURI_SIGNING_PRIVATE_KEY_PATH to use another), made once with
// `pnpm tauri signer generate`; its public half is in tauri.conf.json (plugins.updater.pubkey). Without that key no
// installed app accepts an update any more: keep a copy somewhere safe.
import { execFileSync } from 'node:child_process';
import { copyFileSync, existsSync, mkdtempSync, readFileSync, writeFileSync } from 'node:fs';
import { homedir, tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { parseArgs } from 'node:util';

const DESKTOP = resolve(import.meta.dirname, '..');
const ROOT = resolve(DESKTOP, '../..');
const HUB_DIR = join(ROOT, 'apps/hub');
// The hubs' buckets (apps/hub/wrangler.jsonc, env.staging / env.production r2_buckets).
const BUCKETS = { staging: 'crawl-pool-files-staging', production: 'crawl-pool-files-production' };
const TARGET = 'darwin-aarch64';
const ACCOUNT = readFileSync(join(HUB_DIR, 'wrangler.jsonc'), 'utf8').match(/"account_id":\s*"(\w+)"/)?.[1];

const { values, positionals } = parseArgs({
  allowPositionals: true,
  options: { hub: { type: 'string', default: 'staging' }, notes: { type: 'string', default: '' } },
});
const version = positionals[0];
const fail = (msg) => {
  console.error(msg);
  process.exit(1);
};
if (!version || !/^\d+\.\d+\.\d+$/.test(version))
  fail('cách dùng: pnpm release:mac <x.y.z> [--hub staging|production|both]');
const hubs = values.hub === 'both' ? ['staging', 'production'] : [values.hub];
if (!hubs.every((h) => h in BUCKETS)) fail(`--hub phải là staging, production hoặc both (nhận "${values.hub}")`);

if (!ACCOUNT) fail('không đọc được account_id trong apps/hub/wrangler.jsonc');
const keyPath = process.env.TAURI_SIGNING_PRIVATE_KEY_PATH ?? join(homedir(), '.tauri/clogo-agent.key');
if (!existsSync(keyPath)) fail(`không thấy khoá ký bản cập nhật: ${keyPath}`);

// --- 1. the version ---------------------------------------------------------------------------------------------------
const confPath = join(DESKTOP, 'src-tauri/tauri.conf.json');
const conf = JSON.parse(readFileSync(confPath, 'utf8'));
const newer = (a, b) => {
  const [x, y] = [a, b].map((v) => v.split('.').map(Number));
  for (let i = 0; i < 3; i++) if (x[i] !== y[i]) return x[i] > y[i];
  return false;
};
if (!newer(version, conf.version)) fail(`bản ${version} phải mới hơn bản hiện tại ${conf.version}`);
const edit = (path, from, to) => {
  const text = readFileSync(path, 'utf8');
  if (!from.test(text)) fail(`không tìm thấy chỗ ghi số bản trong ${path}`);
  writeFileSync(path, text.replace(from, to));
};
edit(confPath, /"version": "[^"]+"/, `"version": "${version}"`);
edit(join(DESKTOP, 'src-tauri/Cargo.toml'), /^version = "[^"]+"/m, `version = "${version}"`);
edit(
  join(ROOT, 'apps/agent/src/assemble.ts'),
  /export const AGENT_VERSION = '[^']+';/,
  `export const AGENT_VERSION = '${version}';`,
);
console.log(`số bản: ${conf.version} → ${version}`);

// --- 2. the build -------------------------------------------------------------------------------------------------------
execFileSync('pnpm', ['build:mac'], {
  cwd: DESKTOP,
  stdio: 'inherit',
  env: {
    ...process.env,
    TAURI_SIGNING_PRIVATE_KEY: readFileSync(keyPath, 'utf8'),
    TAURI_SIGNING_PRIVATE_KEY_PASSWORD: process.env.TAURI_SIGNING_PRIVATE_KEY_PASSWORD ?? '',
  },
});
const bundle = join(DESKTOP, 'src-tauri/target/dist/aarch64-apple-darwin/release/bundle');
const built = join(bundle, 'macos/Clogo Agent.app.tar.gz');
if (!existsSync(built) || !existsSync(`${built}.sig`)) fail(`build không ra gói cập nhật: ${built}(.sig)`);

// --- 3. the hubs --------------------------------------------------------------------------------------------------------
const file = `Clogo-Agent_${version}_aarch64.app.tar.gz`;
const dir = mkdtempSync(join(tmpdir(), 'clogo-release-'));
copyFileSync(built, join(dir, file));
const latest = {
  version,
  notes: values.notes,
  pub_date: new Date().toISOString(),
  platforms: { [TARGET]: { signature: readFileSync(`${built}.sig`, 'utf8').trim(), url: file } },
};
writeFileSync(join(dir, 'latest.json'), JSON.stringify(latest, null, 2));
const put = (bucket, name, contentType) =>
  execFileSync(
    'pnpm',
    [
      'exec',
      'wrangler',
      'r2',
      'object',
      'put',
      `${bucket}/releases/${name}`,
      '--file',
      join(dir, name),
      '--content-type',
      contentType,
      '--remote',
    ],
    // The login may reach several Cloudflare accounts: the hub's own (wrangler.jsonc account_id).
    { cwd: HUB_DIR, stdio: 'inherit', env: { ...process.env, CLOUDFLARE_ACCOUNT_ID: ACCOUNT } },
  );
for (const hub of hubs) {
  // The package first: latest.json names it, so it must be there before.
  put(BUCKETS[hub], file, 'application/gzip');
  put(BUCKETS[hub], 'latest.json', 'application/json');
  console.log(`hub ${hub}: đã phát hành ${version}`);
}
console.log(`\nDMG để cài tay: ${join(bundle, `dmg/Clogo Agent_${version}_aarch64.dmg`)}`);
console.log('Nhớ commit số bản mới (tauri.conf.json, Cargo.toml, Cargo.lock, assemble.ts).');
