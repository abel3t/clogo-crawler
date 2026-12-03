// render: the garment redrawn as a clean catalogue picture (ChatGPT through Codex on this machine's plan), and its
// colours. Hands on render.json (each picture, ok or its problems), render/<colour>.webp (the finished pictures, for
// the app) and drawings.tgz (the raw drawings, which only tryon reads; the hub deletes them after). Drafts, prompts and logs
// stay behind, unless the drawing failed: then all of it goes as review.tgz, for the person who looks at it.
import { existsSync, readFileSync } from 'node:fs';
import { extname, join } from 'node:path';
import { AgentFailure, type Executor } from '@clogo-crawler/agent-core';
import { pictureSlug, type RenderColours, type RenderResult } from '@clogo-crawler/protocol';
import type { ImagesData, Models, Pipeline } from '../pipeline.ts';
import {
  keepPicture,
  local,
  NO_CONNECTION,
  OUT_OF_USES,
  pack,
  packOnly,
  portable,
  productKey,
  readProduct,
  tidy,
  unpack,
  writeJson,
} from './shared.ts';

export function renderExecutor(p: Pipeline, models: () => Promise<Models>): Executor {
  return async ({ task, dir, inputs, log }) => {
    const product = readProduct(inputs);
    // 'plain' before the app has users (the hub's CRAWL_PHASE): the AI draws the main colour only.
    const colours = (task.input as { colours?: RenderColours }).colours ?? 'all';
    unpack(p, inputs['images.tgz'], 'images.tgz');
    const d = local<ImagesData>(p, readFileSync(inputs['images.json'] as string, 'utf8'));
    const e = { key: productKey(product), product, hash: '', firstSeenAt: '', lastSeenAt: '' };
    const out = await p
      .renderProduct(await models(), e, d, [], { ai: colours === 'all' })
      .catch((err: unknown) => {
        // Codex out of uses is the person's plan, not the product: `quota` rests this step until the plan refills.
        // Codex unable to reach OpenAI is this machine's network: `network` rests it a few minutes.
        tidy(p, `renders/${product.itemId}`);
        const said = String(err instanceof Error ? err.message : err);
        if (!said.startsWith('codex')) throw err;
        throw new AgentFailure(
          OUT_OF_USES.test(said) ? 'quota' : NO_CONNECTION.test(said) ? 'network' : 'error',
          said.slice(0, 400),
        );
      })
      .finally(() => tidy(p, `images/${product.itemId}`));
    if (!out) return { result: { ok: false, reason: 'no_source', left: [] } satisfies RenderResult };
    const majors = (out.base.problems ?? []).filter((x) => x.severity === 'major').map((x) => x.text);
    const left = out.left ?? [];
    log(
      out.base.ok
        ? `drawn, ${out.colours.length} colours${left.length ? `, ${left.length} left for later` : ''}`
        : `drawing failed: ${majors.join('; ')}`,
    );
    const folder = `renders/${product.itemId}`;
    const drawings = [out.base, ...out.colours];
    const files: Record<string, string> = { 'render.json': writeJson(dir, 'render.json', portable(p, out)) };
    if (out.base.ok) {
      // Each finished picture on its own (the backend copies files, it cannot unpack an archive in a Worker); the raw
      // drawings, which only tryon reads, together.
      for (const d of drawings.filter((x) => existsSync(x.file))) {
        const [name, path] = keepPicture(dir, `render/${pictureSlug(d.color)}${extname(d.file)}`, d.file);
        files[name] = path;
      }
      files['drawings.tgz'] = packOnly(
        p,
        folder,
        drawings.map((d) => d.raw),
        join(dir, 'drawings.tgz'),
      );
      tidy(p, folder);
    } else files['review.tgz'] = pack(p, folder, join(dir, 'review.tgz'));
    const result: RenderResult = {
      ok: out.base.ok,
      ...(majors.length ? { reason: majors.join('; ').slice(0, 200) } : {}),
      left,
    };
    return { result, files };
  };
}
