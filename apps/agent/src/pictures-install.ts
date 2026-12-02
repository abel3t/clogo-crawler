// The picture steps on a machine running the app's bundle (no repository). Their code ships with the app (a few MB:
// scripts/bundle.mjs puts it in Resources/agent/dist/pictures); their libraries (onnxruntime, sharp: ~450 MB) and models
// (~600 MB) are too big for the download a friend gets, so they come when the person asks for them, into
// ~/.clogo-crawler. Apple silicon only: the text reader is built for it, and the models are too slow elsewhere.
import { spawn } from 'node:child_process';
import { cpSync, existsSync, lstatSync, readdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { homePath } from '@clogo-crawler/agent-core';

// Set by the bundle (scripts/bundle.mjs); unset when run from the repository, where the picture steps are its own
// packages and always there.
export const BUNDLED = process.env.CLOGO_BUNDLED === '1';
// Next to the bundled service (dist/pictures), in the repository as in the app (Resources/agent/dist/pictures).
const SHIPPED = resolve(dirname(fileURLToPath(import.meta.url)), 'pictures');
const HOME = homePath('pictures');
const READY = join(HOME, 'ready.json');
const modelsDir = () => process.env.HF_CACHE ?? homePath('models');
// Roughly what each part weighs once downloaded, for the progress bar.
const EXPECTED_MB = { libs: 450, models: 620 };

export type PicturesStatus = {
  // repo: run from the repository · unsupported: not an Apple silicon Mac · missing · installing · ready
  // · outdated: the app was updated with other libraries, downloaded again before the steps run.
  state: 'repo' | 'unsupported' | 'missing' | 'installing' | 'ready' | 'outdated';
  step?: 'libs' | 'models';
  // Downloaded so far (installing), or in all (ready).
  mb?: number;
  expectedMb?: number;
  // Why the last download stopped.
  error?: string | null;
};

const supported = process.platform === 'darwin' && process.arch === 'arm64';
const read = (file: string) => (existsSync(file) ? readFileSync(file, 'utf8') : null);
let installing: { step: 'libs' | 'models'; mb: number } | null = null;
let lastError: string | null = null;

export function picturesStatus(): PicturesStatus {
  if (!BUNDLED) return { state: 'repo' };
  if (!supported) return { state: 'unsupported' };
  if (installing) {
    return { state: 'installing', step: installing.step, mb: installing.mb, expectedMb: EXPECTED_MB[installing.step] };
  }
  const ready = read(READY);
  if (!ready) return { state: 'missing', error: lastError };
  if (read(join(SHIPPED, 'package.json')) !== read(join(HOME, 'package.json'))) return { state: 'outdated' };
  return { state: 'ready', mb: (JSON.parse(ready) as { mb?: number }).mb ?? 0 };
}

// Why the picture steps are not offered, in the person's words; null when they can be.
export function picturesMissing(): string | null {
  switch (picturesStatus().state) {
    case 'repo':
    case 'ready':
      return null;
    case 'unsupported':
      return 'các bước ảnh chỉ chạy trên Mac chip Apple (M1 trở lên)';
    case 'installing':
      return 'đang tải bộ AI xử lý ảnh';
    case 'outdated':
      return 'bộ AI xử lý ảnh cần tải lại sau khi cập nhật app';
    default:
      return 'chưa tải bộ AI xử lý ảnh (Cài đặt → Việc máy này nhận)';
  }
}

// The picture steps' module: the repository's package, or the downloaded copy next to its libraries (a bare import
// is resolved from the importing file's folder up, so the code must sit above the node_modules it uses).
export const picturesModule = () =>
  BUNDLED ? pathToFileURL(join(HOME, 'dist', 'pictures.mjs')).href : '@clogo-crawler/pipeline/pictures';

// The app updated with the same libraries: its picture code replaces the downloaded one, nothing to download.
export function refreshPictureCode() {
  if (picturesStatus().state !== 'ready') return false;
  for (const part of ['dist', 'reference']) cpSync(join(SHIPPED, part), join(HOME, part), { recursive: true });
  return true;
}

function sizeMb(dir: string): number {
  let bytes = 0;
  const walk = (d: string) => {
    for (const name of existsSync(d) ? readdirSync(d) : []) {
      const p = join(d, name);
      const s = lstatSync(p);
      if (s.isDirectory()) walk(p);
      else bytes += s.size;
    }
  };
  walk(dir);
  return Math.round(bytes / 1_048_576);
}

// A child process, its last lines of output kept for the error.
function run(cmd: string, args: string[], opts: { cwd: string; env: NodeJS.ProcessEnv }): Promise<void> {
  return new Promise((ok, fail) => {
    const child = spawn(cmd, args, { ...opts, stdio: ['ignore', 'pipe', 'pipe'] });
    let tail = '';
    const keep = (b: Buffer) => {
      tail = (tail + b.toString('utf8')).slice(-600);
    };
    child.stdout.on('data', keep);
    child.stderr.on('data', keep);
    child.on('error', fail);
    child.on('close', (code) =>
      code === 0 ? ok() : fail(new Error(`${cmd} dừng (mã ${code}): ${tail.trim().split('\n').slice(-3).join(' ')}`)),
    );
  });
}

// Downloads the libraries (npm, next to the machine's Node) then the models (by loading them once). Safe to run again
// after a failure: npm and the model cache keep what they already have.
export async function installPictures(log: (line: string) => void): Promise<void> {
  const s = picturesStatus();
  if (s.state === 'repo' || s.state === 'unsupported' || s.state === 'installing') return;
  installing = { step: 'libs', mb: 0 };
  lastError = null;
  const timer = setInterval(() => {
    if (installing) installing.mb = sizeMb(installing.step === 'libs' ? join(HOME, 'node_modules') : modelsDir());
  }, 2000);
  try {
    rmSync(READY, { force: true });
    cpSync(SHIPPED, HOME, { recursive: true });
    // Finder starts the app with a bare PATH: npm and the Node it runs are the ones next to this Node.
    const env = { ...process.env, PATH: `${dirname(process.execPath)}:${process.env.PATH ?? ''}` };
    log('bộ AI xử lý ảnh: đang tải thư viện (~450 MB)');
    await run('npm', ['install', '--omit=dev', '--no-audit', '--no-fund', '--loglevel=error'], { cwd: HOME, env });
    installing = { step: 'models', mb: 0 };
    log('bộ AI xử lý ảnh: đang tải mô hình (~600 MB)');
    const load = `const m = await import(${JSON.stringify(picturesModule())}); await m.loadModels();`;
    await run(process.execPath, ['--no-warnings', '--input-type=module', '-e', load], {
      cwd: HOME,
      env: { ...env, HF_CACHE: modelsDir() },
    });
    const mb = sizeMb(join(HOME, 'node_modules')) + sizeMb(modelsDir());
    writeFileSync(READY, JSON.stringify({ at: new Date().toISOString(), mb }));
    log(`bộ AI xử lý ảnh: đã tải xong (${mb} MB)`);
  } catch (err) {
    lastError = String(err instanceof Error ? err.message : err).slice(0, 400);
    log(`bộ AI xử lý ảnh: tải lỗi: ${lastError}`);
    throw err;
  } finally {
    clearInterval(timer);
    installing = null;
  }
}

// Gives the space back: the libraries and the models.
export function removePictures() {
  if (!BUNDLED || installing) return;
  rmSync(HOME, { recursive: true, force: true });
  rmSync(modelsDir(), { recursive: true, force: true });
}
