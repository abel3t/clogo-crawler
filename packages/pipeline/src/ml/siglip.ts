// Marqo-FashionSigLIP v1 (Apache 2.0) on this machine: image and text in one 768-dimension space, tuned on fashion
// products. Used for the photo check, the product vector, duplicates and tags.
// Its text side learnt English: every text given to it here is English, never the Vietnamese titles.
import {
  AutoProcessor,
  AutoTokenizer,
  env,
  RawImage,
  SiglipTextModel,
  SiglipVisionModel,
} from '@huggingface/transformers';
import type { Category } from '../types.ts';
import { dot } from '../util.ts';

export const SIGLIP = 'Marqo/marqo-fashionSigLIP';

export type Kind = 'product' | 'wrong_type' | 'collage' | 'banner' | 'fabric' | 'person' | 'fragment';
const GARMENT: Record<Category, string> = {
  top: 'shirt or top',
  outerwear: 'jacket, coat, hoodie or cardigan',
  bottom: 'pair of pants, shorts or skirt',
  dress: 'dress',
  shoes: 'pair of shoes',
  bag: 'bag',
  accessory: 'fashion accessory such as a hat, belt, scarf, sunglasses or jewellery',
  set: 'matching two-piece outfit set, a top and pants or a skirt in the same fabric',
};
const OTHER: Record<Category, Category> = {
  top: 'bottom',
  outerwear: 'bottom',
  bottom: 'top',
  dress: 'bottom',
  shoes: 'bag',
  bag: 'shoes',
  accessory: 'top',
  set: 'dress',
};
const kindPrompts = (c: Category): [Kind, string][] => [
  ['product', `a product photo of a single ${GARMENT[c]} on a plain background`],
  ['wrong_type', `a product photo of a single ${GARMENT[OTHER[c]]} on a plain background`],
  ['collage', 'a collage of several product photos in different colors'],
  ['banner', 'an advertising banner with text, icons and a size chart'],
  ['fabric', 'a close-up of fabric texture'],
  ['person', 'a photo of a person wearing clothes'],
  ['fragment', 'a torn fragment of clothing with missing parts'],
];

function softmax(logits: number[]) {
  const max = Math.max(...logits);
  const exp = logits.map((l) => Math.exp(l - max));
  const sum = exp.reduce((a, b) => a + b, 0);
  return exp.map((e) => e / sum);
}

export async function loadSiglip(cacheDir: string) {
  env.cacheDir = cacheDir;
  const tokenizer = await AutoTokenizer.from_pretrained(SIGLIP);
  const textModel = await SiglipTextModel.from_pretrained(SIGLIP, { dtype: 'q8' });
  const processor = await AutoProcessor.from_pretrained(SIGLIP);
  const visionModel = await SiglipVisionModel.from_pretrained(SIGLIP, { dtype: 'fp32' });

  const textCache = new Map<string, Float32Array>();
  async function texts(list: string[]): Promise<Float32Array[]> {
    const missing = list.filter((t) => !textCache.has(t));
    if (missing.length) {
      const { text_embeds } = await textModel(tokenizer(missing, { padding: 'max_length', truncation: true }));
      for (const [i, v] of (text_embeds.normalize().tolist() as number[][]).entries()) {
        textCache.set(missing[i] as string, Float32Array.from(v));
      }
    }
    return list.map((t) => textCache.get(t) as Float32Array);
  }

  const imageCache = new Map<string, Float32Array>();
  async function image(file: string): Promise<Float32Array> {
    let v = imageCache.get(file);
    if (!v) {
      const { image_embeds } = await visionModel(await processor(await RawImage.read(file)));
      v = Float32Array.from((image_embeds.normalize().tolist() as number[][])[0] as number[]);
      imageCache.set(file, v);
    }
    return v;
  }

  return {
    image,
    texts,
    // Which kind of photo it is: one product, a collage, a banner... Zero-shot against short descriptions.
    async kind(file: string, category: Category): Promise<{ kind: Kind; p: number }> {
      const prompts = kindPrompts(category);
      const img = await image(file);
      const t = await texts(prompts.map(([, s]) => s));
      const p = softmax(t.map((e) => 100 * dot(img, e)));
      const best = p.indexOf(Math.max(...p));
      return { kind: (prompts[best] as [Kind, string])[0], p: p[best] as number };
    },
    // Probability of each label among `labels` (English descriptions), for tags.
    async classify(vec: Float32Array, labels: string[]): Promise<number[]> {
      const t = await texts(labels);
      return softmax(t.map((e) => 100 * dot(vec, e)));
    },
  };
}
export type Siglip = Awaited<ReturnType<typeof loadSiglip>>;
