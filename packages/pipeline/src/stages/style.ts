// Style check: whether a product is worth showing at all, judged by Claude from the shop's own photos, title and price
// before anything is drawn. The hard filters (rules.ts) only read numbers, so a best-selling thermal hoodie with a face
// mask passed them and went live (03/12), while a tweed dress was only turned away by its photos. Claude scores; the
// hub decides what a score means (rules stay at the hub). The app's taste and the season's trends are a text the
// people who run the catalog keep (reference/trends.txt), sent by the hub with the task, not written here.
import { mkdirSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import sharp from 'sharp';
import { runClaude } from '../claude.ts';
import { distinctStylePhotos } from '../style-photos.ts';
import { keysOf, taxonomy } from '../taxonomy.ts';

// What each look is, by what the garment shows: the filter in the app is only as good as these. A key the app offers
// (taxonomy.yaml `style`, the same list as faclother-be packages/core styles.ts) must have a cue here (a test checks).
export const STYLE_CUES: Record<string, string> = {
  basic: 'plain everyday essential with no notable detail: plain tee, plain shirt, plain jeans',
  minimal: 'clean lines, solid neutral colours, no print or decoration, quality cut',
  elegant: 'refined and dressy: tailored, smooth or lustrous fabric, office or event ready',
  old_money: 'quiet luxury: tailored classics, knit polo, cable knit, tweed, linen, beige/navy/cream, no logo',
  korean: 'Korean everyday style: soft relaxed fits, pastel or neutral tones, light layering, neat and gentle',
  japanese: 'Japanese city boy / workwear: loose boxy layers, wide trousers, earthy tones, utility details',
  douyin: 'trendy Chinese Douyin style: bold statement cuts, mandarin collar or knot buttons, dramatic silhouettes',
  french: 'French chic: breton stripes, small florals, wrap or tea dresses, effortless and refined',
  feminine: 'romantic and girly: ruffles, lace, bows, puff sleeves, flowing fabric, soft colours',
  cute: 'playful and sweet: cartoon or character prints, rounded collars, bows, pastel, youthful details',
  alluring:
    'shows skin on purpose or hugs the body: bodycon, cut-outs, deep neckline, open back, high slit, sheer, crop with ' +
    'bare midriff. A plain short skirt, shorts or a fitted tee alone is NOT alluring',
  streetwear: 'urban: oversized tees and hoodies, graphic or logo prints, cargo, baggy jeans, sporty-urban mix',
  edgy: 'bold and tough: black leather, studs, chains, ripped or distressed, punk/rock/grunge, sharp contrasts',
  y2k: 'early 2000s: low rise, baby tee, bright or metallic colours, butterfly/rhinestone details, playful logos',
  vintage: 'retro: 70s–90s cuts and prints, washed colours, old-school patterns',
  preppy: 'school / collegiate: pleated skirts, polos, sweater vests, cardigans, plaid, neat collars',
  boho: 'bohemian: flowing maxi, ethnic or paisley prints, fringe, crochet, earthy',
  athleisure: 'sporty: track pants, joggers, sport tees and sets worn as everyday wear',
  techwear: 'outdoor utility: technical fabrics, many pockets, windbreakers, functional straps',
  traditional: 'áo dài or its modern takes, bà ba, brocade, traditional Vietnamese details',
  couple: 'sold as a matching pair for two people (the listing is a couple set)',
};
const STYLE_MAX = 3;
const OCCASION_MAX = 4;

// The occasions to choose from: the app's list (taxonomy.yaml `occasion`, the same as faclother-be packages/core
// occasions.ts) with the description each already has.
const occasionCues = () =>
  taxonomy()
    .occasion.values.map((v) => `  - ${v.key}: ${v.en ?? v.label}`)
    .join('\n');

export const STYLE_SCHEMA = {
  type: 'object',
  additionalProperties: false,
  required: ['looks', 'fit', 'trend', 'functional', 'why', 'name', 'styles', 'occasions'],
  properties: {
    looks: { type: 'integer', minimum: 1, maximum: 5 },
    fit: { type: 'integer', minimum: 1, maximum: 5 },
    trend: { type: 'integer', minimum: 1, maximum: 5 },
    functional: { type: 'boolean' },
    why: { type: 'string' },
    name: { type: 'string', maxLength: 70 },
    occasions: {
      type: 'array',
      maxItems: OCCASION_MAX,
      items: {
        type: 'object',
        additionalProperties: false,
        required: ['key', 'score'],
        properties: {
          key: { type: 'string', enum: keysOf('occasion') },
          score: { type: 'number', minimum: 0, maximum: 1 },
        },
      },
    },
    styles: {
      type: 'array',
      maxItems: STYLE_MAX,
      items: {
        type: 'object',
        additionalProperties: false,
        required: ['key', 'score'],
        properties: {
          key: { type: 'string', enum: keysOf('style') },
          score: { type: 'number', minimum: 0, maximum: 1 },
        },
      },
    },
  },
};

// looks: how good it looks to a young Vietnamese shopper; fit: how well it fits an outfit app (not functional wear);
// trend: how much it is in style this season; functional: worn for a function (thermal base layer, gym…), not style.
// name: the short Vietnamese name the app shows instead of the shop's title; styles: its looks and occasions: where
// people would wear it (taxonomy keys), each with how sure, strongest first.
export type StyleScore = {
  looks: number;
  fit: number;
  trend: number;
  functional: boolean;
  why: string;
  name?: string;
  styles?: { key: string; score: number }[];
  occasions?: { key: string; score: number }[];
};

export type StyleInput = {
  title: string;
  price: number | null;
  category: string;
  gender: string | null;
  photos: string[]; // the shop's photos, gallery order; the first few are read
  trends: string; // reference/trends.txt
};

// The first few photos (the shop puts its best first), each at most this many px: enough to judge a garment, about a
// third of the tokens of 768 px.
export const STYLE_PHOTOS = 3;
const PHOTO_PX = 512;

// What stays the same from product to product, sent as the system prompt so it is cached between calls; only the
// photos and the product's line are new each time.
export function styleSystem(trends: string) {
  return `You choose products for a Vietnamese fashion app that suggests outfits and lets people try clothes on in 2D.
Each message has the shop's photos of one product (maybe worn by a model, maybe with banners or text the shop added:
judge the garment, not the photo editing) and its title, price and type. Score the garment:
- looks (1-5): how good it looks to a young Vietnamese shopper (18-35): cut, fabric, colour, details, how premium it
  looks. 1 ugly or cheap-looking, 3 fine but plain, 5 beautiful.
- fit (1-5): how well it belongs in an app for putting outfits together. 1 not for an outfit at all (functional wear),
  3 a basic that works, 5 a piece people build outfits around.
- trend (1-5): how much it is in style now, by the brief below. 1 dated, 3 timeless basic, 5 exactly this season.
- functional: true when it is worn for a function, not style (thermal base layer, face-mask top, compression, gym,
  running, yoga, sun protection, workwear).
- why: one short sentence in Vietnamese saying why, naming what you see.
- name: the product's name for the app, in Vietnamese: the shop's title said cleanly, not cut short. Keep everything
  that tells a shopper what this product is (the garment type, the details that set it apart: print, collar, cut,
  contrast panels, the fabric the shop names such as lụa Thái, gió lụa, nhung tăm, đũi, dạ) and drop only the noise:
  brand and shop names (the app shows the shop apart), product codes, brackets, sales words (deal, mở bán, hot, trend,
  sale, freeship, cao cấp, sang chảnh, hack dáng), care claims (thấm hút, co giãn 4 chiều, chống nhăn), sizes, "nam nữ",
  emoji and words said twice. Write it as a person would say it, in natural order, sentence case, no full stop; usually
  5 to 10 words, at most 60 characters. Keep the shop's own words where they are clear ("in phồng", "pháp phục", "giữ
  nhiệt"). Like "Áo sơ mi lụa Thái dài tay trơn", "Áo thun boxy in phồng chữ sau lưng", "Áo khoác dạ cổ cao phối tay
  caro", "Quần ống rộng bo gấu chất gió lụa". Name only what the title or the photos show: never add a place, fabric or
  detail neither shows.
- styles: at most ${STYLE_MAX} looks from the list below that this garment clearly has, strongest first, each with a
  score from 0 to 1 for how sure you are; leave out any you are not sure of (an empty list is fine). Judge the garment
  itself as an ordinary person would wear it: ignore the model's body, pose, make-up, the setting and the photo's mood.
${Object.entries(STYLE_CUES)
  .map(([k, v]) => `  - ${k}: ${v}`)
  .join('\n')}
- occasions: at most ${OCCASION_MAX} occasions from the list below that a Vietnamese shopper would wear this garment
  to, strongest first, each with a score from 0 to 1 for how sure you are. Judge by the garment (fabric, cut, how
  dressy or relaxed it is), not by the title alone: a linen shirt, shorts or a floral maxi dress suit a beach trip even
  when the shop does not say so, and one garment can suit everyday wear and a trip at once. Leave out any you are not
  sure of.
${occasionCues()}
When functional is true, or looks or trend is below 3, the product will not be shown: give an empty name, no styles
and no occasions.
Judge only what the photos show; the title is the shop's sales talk. Reply only with the structured output.

The app's taste and this season's trends (Vietnamese, kept by the catalog's editors):
${trends}`;
}

// The one product, after its photos.
export function styleAsk(i: Pick<StyleInput, 'title' | 'price' | 'category' | 'gender'>) {
  return `Product: ${i.title}
Price: ${i.price == null ? 'unknown' : `${Math.round(i.price).toLocaleString('vi-VN')}đ`} · type: ${i.category} · for: ${i.gender ?? 'unknown'}`;
}

// Each key once, keeping its higher score (sorted before dropping repeats), strongest first.
function strongest(tags: { key: string; score: number }[], max: number) {
  const seen = new Set<string>();
  return [...tags]
    .sort((a, b) => b.score - a.score)
    .filter((x) => !seen.has(x.key) && seen.add(x.key))
    .slice(0, max);
}

// The name as one clean line (no full stop), each look and occasion once, strongest first.
export function tidyScore(s: StyleScore): StyleScore {
  const name = s.name
    ?.replace(/\s+/g, ' ')
    .trim()
    .replace(/[.。]+$/, '');
  const styles = strongest(s.styles ?? [], STYLE_MAX);
  return { ...s, ...(name ? { name } : {}), styles, occasions: strongest(s.occasions ?? [], OCCASION_MAX) };
}

// `log`: what Claude said when it gave no score (out of uses, no connection…), for the caller to tell which.
export async function judgeStyle(
  dir: string,
  i: StyleInput,
): Promise<{ score: StyleScore | null; tokens: number; log: string }> {
  mkdirSync(dir, { recursive: true });
  const photos: string[] = [];
  for (const [k, f] of distinctStylePhotos(i.photos, STYLE_PHOTOS).entries()) {
    const out = join(dir, `photo-${k + 1}.jpg`);
    await sharp(f)
      .resize(PHOTO_PX, PHOTO_PX, { fit: 'inside', withoutEnlargement: true })
      .flatten({ background: '#ffffff' })
      .jpeg({ quality: 85 })
      .toFile(out);
    photos.push(out);
  }
  const r = await runClaude({
    dir,
    system: styleSystem(i.trends),
    prompt: styleAsk(i),
    images: photos,
    schema: STYLE_SCHEMA,
    timeoutMin: 5,
  });
  writeFileSync(join(dir, 'answer.json'), JSON.stringify(r.output ?? null, null, 2));
  return { score: r.ok ? tidyScore(r.output as StyleScore) : null, tokens: r.tokens ?? 0, log: r.log };
}
