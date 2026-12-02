// images: the product's photos downloaded, cut out (SegFormer), judged (clean, watermark through Vision), and the
// best one's FashionSigLIP vector. Hands on images.tgz (the photos and cutouts the drawing starts from), images.json
// (what was judged), vector.f32 (768 floats, for duplicates and "similar"). Not usable when no photo can be drawn
// from (no_source): known here, it costs no drawing and no try-on later.
import { writeFileSync } from 'node:fs';
import { join } from 'node:path';
import type { Executor } from '@clogo-crawler/agent-core';
import { EMBED_MODEL, type ImagesResult } from '@clogo-crawler/protocol';
import type { Models, Pipeline } from '../pipeline.ts';
import { pack, portable, readProduct, writeJson } from './shared.ts';

export function imagesExecutor(p: Pipeline, models: () => Promise<Models>): Executor {
  return async ({ dir, inputs, log }) => {
    const product = readProduct(inputs);
    const category = p.checkRules(product).category ?? 'top';
    const m = await models();
    const variantUrls = product.variants.map((v) => v.image).filter((u): u is string => !!u);
    const d = await p.analyse(product.itemId, product.images, category, m, variantUrls);
    // Before packing, which removes the photos it looks at.
    if (!d.reasons.length && !(await p.pickSource(m, d))) d.reasons.push({ code: 'no_source' });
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
    log(d.reasons.length ? `rejected: ${d.reasons[0]?.code}` : `usable (${d.clean ? 'clean' : 'to redraw'})`);
    const result: ImagesResult = {
      usable: !d.reasons.length,
      ...(d.reasons[0] ? { reason: d.reasons[0].code } : {}),
      model: EMBED_MODEL,
    };
    return { result, files };
  };
}
