// Reads reference/taxonomy.yaml, the controlled vocabulary (requirements §2), and offers the title-keyword vote the
// classifier uses as its second opinion. Nothing here hard-codes a value: a new occasion or slot is a YAML change.
import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { parse } from 'yaml';
import { z } from 'zod';

const Value = z.object({
  key: z.string(),
  label: z.string(),
  keywords: z.array(z.string()).optional(),
  range_c: z.tuple([z.number().nullable(), z.number().nullable()]).optional(),
  stage: z.number().optional(),
  en: z.string().optional(), // for FashionSigLIP
  image: z.number().min(0).max(1).optional(), // weight of the photo's vote (src/profile.ts)
});
const Level = z.object({
  required: z.boolean(),
  min: z.number().optional(),
  max: z.number(),
  values: z.array(Value).min(1),
  flags: z.array(Value).optional(),
});
export const Taxonomy = z.object({
  version: z.number(),
  region: Level,
  season: Level,
  age_band: Level,
  gender: Level,
  occasion: Level,
  style: Level,
  slot: Level,
  // Words that make a listing a bundle of several garments (a set): tagged per garment, so not one product.
  bundle_keywords: z.array(z.string()),
});
export type Taxonomy = z.infer<typeof Taxonomy>;
export type LevelName = 'region' | 'season' | 'age_band' | 'gender' | 'occasion' | 'style' | 'slot';

const FILE = fileURLToPath(new URL('../reference/taxonomy.yaml', import.meta.url));
let cached: Taxonomy | undefined;
export function taxonomy(): Taxonomy {
  cached ??= Taxonomy.parse(parse(readFileSync(FILE, 'utf8')));
  return cached;
}

export const keysOf = (level: LevelName) => taxonomy()[level].values.map((v) => v.key);

// A keyword matches as whole words: "áo" must not match inside "táo". Returns where it starts, or -1.
const wordRe = (kw: string) =>
  new RegExp(`(^|[^\\p{L}\\p{N}])(${kw.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')})($|[^\\p{L}\\p{N}])`, 'iu');
const reCache = new Map<string, RegExp>();
const position = (text: string, kw: string) => {
  let re = reCache.get(kw);
  if (!re) {
    re = wordRe(kw.toLowerCase());
    reCache.set(kw, re);
  }
  const m = re.exec(text);
  return m ? m.index + (m[1] as string).length : -1;
};
const matches = (text: string, kw: string) => position(text, kw) >= 0;

// Every keyword found in the text as whole words, with where it is: [start, end). Keywords found inside a longer one
// found at an overlapping place are dropped ("nỉ" inside "nỉ 2 da", "váy" inside "chân váy").
export function findKeywords(text: string, keywords: readonly string[]): { kw: string; at: number; end: number }[] {
  const t = text.normalize('NFC').toLowerCase();
  const found: { kw: string; at: number; end: number }[] = [];
  for (const kw of keywords) {
    const i = position(t, kw);
    if (i >= 0) found.push({ kw, at: i, end: i + kw.length });
  }
  return found
    .filter((a) => !found.some((b) => b !== a && b.kw.length > a.kw.length && b.at < a.end && a.at < b.end))
    .sort((a, b) => a.at - b.at || b.kw.length - a.kw.length);
}
export const hasKeyword = (text: string, keywords: readonly string[]) => {
  const t = text.normalize('NFC').toLowerCase();
  return keywords.some((kw) => matches(t, kw));
};

// Each value whose keywords appear in the text, best first. A Vietnamese title names the product first ("Áo chống
// nắng … không có túi" is a top, not a bag), so the earliest match wins; at the same place the longer keyword is the
// more specific one ("chân váy" over "váy", "áo khoác" over "áo").
export function keywordVotes(level: LevelName, text: string): { key: string; at: number; length: number }[] {
  const t = text.toLowerCase();
  return taxonomy()
    [level].values.map((v) => {
      let at = Number.POSITIVE_INFINITY;
      let length = 0;
      for (const kw of v.keywords ?? []) {
        const i = position(t, kw);
        if (i < 0) continue;
        if (i < at || (i === at && kw.length > length)) {
          at = i;
          length = kw.length;
        }
      }
      return { key: v.key, at, length };
    })
    .filter((x) => x.length > 0)
    .sort((a, b) => a.at - b.at || b.length - a.length);
}

export const isBundle = (title: string) => taxonomy().bundle_keywords.some((kw) => matches(title.toLowerCase(), kw));
