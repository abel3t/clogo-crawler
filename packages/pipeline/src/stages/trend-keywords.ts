// Trend photos into search keywords. Most clothes on TikTok Shop Vietnam come from China, and what sells on Douyin,
// Xiaohongshu or Taobao this season reaches Vietnamese shops weeks later. An editor saves photos of what is hot there
// (screenshots, product shots); Claude says which garments they show and how a Vietnamese shopper would type them
// into TikTok Shop. The keywords go into reference/keywords.txt and through the hub's usual search and filters, so a
// product reaches the app only if it also sells in Vietnam. This never opens a Chinese site: the photos come from a
// person.
import { mkdirSync } from 'node:fs';
import { join } from 'node:path';
import sharp from 'sharp';
import { runClaude } from '../claude.ts';
import { OUT_OF_SCOPE, PROHIBITED } from './rules.ts';

// Photos per Claude call: one turn each way, and few enough that every photo still gets attention.
export const TREND_BATCH = 6;
// Screenshots carry small Chinese titles worth reading, so a little more than the style check's 512 px.
const PHOTO_PX = 1024;
const KEYWORDS_MAX = 3;

export const TREND_SCHEMA = {
  type: 'object',
  additionalProperties: false,
  required: ['photos'],
  properties: {
    photos: {
      type: 'array',
      items: {
        type: 'object',
        additionalProperties: false,
        required: ['file', 'items'],
        properties: {
          file: { type: 'string' },
          items: {
            type: 'array',
            items: {
              type: 'object',
              additionalProperties: false,
              required: ['garment', 'inScope', 'keywords', 'trend'],
              properties: {
                garment: { type: 'string' },
                inScope: { type: 'boolean' },
                keywords: { type: 'array', maxItems: KEYWORDS_MAX, items: { type: 'string', maxLength: 60 } },
                trend: { type: 'string' },
              },
            },
          },
        },
      },
    },
  },
};

// garment: what it is, in Vietnamese; inScope: a garment the catalog takes; keywords: how a shopper would search it;
// trend: the look in one line, for reference/trends.txt.
export type TrendItem = { garment: string; inScope: boolean; keywords: string[]; trend: string };
export type TrendPhoto = { file: string; items: TrendItem[] };

export const TREND_SYSTEM = `You help the editors of a Vietnamese fashion app find what is in style. Each message has
photos an editor saved from Chinese shopping and social apps (Douyin, Xiaohongshu, Taobao): product shots, outfit
photos or screenshots with Chinese titles. For each photo, list the garments that are clearly the subject (not the
background, not a passer-by), at most four. For each garment:
- garment: what it is in Vietnamese, with the details that make it this season's piece (cut, collar, fabric, colour).
  Read any Chinese title in the photo: it often names the fabric and the style (小香风 tweed, 新中式 new Chinese style,
  法式 French, 盘扣 knot buttons, 马面裙 horse-face skirt).
- inScope: true only for a garment the app shows: tops (shirts, tees, knits, hoodies), trousers, skirts, dresses, áo
  dài, outer layers (jackets, blazers, cardigans, coats, puffers), a top-and-bottom set sold together. False for
  shoes, bags, accessories, underwear, sleepwear, loungewear, swimwear, children's clothes, costumes.
- keywords: up to ${KEYWORDS_MAX} searches a Vietnamese shopper would type into TikTok Shop to find this garment,
  written as Vietnamese shops title such products: lowercase, the garment type first, then one or two details shops
  actually name, then nữ or nam. 3 to 6 words each. The first one broad enough to return many products ("áo khoác
  tweed nữ"), the others one detail more ("áo khoác tweed cổ tròn nữ", "chân váy mã diện"). Never Chinese, brand names,
  sales words (hot, trend, hàng quảng châu, cao cấp, sang chảnh, order) or sizes. Like the keywords the app already
  searches: "set dạ tweed nữ", "áo kiểu bánh bèo", "chân váy xếp ly", "áo sơ mi linen nam", "quần ống rộng nữ".
  Empty when inScope is false.
- trend: the look in one short Vietnamese line, as an editor would note it ("Áo khoác tweed ngắn viền tua, màu kem").
Reply only with the structured output, one entry per photo, by its file name.`;

