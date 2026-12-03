// images: the product's photos downloaded, cut out (SegFormer), judged (clean, watermark through Vision), and the
// best one's FashionSigLIP vector. Hands on images.tgz (the photos and cutouts the drawing starts from), images.json
// (what was judged), vector.f32 (768 floats, for duplicates and "similar"). Not usable when no photo can be drawn
// from (no_source): known here, it costs no drawing and no try-on later. A usable one gets the style check when the
// hub sends `style` (its trends text): Claude scores it from the shop's photos, and the hub decides.
import { writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { AgentFailure, type Executor } from '@clogo-crawler/agent-core';
import { EMBED_MODEL, type ImagesResult, type StyleScore } from '@clogo-crawler/protocol';
import type { ImagesData, Models, Pipeline, Product } from '../pipeline.ts';
import { NO_CONNECTION, OUT_OF_USES, pack, portable, readProduct, writeJson } from './shared.ts';

// The shop's gallery photos, in its order (the shop puts its best first), as downloaded: what a shopper sees.
const galleryFiles = (d: ImagesData) =>
  d.photos
    .filter((x) => /^g\d+$/.test(x.name) && x.file)
    .sort((a, b) => Number(a.name.slice(1)) - Number(b.name.slice(1)))
    .map((x) => x.file as string);

async function scoreStyle(
  p: Pipeline,
  dir: string,
  product: Product,
  rules: { category?: string; gender?: string },
  d: ImagesData,
  trends: string,
): Promise<StyleScore> {
  const out = await p.judgeStyle(join(dir, 'style'), {
    title: product.title,
    price: product.price,
    category: rules.category ?? d.category,
    gender: rules.gender ?? null,
    photos: galleryFiles(d),
    trends,
  });
  if (out.score) return out.score;
  // Claude out of uses is the person's plan and no connection this machine's network: not the product's fault.
  const said = out.log.slice(-400);
  throw new AgentFailure(
    OUT_OF_USES.test(said) ? 'quota' : NO_CONNECTION.test(said) ? 'network' : 'error',
    `style: ${said}`,
  );
}

export function imagesExecutor(p: Pipeline, models: () => Promise<Models>): Executor {
  return async ({ task, dir, inputs, log }) => {
    const product = readProduct(inputs);
    const rules = p.checkRules(product);
    const category = rules.category ?? 'top';
    const trends = (task.input as { style?: { trends?: string } }).style?.trends;
    const m = await models();
    const variantUrls = product.variants.map((v) => v.image).filter((u): u is string => !!u);
    const d = await p.analyse(product.itemId, product.images, category, m, variantUrls);
    // Before packing, which removes the photos it looks at.
    if (!d.reasons.length && !(await p.pickSource(m, d))) d.reasons.push({ code: 'no_source' });
    // Before packing too: it reads the downloaded photos.
    const style = !d.reasons.length && trends ? await scoreStyle(p, dir, product, rules, d, trends) : undefined;
    const files: Record<string, string> = {};
    // The vector first: packing removes the photos it is read from.
    const best = d.photos.find((x) => x.name === d.best);
    if (best?.cutJpg) {
      const vector = await m.siglip.image(best.cutJpg);
      writeFileSync(join(dir, 'vector.f32'), Buffer.from(vector.buffer, vector.byteOffset, vector.byteLength));
      files['vector.f32'] = join(dir, 'vector.f32');
    }
    files['images.json'] = writeJson(dir, 'images.json', portable(p, d));
    files['images.tgz'] = pack(p, `images/${product.itemId}`, join(dir, 'images.tgz'));
    log(
      d.reasons.length
        ? `rejected: ${d.reasons[0]?.code}`
        : `usable (${d.clean ? 'clean' : 'to redraw'})${style ? `, style ${style.looks}/${style.fit}/${style.trend}${style.functional ? ' functional' : ''}` : ''}`,
    );
    const result: ImagesResult = {
      usable: !d.reasons.length,
      ...(d.reasons[0] ? { reason: d.reasons[0].code } : {}),
      model: EMBED_MODEL,
      ...(style ? { style } : {}),
    };
    return { result, files };
  };
}
