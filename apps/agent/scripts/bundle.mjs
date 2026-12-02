// The agent service as one JavaScript file for the desktop app to carry (Contents/Resources/agent/dist/agent.mjs), run
// by the machine's own Node: no repository, no node_modules, no tsx on a friend's Mac.
//
// The picture steps are bundled apart (dist/pictures → Resources/agent/pictures): a few MB of code, the text reader
// built for Apple silicon, and the package.json of the libraries they need (onnxruntime, sharp, transformers: ~450
// MB), which the agent downloads only when the person asks (src/pictures-install.ts).
//
// Each bundle finds what it reads next to itself, as the sources do from theirs: ../reference/taxonomy.yaml (the
// pipeline's rules) and, for the service, ../../extension (the Chrome extension it copies out).
import { execFileSync } from 'node:child_process';
import { cpSync, mkdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { build } from 'esbuild';

const PIPELINE = '../../packages/pipeline';
const LIBS = ['@huggingface/transformers', 'sharp', 'onnxruntime-node'];
const common = {
  bundle: true,
  platform: 'node',
  format: 'esm',
  target: 'node22',
  // Some dependencies are CommonJS and call require(): give the ES module one.
  banner: { js: "import { createRequire as __cr } from 'node:module'; const require = __cr(import.meta.url);" },
  legalComments: 'none',
  logLevel: 'warning',
};

await build({
  ...common,
  entryPoints: ['src/service.ts'],
  outfile: 'dist/agent.mjs',
  external: ['@clogo-crawler/pipeline/pictures', ...LIBS],
  define: { 'process.env.CLOGO_BUNDLED': '"1"' },
});

const out = 'dist/pictures';
rmSync(out, { recursive: true, force: true });
await build({
  ...common,
  entryPoints: [`${PIPELINE}/src/pictures.ts`],
  outfile: `${out}/dist/pictures.mjs`,
  external: LIBS,
});
mkdirSync(`${out}/reference`, { recursive: true });
cpSync(`${PIPELINE}/reference/taxonomy.yaml`, `${out}/reference/taxonomy.yaml`);
execFileSync('swiftc', [
  '-O',
  '-target',
  'arm64-apple-macos13.0',
  `${PIPELINE}/src/ml/ocr.swift`,
  '-o',
  `${out}/dist/ocr`,
]);
// The libraries at the versions the repository runs; onnxruntime-common is imported by transformers without being
// declared (pnpm-workspace.yaml packageExtensions).
const deps = JSON.parse(readFileSync(`${PIPELINE}/package.json`, 'utf8')).dependencies;
writeFileSync(
  `${out}/package.json`,
  `${JSON.stringify(
    {
      name: 'clogo-pictures',
      private: true,
      type: 'module',
      dependencies: {
        '@huggingface/transformers': deps['@huggingface/transformers'],
        sharp: deps.sharp,
        'onnxruntime-common': '1.30.0',
      },
    },
    null,
    2,
  )}\n`,
);
