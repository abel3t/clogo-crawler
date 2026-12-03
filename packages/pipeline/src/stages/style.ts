// Style check: whether a product is worth showing at all, judged by Claude from the shop's own photos, title and price
// before anything is drawn. The hard filters (rules.ts) only read numbers, so a best-selling thermal hoodie with a face
// mask passed them and went live (03/12), while a tweed dress was only turned away by its photos. Claude scores; the
// hub decides what a score means (rules stay at the hub). The app's taste and the season's trends are a text the
// people who run the catalog keep (reference/trends.txt), sent by the hub with the task, not written here.
import { mkdirSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import sharp from 'sharp';
import { runClaude } from '../claude.ts';

export const STYLE_SCHEMA = {
  type: 'object',
  additionalProperties: false,
  required: ['looks', 'fit', 'trend', 'functional', 'why'],
  properties: {
    looks: { type: 'integer', minimum: 1, maximum: 5 },
    fit: { type: 'integer', minimum: 1, maximum: 5 },
    trend: { type: 'integer', minimum: 1, maximum: 5 },
    functional: { type: 'boolean' },
    why: { type: 'string' },
  },
};

// looks: how good it looks to a young Vietnamese shopper; fit: how well it fits an outfit app (not functional wear);
// trend: how much it is in style this season; functional: worn for a function (thermal base layer, gym…), not style.
export type StyleScore = { looks: number; fit: number; trend: number; functional: boolean; why: string };

export type StyleInput = {
  title: string;
  price: number | null;
  category: string;
  gender: string | null;
  photos: string[]; // the shop's photos, gallery order; the first few are read
  trends: string; // reference/trends.txt
};

// The first few photos (the shop puts its best first), each at most this many px: enough to judge, few tokens.
export const STYLE_PHOTOS = 3;
const PHOTO_PX = 768;

export function stylePrompt(i: Pick<StyleInput, 'title' | 'price' | 'category' | 'gender' | 'trends'>, n: number) {
  return `You choose products for a Vietnamese fashion app that suggests outfits and lets people try clothes on in 2D.
Read ./photo-1.jpg to ./photo-${n}.jpg (the shop's photos of one product, maybe worn by a model, maybe with banners or
text the shop added: judge the garment, not the photo editing) and score the garment:
- looks (1-5): how good it looks to a young Vietnamese shopper (18-35): cut, fabric, colour, details, how premium it
  looks. 1 ugly or cheap-looking, 3 fine but plain, 5 beautiful.
- fit (1-5): how well it belongs in an app for putting outfits together. 1 not for an outfit at all (functional wear),
  3 a basic that works, 5 a piece people build outfits around.
- trend (1-5): how much it is in style now, by the brief below. 1 dated, 3 timeless basic, 5 exactly this season.
- functional: true when it is worn for a function, not style (thermal base layer, face-mask top, compression, gym,
  running, yoga, sun protection, workwear).
- why: one or two short sentences in Vietnamese saying why, naming what you see.
Judge only what the photos show; the title is the shop's sales talk.

Product: ${i.title}
Price: ${i.price == null ? 'unknown' : `${Math.round(i.price).toLocaleString('vi-VN')}đ`} · type: ${i.category} · for: ${i.gender ?? 'unknown'}

The app's taste and this season's trends (Vietnamese, kept by the catalog's editors):
${i.trends}`;
}

// `log`: what Claude said when it gave no score (out of uses, no connection…), for the caller to tell which.
export async function judgeStyle(
  dir: string,
  i: StyleInput,
): Promise<{ score: StyleScore | null; tokens: number; log: string }> {
  mkdirSync(dir, { recursive: true });
  const photos = i.photos.slice(0, STYLE_PHOTOS);
  for (const [k, f] of photos.entries())
    await sharp(f)
      .resize(PHOTO_PX, PHOTO_PX, { fit: 'inside', withoutEnlargement: true })
      .flatten({ background: '#ffffff' })
      .jpeg({ quality: 85 })
      .toFile(join(dir, `photo-${k + 1}.jpg`));
  const r = await runClaude({ dir, prompt: stylePrompt(i, photos.length), schema: STYLE_SCHEMA, timeoutMin: 5 });
  writeFileSync(join(dir, 'answer.json'), JSON.stringify(r.output ?? null, null, 2));
  return { score: r.ok ? (r.output as StyleScore) : null, tokens: r.tokens ?? 0, log: r.log };
}
