// The seller's size chart, read from its picture (TikTok's size guide is an image): each size's garment lengths in
// cm, which set a try-on picture's scale (crawl requirements 30/11 §6). Claude reads it (the Claude plan, ~3k tokens);
// a chart with no lengths (a weight-to-size guide, a model's photo) gives none, and the default lengths are used.
import { mkdirSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { runClaude } from './claude.ts';
import { download } from './stages/images.ts';

export type SizeRow = {
  size: string;
  topLengthCm: number | null;
  bottomLengthCm: number | null;
  dressLengthCm: number | null;
};
export type SizeChart = { sizes: SizeRow[] };

const len = { type: ['number', 'null'] };
export const SIZE_SCHEMA = {
  type: 'object',
  additionalProperties: false,
  required: ['sizes'],
  properties: {
    sizes: {
      type: 'array',
      items: {
        type: 'object',
        additionalProperties: false,
        required: ['size', 'topLengthCm', 'bottomLengthCm', 'dressLengthCm'],
        properties: { size: { type: 'string' }, topLengthCm: len, bottomLengthCm: len, dressLengthCm: len },
      },
    },
  },
};

export async function readSizeChart(dir: string, url: string): Promise<{ chart: SizeChart | null; tokens: number }> {
  mkdirSync(dir, { recursive: true });
  if (!(await download(url, join(dir, 'size.jpg')))) return { chart: null, tokens: 0 };
  const prompt = `./size.jpg is a shop's size chart for one garment (Vietnamese, sometimes English or Chinese). For each size
row, give the garment's length in cm, measured top to hem:
- topLengthCm: the top's length ("dài áo", "chiều dài áo", "length"),
- bottomLengthCm: trousers' or a skirt's length ("dài quần", "dài váy" of a skirt, "chiều dài quần"),
- dressLengthCm: a dress's, jumpsuit's or áo dài's length ("dài đầm", "dài váy" of a dress, "dài áo dài").
A set's chart may give both a top and a bottom length. Convert inches to cm. Use null for a length the chart does not
give. Body measures (height, weight, bust, waist, hip) are not garment lengths: ignore them. If the picture is not a
size chart with garment lengths, answer an empty list.`;
  const r = await runClaude({ dir, prompt, images: [join(dir, 'size.jpg')], schema: SIZE_SCHEMA, timeoutMin: 5 });
  writeFileSync(join(dir, 'answer.json'), JSON.stringify(r.output ?? null, null, 2));
  const chart = (r.output as SizeChart | null) ?? null;
  return { chart: chart?.sizes ? chart : null, tokens: r.tokens ?? 0 };
}

export type Part = 'top' | 'bottom' | 'dress';

// The length to scale by: size M (the requirements' reference), else free size, else the middle size.
export function chartLength(chart: SizeChart | null, part: Part): { cm: number; size: string } | null {
  const key = part === 'top' ? 'topLengthCm' : part === 'bottom' ? 'bottomLengthCm' : 'dressLengthCm';
  const rows = (chart?.sizes ?? []).filter(
    (r) => typeof r[key] === 'number' && (r[key] as number) > 10 && (r[key] as number) < 200,
  );
  if (!rows.length) return null;
  const name = (r: SizeRow) => r.size.trim().toLowerCase();
  const pick =
    rows.find((r) => name(r) === 'm') ??
    rows.find((r) => /free|fs|one size|freesize/.test(name(r))) ??
    (rows[Math.floor((rows.length - 1) / 2)] as SizeRow);
  return { cm: pick[key] as number, size: pick.size };
}
