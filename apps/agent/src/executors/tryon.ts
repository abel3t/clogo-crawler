// tryon: the shop's size chart read once (lengths in cm, Claude; kept as sizes.json for the app too), then each drawing
// cut into its pieces and set at 8 px/cm in its frame (requirements §6), the length from that chart or the default for
// the garment. Hands on sizes.json, tryon.json and each picture as tryon/<colour>-<part>-<gender>.png.
import { existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import type { Executor } from '@clogo-crawler/agent-core';
import { pictureSlug, type TryonResult } from '@clogo-crawler/protocol';
import type { Pipeline, RenderOut, SizeChart } from '../pipeline.ts';
import { keepPicture, local, portable, readProduct, tidy, unpack, writeJson } from './shared.ts';

const partOf = (g: string) =>
  (g === 'bottom' ? 'bottom' : g === 'dress' ? 'dress' : 'top') as 'top' | 'bottom' | 'dress';

export function tryonExecutor(p: Pipeline): Executor {
  return async ({ dir, inputs, log }) => {
    const product = readProduct(inputs);
    unpack(p, inputs['drawings.tgz'], 'drawings.tgz');
    const drawn = local<{ base: RenderOut; colours: RenderOut[] }>(
      p,
      readFileSync(inputs['render.json'] as string, 'utf8'),
    );
    const files: Record<string, string> = {};
    let chart: SizeChart | null = null;
    if (product.sizeGuideImage) {
      chart = (await p.readSizeChart(join(dir, 'size-chart'), product.sizeGuideImage)).chart;
      files['sizes.json'] = writeJson(dir, 'sizes.json', JSON.stringify({ url: product.sizeGuideImage, chart }));
    }
    const rules = p.checkRules(product);
    const category = rules.category ?? 'top';
    const genders: ('women' | 'men')[] =
      rules.gender === 'unisex' ? ['women', 'men'] : [rules.gender === 'men' ? 'men' : 'women'];
    const out = join(p.dataDir, 'tryon', product.itemId);
    const assets: Record<string, unknown>[] = [];
    for (const r of [drawn.base, ...drawn.colours].filter((x) => x.ok && x.raw && existsSync(x.raw))) {
      const cut = await p.cutPieces(r.raw);
      const groups = category === 'set' ? ['top', 'bottom'] : [category];
      const problems: string[] = [];
      if (cut.plain < 0.9) problems.push('background_not_plain');
      if (category === 'set' && cut.pieces.length !== 2) problems.push(`set_pieces_${cut.pieces.length}`);
      // A cut that lost part of the garment (its shading went with a background too close to it) or kept one of
      // several drawn garments: every picture from it is checked by a person.
      const quality = await p.cutQuality(r.raw, category, cut);
      if (quality.kept < p.TRYON.minKept) problems.push(quality.many ? 'cut_many' : 'cut_partial');
      else if (quality.pieceKept < p.TRYON.minPieceKept) problems.push('cut_partial');
      const pieces = p.usedPieces(cut, category);
      for (const [k, piece] of pieces.entries()) {
        const group = groups[k] as string;
        if (!piece || !(group in p.TRYON.frames)) continue;
        const fromChart = p.chartLength(chart, partOf(group));
        for (const gender of genders) {
          const lengthCm = fromChart?.cm ?? p.defaultLength(product.title, group, gender, piece.box);
          mkdirSync(join(out, gender), { recursive: true });
          const file = join(out, gender, `${product.itemId}_${group}_${r.color || 'default'}.png`);
          const placed = await p.placePiece(cut, piece, group, gender, lengthCm, file);
          const share = piece.area / (cut.w * cut.h);
          const all = [...problems, ...placed.problems, ...(share < p.TRYON.minShare ? ['cut_small'] : [])];
          const asset = {
            ...placed,
            problems: all,
            color: r.color,
            component: group,
            gender,
            file,
            lengthCm,
            scaleSource: fromChart ? 'size_chart' : 'default',
            size: fromChart?.size ?? null,
            maskScore: Math.round(cut.plain * 1000) / 1000,
            status: all.length ? 'needs_review' : 'ok',
          };
          const { file: _file, ...meta } = asset;
          writeFileSync(
            file.replace(/\.png$/, '.json'),
            JSON.stringify({ productId: product.itemId, ...meta }, null, 2),
          );
          assets.push(asset);
        }
      }
    }
    const needsReview = !assets.length || assets.some((a) => a.status !== 'ok');
    tidy(p, `renders/${product.itemId}`);
    log(`${assets.length} try-on pictures${needsReview ? ', needs review' : ''}`);
    if (!assets.length) return { result: { ok: false, needsReview: true } satisfies TryonResult, files };
    // Each picture on its own, named by colour, part and gender (the backend copies files, it cannot unpack an
    // archive in a Worker); tryon.json lists them by those names, with how each is placed.
    const listed = assets.map((a) => {
      const name = `tryon/${pictureSlug(String(a.color ?? ''))}-${a.component}-${a.gender}.png`;
      const [, path] = keepPicture(dir, name, a.file as string);
      files[name] = path;
      return { ...a, file: name };
    });
    files['tryon.json'] = writeJson(dir, 'tryon.json', portable(p, { chart, assets: listed }));
    tidy(p, `tryon/${product.itemId}`);
    return { result: { ok: true, needsReview } satisfies TryonResult, files };
  };
}
