// ⑤ Render: the pictures the app shows, one for the product and one per colour in stock. The app never shows the
// shop's own photos (image rights), so every picture is drawn, even from a photo that is already a clean product shot.
// Each is a 960×1280 card (garment ~85% of the height) on the background the drawing chose for that garment.
//   1. Source: the first gallery photo that has what a drawing needs — the whole garment, one garment, facing the
//      camera (a symmetric outline), a product shot or the garment worn. Usually the listing's first photo.
//   2. draw   Codex redraws it as a studio flat lay ("style D", chosen 29/11: pressed, fastened as sold, laid flat
//      from above, on the plain grey backgroundFor gives its colour), in its colour, as one image.
//   3. Checks (free): colour ΔE and shape similarity against the source photo's own cutout. Claude reviews the
//      drawing next to the source (~7k tokens) only when the product has a print or a pattern, or the colour is off;
//      a major problem rejects it.
//   4. Colours (variants.ts): plain ones recoloured on this machine, the others drawn by the AI from this drawing.
// A rejected product picture is kept as 'rejected' and never published; the product is then left out of the catalog.
// A rejected colour only loses its own picture.
import { copyFileSync, existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import sharp from 'sharp';
import { runClaude } from '../claude.ts';
import { runCodex } from '../codex.ts';
import { dataPath, RENDER, TRYON } from '../config.ts';
import { gap, type Look, look, rgbHex } from '../ml/fidelity.ts';
import { readText, textOnFabric } from '../ml/ocr.ts';
import { backgroundFor, isPlain, mainColour, recolor, recolorable } from '../ml/recolor.ts';
import { backgroundMask, cutout, type Segmenter, writeCutout } from '../ml/segment.ts';
import { isWhiteGarment, withShadow } from '../ml/shadow.ts';
import type { Siglip } from '../ml/siglip.ts';
import { type Cut, cutPieces, cutQuality } from '../ml/tryon.ts';
import type { Category, Entry } from '../types.ts';
import { dot } from '../util.ts';
import type { ImagesData, Photo } from './images.ts';
import {
  aspectOf,
  cropCells,
  groupsFor,
  layoutFor,
  layoutPrompt,
  recolourPrompt,
  type VariantPhoto,
  variantPhotos,
} from './variants.ts';

// Model Codex draws with (--draw-model) and how hard it thinks (--draw-effort). gpt-6-luna drew style D as well as
// gpt-6.1-terra on 10 products (29/11) at about a fifth of the price per token; low effort saved nothing (no
// reasoning tokens either way).
export const drawModel: { name: string; effort: 'low' | 'medium' | 'high' } = { name: 'gpt-6-luna', effort: 'medium' };
// Claude reviews drawings against the source photo (--no-review turns it off).
export const reviewDrawings = { on: true };

// The rules come first and never change, so Codex serves them from its prompt cache; the product comes last.
export const STYLE = `Redraw the garment in the attached photo as a clean studio catalog product photo.
Rules:
- Draw it as sold, not as worn: freshly pressed, smooth fabric, no wrinkles or creases from a body or a pose; keep
  only folds that are part of the design (pleats, gathers, ruching).
- Fastened as sold: buttons done up, zips closed, collar closed and lying flat.
- Only the garment (every piece of a set): no person, skin, other clothes, accessories, hanger, props, labels or added
  text. Any opening shows only the garment's own inside fabric, never skin or a dark hole.
- Keep identical: color (no hue or brightness change), the cut (neckline or collar, waistband, sleeves, length, width),
  buttons, zips, pockets, seams, pleats, prints, stripes, checks, embroidery, printed logos and lettering, fabric look.
  Add or remove nothing. Remove watermarks.
- Laid perfectly flat, shot straight from above, symmetric, centered, garment about 85% of the image height.
- Background: the one plain neutral color given for this item, exactly, so the garment's edges and its shading
  stand clear of it; very soft contact shadow; even studio light; photorealistic, sharp. Portrait image, 1024x1536.
Layout by type:
- top: sleeves straight down along the sides (short sleeves flat out to the sides); a hood flat behind the collar.
- bottom: waistband at the top, legs straight, parallel and the same length.
- dress: full length, sleeves symmetric (puff sleeves keep their shape), skirt spread evenly, belt or tie fastened.
- set: the top laid above the bottom, centered on the same line, with a clear gap of background between them (they
  do not touch or overlap), so each piece can be cut out whole.`;

// `fix`: what Claude found wrong in a first drawing, for the second one. `background`: the colour to draw it on
// (backgroundFor), a light grey when not given.
export function drawPrompt(
  category: Category,
  facts: string[],
  printLines: string[],
  fix: string[] = [],
  background = '#ebebeb',
) {
  return `Call the built-in image_gen tool exactly once to draw ONE portrait image (1024x1536). Then reply with only
the word: done. Do not run any command, do not read or write any file, do not print, encode or describe the image.

${STYLE}

This item:
Type: ${category}${category === 'set' ? ' (a matching top and bottom sold together, drawn together)' : ''}
Background: plain ${background}
${facts.length ? `Listing (Vietnamese): ${facts.join('; ')}\n` : ''}${
  printLines.length
    ? `Small print lines on it (read from the photo): ${printLines.map((t) => `"${t}"`).join(', ')}. Write them exactly like this; copy all other lettering exactly from the photo.\n`
    : ''
}${fix.length ? `A first drawing was rejected for (Vietnamese): ${fix.join(' / ')}. Get exactly that right this time.\n` : ''}`;
}

// The listing's own words that say what the garment is: title and the specifications about cut, length and fabric,
// plus the style words from tagging.
export function listingFacts(title: string, specs: { name: string; value: string }[], hints: string[]): string[] {
  const keep = /vừa vặn|chiều dài|tay áo|chất liệu|cổ|kiểu|phong cách|brand|thương hiệu|mẫu|độ dày|co giãn|eo|ống/i;
  return [
    `title: ${title}`,
    ...specs
      .filter((x) => keep.test(x.name))
      .slice(0, 10)
      .map((x) => `${x.name}: ${x.value}`),
    ...(hints.length ? [`style: ${hints.join(', ')}`] : []),
  ];
}

// The small print, read by OCR on the source's fabric. OCR misreads big script lettering ("Start" as "larj") and the
// model then draws the misreading, so only confident lines of two words or more are kept: small print, which the
// model gets wrong on its own; big lettering it reads from the photo.
export function smallPrintLines(lines: { text: string; confidence: number }[]): string[] {
  const out = new Map<string, string>();
  for (const l of lines) {
    const k = l.text
      .toLowerCase()
      .replace(/[^\p{L}\p{N}]+/gu, ' ')
      .trim();
    if (k.includes(' ') && l.confidence >= 0.9 && !out.has(k)) out.set(k, l.text);
  }
  return [...out.values()].slice(0, 12);
}

type Models = { siglip: Siglip; segment: Segmenter };
export type Problem = { severity: 'major' | 'minor'; text: string };
export const hasMajor = (problems: Problem[]) => problems.some((x) => x.severity === 'major');
export type RenderOut = {
  color: string; // a variant key, '' for the product
  method: 'draw' | 'recolor';
  source: string; // what it was made from: a gallery photo (g0…), a colour's photo (c-<key>), or '_' (the drawing)
  file: string;
  raw: string; // the drawing before it was set on the card
  background: string | null;
  deltaE: number | null;
  similar: number | null;
  ok: boolean;
  problems?: Problem[];
  tokens: number;
};

// The card the app shows: the drawing's garment cut out (as the try-on pictures are, contact shadow and all left
// behind) on white. The drawing's own background is far from the garment so the cut is clean (backgroundFor), and
// looked dull on the card (grey behind a mint shirt, 04/12); a white or near-white garment gets a shadow hugging its
// outline instead, so it does not melt into the card. A drawing whose background is not plain cannot be cut cleanly
// and keeps its own background, as drawn. Returns the card's colour.
export async function composeDrawing(raw: string, out: string): Promise<string> {
  const { w, h, fill } = RENDER.canvas;
  const cut = await cutPieces(raw);
  const card =
    cut.plain >= RENDER.card.minPlain && cut.pieces.length
      ? await onWhite(cut, Math.round(w * fill), Math.round(h * fill))
      : null;
  const { png, bg } = card
    ? { png: card.png, bg: RENDER.card.bg }
    : await asDrawn(raw, Math.round(w * fill), Math.round(h * fill));
  const composed = sharp({ create: { width: w, height: h, channels: 3, background: bg } })
    .composite([{ input: png, gravity: 'centre' }])
    .png();
  const flat = await composed.toBuffer();
  await sharp(flat).webp({ quality: 82 }).toFile(out);
  await sharp(flat)
    .jpeg({ quality: 90 })
    .toFile(out.replace(/\.webp$/, '.jpg'));
  return bg;
}

// The garment's pieces on transparent, cropped and fitted inside fw×fh, with the hugging shadow when it is white.
async function onWhite(cut: Cut, fw: number, fh: number): Promise<{ png: Buffer }> {
  const { w, h } = cut;
  const keep = new Uint8Array(w * h);
  for (const p of cut.pieces) for (let i = 0; i < w * h; i++) if (p.mask[i]) keep[i] = 1;
  // One pixel in from the edge: the drawing's anti-aliased rim is half background, a grey fringe on white.
  const inner = new Uint8Array(w * h);
  let [x0, y0, x1, y1] = [w, h, -1, -1];
  for (let y = 0; y < h; y++)
    for (let x = 0; x < w; x++) {
      const i = y * w + x;
      if (!keep[i] || x === 0 || y === 0 || x === w - 1 || y === h - 1) continue;
      if (!keep[i - 1] || !keep[i + 1] || !keep[i - w] || !keep[i + w]) continue;
      inner[i] = 1;
      x0 = Math.min(x0, x);
      y0 = Math.min(y0, y);
      x1 = Math.max(x1, x);
      y1 = Math.max(y1, y);
    }
  const rgba = Buffer.alloc(w * h * 4, 0);
  for (let i = 0; i < w * h; i++) {
    if (!inner[i]) continue;
    cut.rgb.copy(rgba, i * 4, i * 3, i * 3 + 3);
    rgba[i * 4 + 3] = 255;
  }
  const garment = await sharp(rgba, { raw: { width: w, height: h, channels: 4 } })
    .extract({ left: x0, top: y0, width: x1 - x0 + 1, height: y1 - y0 + 1 })
    .resize(fw, fh, { fit: 'inside', kernel: 'lanczos3' })
    .png()
    .toBuffer({ resolveWithObject: true });
  const gw = garment.info.width;
  const gh = garment.info.height;
  // A soft edge instead of the mask's stair steps.
  const alpha = await sharp(garment.data).extractChannel(3).blur(0.6).raw().toBuffer();
  const rgb = await sharp(garment.data).removeAlpha().raw().toBuffer();
  const soft = await sharp(rgb, { raw: { width: gw, height: gh, channels: 3 } })
    .joinChannel(alpha, { raw: { width: gw, height: gh, channels: 1 } })
    .png()
    .toBuffer();
  return { png: isWhiteGarment(rgba, w * h) ? await withShadow(soft, RENDER.card.shadowPad) : soft };
}

// A drawing that cannot be cut, as drawn: trimmed to the garment and its shadow on its own background (the border's
// median, so no box shows around the garment).
async function asDrawn(raw: string, fw: number, fh: number) {
  const { data, info } = await sharp(raw)
    .flatten({ background: RENDER.canvas.bg })
    .removeAlpha()
    .raw()
    .toBuffer({ resolveWithObject: true });
  const ix = Math.round(info.width * 0.03);
  const iy = Math.round(info.height * 0.03);
  const at = (x: number, y: number, c: number) => data[(y * info.width + x) * 3 + c] as number;
  const border = (c: number) => {
    const v: number[] = [];
    for (let x = ix; x < info.width - ix; x += 4) v.push(at(x, iy, c), at(x, info.height - 1 - iy, c));
    for (let y = iy; y < info.height - iy; y += 4) v.push(at(ix, y, c), at(info.width - 1 - ix, y, c));
    return v.sort((a, b) => a - b)[Math.floor(v.length / 2)] as number;
  };
  const bg = `#${[0, 1, 2].map((c) => border(c).toString(16).padStart(2, '0')).join('')}`;
  const trimmed = await sharp(data, { raw: { width: info.width, height: info.height, channels: 3 } })
    .trim({ background: bg, threshold: 12 })
    .png()
    .toBuffer();
  return { png: await sharp(trimmed).resize(fw, fh, { fit: 'inside', kernel: 'lanczos3' }).png().toBuffer(), bg };
}

// The drawing's garment as a cutout, to measure it. Its background is plain, so it is separated by colour (crisp
// edges); the segmenter is only the fallback when the model did not keep it plain.
export async function cutDrawing(m: Models, raw: string, category: Category, out: string) {
  const bg = await backgroundMask(raw, 6);
  if (bg.plain) {
    const { data } = await sharp(raw).removeAlpha().raw().toBuffer({ resolveWithObject: true });
    return (await writeCutout(data, bg.garment, bg.w, bg.h, out)) ? out : null;
  }
  const jpg = raw.replace(/\.png$/, '.measure.jpg');
  await sharp(raw).resize(1024, 1024, { fit: 'inside' }).flatten({ background: '#ffffff' }).jpeg().toFile(jpg);
  return (await cutout(await m.segment(jpg), category, jpg, out)) ? out : null;
}

// What keeps a drawing from being cut out whole, as the try-on pictures are cut (ml/tryon.ts cutQuality): the
// background too close to the garment (a white tee drawn on near-white, 29/11; a white linen shirt on light grey whose
// shaded shoulder went with the background, 03/12), or the garment drawn more than once. Such a drawing gives broken
// try-on pictures, and a recolour of it keeps the lost part in the old colour.
const NO_CONTRAST = 'Nền gần trùng màu món đồ: không tách được món khỏi nền (nền phải tương phản rõ với món)';
const MANY = 'Ảnh vẽ có nhiều món: chỉ vẽ đúng một món';
export async function cutProblems(raw: string, category: Category): Promise<Problem[] | undefined> {
  const q = await cutQuality(raw, category);
  if (q.share >= TRYON.minShare && q.kept >= TRYON.minKept) return undefined;
  return [{ severity: 'major', text: q.many ? MANY : NO_CONTRAST }];
}

// The background a garment is drawn on, from the colour of its photo's cutout.
export const backgroundOf = async (cutFile: string) => rgbHex(backgroundFor(mainColour(await look(cutFile))));

// SigLIP similarity of two pictures' shapes, in greyscale so lighting and colour cast count less.
async function shapeSimilarity(m: Models, a: string, b: string) {
  const grey = async (f: string) => {
    const out = f.replace(/\.(jpe?g|png|webp)$/, '.grey.jpg');
    if (!existsSync(out))
      await sharp(f).flatten({ background: '#ffffff' }).greyscale().jpeg({ quality: 90 }).toFile(out);
    return out;
  };
  return dot(await m.siglip.image(await grey(a)), await m.siglip.image(await grey(b)));
}

// The worst colour one picture has that the other lacks, both ways: each colour on ≥3% of either garment against
// the other's nearest. The palette gap is weighted by share, so a wrong collar (5% of a T-shirt) hardly moves it;
// both ways, because a thin collar can be 1% of the shop's photo and 5% of the drawing ("Đen Cổ Trắng" passed as
// the black tee with a red collar when only the photo's colours were checked).
export function worstMiss(a: Look, b: Look): number {
  const oneWay = (from: Look, to: Look) =>
    Math.max(
      0,
      ...from.palette
        .filter((c) => c.share >= 0.03)
        .map((c) =>
          Math.min(...to.palette.map((d) => Math.hypot(c.lab[0] - d.lab[0], c.lab[1] - d.lab[1], c.lab[2] - d.lab[2]))),
        ),
    );
  return Math.max(oneWay(a, b), oneWay(b, a));
}

// The end of a Codex run's log, where it says why it stopped.
function codexTail(file: string) {
  if (!existsSync(file)) return 'no log';
  const lines = readFileSync(file, 'utf8').trim().split('\n');
  return lines.slice(-6).join(' | ').slice(-400);
}

// One Codex call, a few images in, one picture out; the image tool keeps its output and the pipeline takes it.
async function drawWith(job: string, images: string[], prompt: string) {
  mkdirSync(job, { recursive: true });
  const inputs: string[] = [];
  for (const [i, f] of images.entries()) {
    const input = join(job, `in-${i + 1}.jpg`);
    await sharp(f)
      .resize(RENDER.refSize, RENDER.refSize, { fit: 'inside', withoutEnlargement: true })
      .flatten({ background: '#ffffff' })
      .jpeg({ quality: 90 })
      .toFile(input);
    inputs.push(input);
  }
  writeFileSync(join(job, 'prompt.txt'), prompt);
  const run = await runCodex({
    dir: job,
    prompt,
    images: inputs,
    timeoutMin: RENDER.timeoutMin,
    sandbox: 'read-only',
    effort: drawModel.effort,
    model: drawModel.name || undefined,
  });
  const raw = join(job, 'drawing.png');
  if (run.generated.length) await sharp(run.generated.at(-1) as string).toFile(raw);
  return { tokens: run.tokens ?? 0, raw: existsSync(raw) ? raw : null };
}

// The source photo (requirements §4 pick order): person-free product shots first, then photos of it worn; within
// each, gallery order, then the colour photos. It must show the whole garment, facing the camera, large enough to
// read (minCoverage), and ONE garment: a photo of both colours side by side or a collage passes every outline check,
// so SigLIP is asked. None qualifies → no picture (no_cutout); a guess from a street photo invents the print.
export async function pickSource(m: Models, d: ImagesData): Promise<Photo | undefined> {
  const order = (p: Photo) => (p.name.startsWith('g') ? 0 : 100) + Number(p.name.slice(1));
  const worn = (p: Photo) => p.person || p.kind === 'person';
  const ordered = [...d.photos].sort((a, b) => Number(worn(a)) - Number(worn(b)) || order(a) - order(b));
  for (const p of ordered) {
    if (!p.cut || !p.cutJpg || !p.shape || !['product', 'person'].includes(p.kind)) continue;
    if (p.shape.symmetry < RENDER.frontSymmetryMin || (p.target ?? 0) < RENDER.minCoverage) continue;
    const [one] = await m.siglip.classify(await m.siglip.image(p.file), [
      d.category === 'set' ? 'a photo of one matching outfit set, a top and a bottom' : 'a photo of one single garment',
      d.category === 'set'
        ? 'a photo of two or more outfits side by side'
        : 'a photo of two or more garments side by side',
      'a collage of several photos with different colors',
    ]);
    if ((one as number) >= 0.5) return p;
  }
  return undefined;
}

// Claude compares the drawing with the source photo; problems are graded, only a major one rejects.
export const REVIEW_SCHEMA = {
  type: 'object',
  additionalProperties: false,
  required: ['problems'],
  properties: {
    problems: {
      type: 'array',
      items: {
        type: 'object',
        additionalProperties: false,
        required: ['severity', 'text'],
        properties: { severity: { type: 'string', enum: ['major', 'minor'] }, text: { type: 'string' } },
      },
    },
  },
};

const thing = (c: Category) => (c === 'set' ? 'outfit set (a matching top and bottom sold together)' : 'garment');

export async function review(dir: string, sourceFile: string, drawnJpg: string, category: Category) {
  const job = join(dir, 'review');
  mkdirSync(job, { recursive: true });
  copyFileSync(sourceFile, join(job, 'shop.jpg'));
  copyFileSync(drawnJpg, join(job, 'drawn.jpg'));
  const prompt = `Compare ./shop.jpg (the shop's real photo of one ${thing(category)}, maybe worn by a person) and ./drawn.jpg (a redrawn
catalog picture of it, laid flat). List every difference from what the shopper would receive, each graded:
- major: another garment type; a different cut (silhouette, length, width, neckline/collar, sleeves); missing, added
  or moved pockets, buttons, zips or seams; a different color or graphic; any changed, missing, added or misspelt
  word in text a shopper can read on a phone-sized picture (read the print in the shop photo yourself and compare
  word by word).
- minor: text too small to read on a phone-sized picture, the letters on a neck label or tag, punctuation, spacing,
  slight differences in lettering style or placement.
The drawing shows the garment as sold: pressed, fastened and laid flat, from the front. Wrinkles, an open collar or
undone buttons in the photo, the way it drapes on a body, a detail the photo shows only from the back or side, the
background, lighting, pose and the person are not problems. An empty list means it matches. Write each problem briefly
in Vietnamese.`;
  const r = await runClaude({
    dir: job,
    prompt,
    images: [join(job, 'shop.jpg'), join(job, 'drawn.jpg')],
    schema: REVIEW_SCHEMA,
    timeoutMin: 10,
  });
  writeFileSync(join(job, 'answer.json'), JSON.stringify(r.output ?? null, null, 2));
  const problems = (r.output as { problems?: Problem[] } | null)?.problems ?? null;
  return { tokens: r.tokens ?? 0, problems };
}

type Shot = { name: string; file: string; cut: string; cutJpg: string; mask?: string };

// A picture drawn from one photo (the product's source, or a patterned colour's own photo), checked against it. When
// Claude finds a major problem, it is drawn once more with that problem named (a crew neck drawn as a boat neck).
async function drawFromPhoto(
  m: Models,
  dir: string,
  color: string,
  shot: Shot,
  category: Category,
  facts: string[],
  fix: string[] = [],
): Promise<RenderOut | null> {
  const job = join(dir, color || '_', fix.length ? 'retry' : '');
  const ocr = readText([shot.file]).get(shot.file) ?? [];
  const printLines = shot.mask ? smallPrintLines(await textOnFabric(ocr, shot.mask)) : [];
  const background = await backgroundOf(shot.cut);
  const drawn = await drawWith(job, [shot.file], drawPrompt(category, facts, printLines, fix, background));
  if (!drawn.raw) return null;
  const file = join(dir, `${color || '_'}-${RENDER.promptVersion}.webp`);
  const out: RenderOut = {
    color,
    method: 'draw',
    source: shot.name,
    file,
    raw: drawn.raw,
    background: await composeDrawing(drawn.raw, file),
    deltaE: null,
    similar: null,
    ok: false,
    tokens: drawn.tokens,
  };
  const cutProblem = await cutProblems(drawn.raw, category);
  if (cutProblem) {
    out.problems = cutProblem;
    return fix.length ? out : retryWith(out);
  }
  const cut = await cutDrawing(m, drawn.raw, category, join(job, 'drawing.cut.png'));
  if (!cut) return out;
  out.similar = await shapeSimilarity(m, file.replace(/\.webp$/, '.jpg'), shot.cutJpg);
  out.deltaE = gap(await look(shot.cut), await look(cut)).colour;
  out.ok = out.similar >= RENDER.similarMin && out.deltaE <= RENDER.colourMax;

  // A print or a pattern (fine detail on the source's fabric), any lettering, or a colour that is off: Claude looks.
  const busy =
    printLines.length > 0 ||
    ocr.length > 0 ||
    (await look(shot.cut)).detail > RENDER.plainDetailMax ||
    out.deltaE > RENDER.reviewDeltaE;
  if (out.ok && reviewDrawings.on && busy) {
    const rv = await review(job, shot.file, file.replace(/\.webp$/, '.jpg'), category);
    out.tokens += rv.tokens;
    if (rv.problems) {
      out.problems = rv.problems;
      if (hasMajor(rv.problems)) out.ok = false;
    }
  }
  return !fix.length && out.problems && hasMajor(out.problems) ? retryWith(out) : out;

  async function retryWith(first: RenderOut): Promise<RenderOut> {
    const majors = (first.problems ?? []).filter((x) => x.severity === 'major').map((x) => x.text);
    const again = await drawFromPhoto(m, dir, color, shot, category, facts, majors);
    return again ? { ...again, tokens: again.tokens + first.tokens } : first;
  }
}

// A colour made from the product's drawing (recoloured here, or a cell of an AI layout): it must show that colour's
// photo's colour and keep the drawing's shape. Measured on a photo of it worn, the colour is rough (light, skin,
// jewellery), so the gap allowed is wider; whether each part (collar, cuffs) has the right colour Claude checks for
// the AI's pictures (reviewColours), since the palette is fooled by shadows and necklaces.
async function finishColour(
  m: Models,
  base: RenderOut,
  v: VariantPhoto,
  raw: string,
  method: RenderOut['method'],
  category: Category,
  tokens: number,
): Promise<RenderOut> {
  const file = join(base.file, '..', `${v.key}-${RENDER.promptVersion}.webp`);
  const out: RenderOut = {
    color: v.key,
    method,
    source: '_',
    file,
    raw,
    background: await composeDrawing(raw, file),
    deltaE: null,
    similar: null,
    ok: false,
    tokens,
  };
  const cutProblem = await cutProblems(raw, category);
  if (cutProblem) {
    out.problems = cutProblem;
    return out;
  }
  const cut = await cutDrawing(m, raw, category, raw.replace(/\.png$/, '.cut.png'));
  if (!cut) return out;
  const l = await look(cut);
  out.deltaE = gap(v.look, l).colour;
  out.similar = await shapeSimilarity(m, file.replace(/\.webp$/, '.jpg'), base.file.replace(/\.webp$/, '.jpg'));
  out.ok =
    out.deltaE <= RENDER.colourMax * (v.person ? 1.5 : 1) &&
    out.similar >= RENDER.variantSimilarMin &&
    (method !== 'recolor' || isPlain(l, '', 0.1));
  return out;
}

export const COLOURS_SCHEMA = {
  type: 'object',
  additionalProperties: false,
  required: ['colours'],
  properties: {
    colours: {
      type: 'array',
      items: {
        type: 'object',
        additionalProperties: false,
        required: ['n', 'problems'],
        properties: { n: { type: 'integer' }, problems: REVIEW_SCHEMA.properties.problems },
      },
    },
  },
};

// Claude compares each AI-drawn colour with the shop's photo of that colour, all of a product's in one call.
// Returns the problems per picture, in order (null when the review did not answer).
export async function reviewColours(job: string, pairs: { name: string; shop: string; drawn: string }[]) {
  mkdirSync(job, { recursive: true });
  for (const [i, p] of pairs.entries()) {
    copyFileSync(p.shop, join(job, `shop-${i + 1}.jpg`));
    copyFileSync(p.drawn, join(job, `drawn-${i + 1}.jpg`));
  }
  const prompt = `For n = 1 to ${pairs.length}, compare ./shop-n.jpg (the shop's photo of one color variant of a garment, maybe worn by
a person) and ./drawn-n.jpg (our flat-lay drawing of that variant). The variants are: ${pairs.map((p, i) => `${i + 1} "${p.name}"`).join(', ')}.
For each n, list what is wrong in the drawing, each graded:
- major: a part in another color than in the photo (body, collar, cuffs, trim, print), a contrast part missing or
  added, a clearly different shade (navy drawn as royal blue, maroon as bright red), or another garment.
- minor: a slightly different shade or brightness, small details.
Ignore the person, skin, hair, jewellery, watermarks, background, lighting, shadows, wrinkles and pose; judge the
color under the photo's light. An empty list means it matches. Write each problem briefly in Vietnamese.`;
  const r = await runClaude({
    dir: job,
    prompt,
    images: pairs.flatMap((_, i) => [join(job, `shop-${i + 1}.jpg`), join(job, `drawn-${i + 1}.jpg`)]),
    schema: COLOURS_SCHEMA,
    timeoutMin: 10,
  });
  writeFileSync(join(job, 'answer.json'), JSON.stringify(r.output ?? null, null, 2));
  const got = (r.output as { colours?: { n: number; problems: Problem[] }[] } | null)?.colours;
  return {
    tokens: r.tokens ?? 0,
    problems: pairs.map((_, i) => (got ? (got.find((c) => c.n === i + 1)?.problems ?? []) : null)),
  };
}

// Every colour in stock, from the product's drawing `base` (see variants.ts for which colour goes which way).
// `basePlain`: the garment the drawing shows is one colour, judged on the shop's photo it was drawn from (the
// drawing's own contact shadow is 4–5% of its cutout and would count as a second colour).
// `tokens`: what the layouts cost, shared by their colours (each picture carries only what was drawn for it alone).
// `ai: false`: only what costs no drawing (the drawing's own colour, plain colours recoloured on this machine); the
// colours that would need the AI are listed in `left`, to be drawn later (the crawl hub draws the main colour of many
// products first, the patterned colours once the app has users).
export async function renderColours(
  m: Models,
  e: Entry,
  d: ImagesData,
  base: RenderOut,
  basePlain: boolean,
  facts: string[],
  opts: { ai?: boolean } = {},
) {
  const ai = opts.ai ?? true;
  const left: string[] = [];
  const none = { colours: [] as RenderOut[], tokens: 0, left };
  const photos = await variantPhotos(m, e.product.itemId, d.category, e.product.variants);
  if (!photos.length) return none;
  const baseCut = await cutDrawing(m, base.raw, d.category, join(base.raw, '..', 'base.cut.png'));
  if (!baseCut) return none;
  const baseLook = await look(baseCut);
  const baseColour = mainColour(baseLook);
  const out: RenderOut[] = [];

  // The colour the drawing already shows needs no other picture.
  const same = photos
    .map((v) => ({ v, g: gap(v.look, baseLook).colour, w: worstMiss(v.look, baseLook) }))
    .filter((x) => x.g <= RENDER.colourMax && x.w <= RENDER.colourMax * 1.5)
    .sort((a, b) => a.g - b.g)[0];
  if (same) out.push({ ...base, color: same.v.key, deltaE: same.g, tokens: 0 });

  const toAi: VariantPhoto[] = [];
  for (const v of photos) {
    if (v.key === same?.v.key) continue;
    if (v.kind === 'pattern') {
      // Its pattern is its own: drawn from its photo, which must show it whole and from the front.
      if (v.front && !ai) left.push(v.key);
      else if (v.front) {
        const r = await drawFromPhoto(m, join(base.file, '..'), v.key, { ...v, name: `c-${v.key}` }, d.category, facts);
        if (r) out.push(r);
      }
      continue;
    }
    if (v.kind === 'plain' && basePlain && recolorable(baseColour, mainColour(v.look))) {
      const raw = join(base.file, '..', v.key, 'recolor.png');
      mkdirSync(join(raw, '..'), { recursive: true });
      const rc = await recolor(base.raw, mainColour(v.look), raw);
      if (rc && rc.clipped <= RENDER.clippedMax) {
        const r = await finishColour(m, base, v, raw, 'recolor', d.category, 0);
        if (r.ok) {
          out.push(r);
          continue;
        }
      }
    }
    if (ai) toAi.push(v);
    else left.push(v.key);
  }

  // The rest, drawn by the AI from the drawing: several to an image, as many as the garment's shape allows. A cell
  // that fails is drawn again alone, once.
  const drawnByAi = new Map<string, { v: VariantPhoto; r: RenderOut; cell: boolean }>();
  const alone = async (v: VariantPhoto) => {
    const drawn = await drawWith(
      join(base.file, '..', v.key, 'alone'),
      [base.raw, v.file],
      recolourPrompt(v.name, rgbHex(backgroundFor(mainColour(v.look)))),
    );
    if (drawn.raw)
      drawnByAi.set(v.key, {
        v,
        r: await finishColour(m, base, v, drawn.raw, 'draw', d.category, drawn.tokens),
        cell: false,
      });
  };
  const aspect = await aspectOf(base.raw);
  let tokens = 0;
  let at = 0;
  for (const [g, size] of groupsFor(aspect, toAi.length).entries()) {
    const group = toAi.slice(at, at + size);
    at += size;
    const l = size > 1 ? layoutFor(aspect, size) : null;
    if (!l) {
      for (const v of group) await alone(v);
      continue;
    }
    const job = join(base.file, '..', `layout-${g + 1}`);
    const drawn = await drawWith(
      job,
      [base.raw, ...group.map((v) => v.file)],
      layoutPrompt(
        l,
        group.map((v) => v.name),
      ),
    );
    tokens += drawn.tokens;
    const cells = drawn.raw ? await cropCells(drawn.raw, l, join(job, 'cell')) : group.map(() => null);
    for (const [i, v] of group.entries()) {
      const cell = cells[i];
      const r = cell ? await finishColour(m, base, v, cell, 'draw', d.category, 0) : null;
      if (r?.ok) drawnByAi.set(v.key, { v, r, cell: true });
      else await alone(v);
    }
  }

  // Claude checks every part's colour; a cell it rejects is drawn alone and checked again.
  for (const round of [1, 2]) {
    const check = [...drawnByAi.values()].filter((x) => x.r.ok && !x.r.problems);
    if (!reviewDrawings.on || !check.length) break;
    const rv = await reviewColours(
      join(base.file, '..', `review-colours-${round}`),
      check.map((x) => ({ name: x.v.name, shop: x.v.file, drawn: x.r.file.replace(/\.webp$/, '.jpg') })),
    );
    tokens += rv.tokens;
    const redo: VariantPhoto[] = [];
    for (const [i, x] of check.entries()) {
      x.r.problems = rv.problems[i] ?? undefined;
      if (x.r.problems && hasMajor(x.r.problems)) {
        x.r.ok = false;
        if (x.cell) redo.push(x.v);
      }
    }
    for (const v of redo) await alone(v);
  }
  return { colours: [...out, ...[...drawnByAi.values()].map((x) => x.r)], tokens, left };
}

export async function renderProduct(
  m: Models,
  e: Entry,
  d: ImagesData,
  hints: string[] = [],
  opts: { ai?: boolean } = {},
) {
  const p = e.product;
  const dir = dataPath('renders', p.itemId);
  mkdirSync(dir, { recursive: true });
  const source = await pickSource(m, d);
  if (!source?.cut || !source.cutJpg) return null;
  const facts = listingFacts(p.title, p.specifications, hints);
  const base = await drawFromPhoto(
    m,
    dir,
    '',
    { ...source, cut: source.cut, cutJpg: source.cutJpg },
    d.category,
    facts,
  );
  // Codex gave back no picture (its plan out of uses, a crash, a timeout): the product is fine, the drawing is not
  // done. Thrown, so the task fails and is drawn again later, instead of the product going to review as if it had no
  // photo to draw from.
  if (!base) throw new Error(`codex drew nothing: ${codexTail(join(dir, '_', 'codex.log'))}`);
  const basePlain = isPlain(await look(source.cut), '', source.person ? 0.1 : 0.03);
  const { colours, tokens, left } = base.ok
    ? await renderColours(m, e, d, base, basePlain, facts, opts)
    : { colours: [], tokens: 0, left: [] as string[] };
  return { base, colours, layoutTokens: tokens, left };
}