// The photos, resized into `dir`, then asked in batches. `onBatch` reports progress (photos done of all).
export async function readTrendPhotos(
  dir: string,
  photos: string[],
  onBatch?: (done: number, all: number) => void,
): Promise<{ photos: TrendPhoto[]; failed: string[]; tokens: number }> {
  mkdirSync(dir, { recursive: true });
  const out: TrendPhoto[] = [];
  const failed: string[] = [];
  let tokens = 0;
  for (let start = 0; start < photos.length; start += TREND_BATCH) {
    const batch = photos.slice(start, start + TREND_BATCH);
    const sent: string[] = [];
    for (const [k, f] of batch.entries()) {
      const to = join(dir, `photo-${start + k + 1}.jpg`);
      await sharp(f)
        .rotate()
        .resize(PHOTO_PX, PHOTO_PX, { fit: 'inside', withoutEnlargement: true })
        .flatten({ background: '#ffffff' })
        .jpeg({ quality: 85 })
        .toFile(to);
      sent.push(to);
    }
    const r = await runClaude({
      dir,
      system: TREND_SYSTEM,
      prompt: `${sent.length} photos: ${sent.map((f) => `./${f.split('/').at(-1)}`).join(', ')}.`,
      images: sent,
      schema: TREND_SCHEMA,
      timeoutMin: 5,
    });
    tokens += r.tokens ?? 0;
    // Back to the editor's own file names, by the name each photo was sent under.
    const byName = new Map(sent.map((f, k) => [f.split('/').at(-1) as string, batch[k] as string]));
    const answered = new Set<string>();
    for (const p of r.ok ? (r.output as { photos: TrendPhoto[] }).photos : []) {
      const file = byName.get(p.file.replace(/^\.\//, ''));
      if (!file || answered.has(file)) continue;
      answered.add(file);
      out.push({ file, items: p.items });
    }
    failed.push(...batch.filter((f) => !answered.has(f)));
    onBatch?.(Math.min(start + TREND_BATCH, photos.length), photos.length);
  }
  return { photos: out, failed, tokens };
}

// As the hub keys a keyword (features/work/keywords-file.ts): spaces folded, lowercase.
export const keywordKey = (k: string) => k.trim().replace(/\s+/g, ' ').toLowerCase();

// Every keyword reference/keywords.txt already has, in any group ([bỏ] included: one retired stays retired).
export function knownKeywords(fileText: string): Set<string> {
  const known = new Set<string>();
  for (const raw of fileText.split('\n')) {
    const line = raw.trim();
    if (!line || line.startsWith('#') || /^\[.*\]$/.test(line)) continue;
    known.add(keywordKey(line));
  }
  return known;
}

// The new keywords, in the order the photos gave them: each once, none the file has, none the hub's rules would turn
// away by its words (a keyword whose products all fail the rules only spends searches).
export function newKeywords(photos: TrendPhoto[], known: Set<string>): string[] {
  const seen = new Set(known);
  const out: string[] = [];
  for (const p of photos)
    for (const item of p.items) {
      if (!item.inScope) continue;
      for (const raw of item.keywords) {
        const k = keywordKey(raw);
        if (!k || seen.has(k) || PROHIBITED.test(k) || OUT_OF_SCOPE.test(k) || /\p{Script=Han}/u.test(k)) continue;
        seen.add(k);
        out.push(k);
      }
    }
  return out;
}

// The file with `keywords` at the end of the group `header` ("[xuân trung quốc: 1-4]"). A group not in the file yet
// is put just above [quanh năm], after the season groups: the hub ranks season groups by their place in the file, so
// a new one does not push ahead of the ones the editors ordered.
export function addToGroup(fileText: string, header: string, keywords: string[]): string {
  if (!keywords.length) return fileText;
  const lines = fileText.split('\n');
  const at = lines.findIndex((l) => l.trim() === header);
  if (at >= 0) {
    let end = at + 1;
    while (end < lines.length && !/^\[.*\]$/.test(lines[end]?.trim() ?? '')) end++;
    // Before the blank lines and notes that lead into the next group.
    while (end > at + 1 && (!lines[end - 1]?.trim() || lines[end - 1]?.trim().startsWith('#'))) end--;
    lines.splice(end, 0, ...keywords);
    return lines.join('\n');
  }
  let before = lines.findIndex((l) => l.trim() === '[quanh năm]');
  if (before < 0) before = lines.findIndex((l) => l.trim() === '[bỏ]');
  if (before < 0) before = lines.length;
  // Above the notes that belong to that group.
  while (before > 0 && lines[before - 1]?.trim().startsWith('#')) before--;
  const note = '# Từ ảnh xu hướng bên Trung Quốc (trend-keywords), người duyệt trước khi deploy.';
  lines.splice(before, 0, note, header, ...keywords, '');
  return lines.join('\n');
}
