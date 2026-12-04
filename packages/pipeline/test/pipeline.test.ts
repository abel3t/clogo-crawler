// The pipeline's own tests, kept from web-crawler for the parts the agent uses: reading TikTok pages, the rules,
// the cut-out checks, the drawing's helpers, colour variants and try-on pieces.
import assert from 'node:assert/strict';
import { mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import sharp from 'sharp';
import { describe, it } from 'vitest';
import { classifyTitle } from '../src/classify.ts';
import { mediaType } from '../src/claude.ts';
import { RENDER, RULES, TRYON } from '../src/config.ts';
import { deltaE, toLab } from '../src/ml/fidelity.ts';
import { hasWatermark } from '../src/ml/ocr.ts';
import { backgroundFor, recolor } from '../src/ml/recolor.ts';
import { backgroundMask, fillHoles, maskIou } from '../src/ml/segment.ts';
import { cutPieces, cutQuality, cutWhole, defaultLength, placePiece } from '../src/ml/tryon.ts';
import { chartLength } from '../src/sizes.ts';
import { type BrowserPage, fromBrowserPage, fromExtractor } from '../src/sources/normalize.ts';
import {
  composeDrawing,
  drawPrompt,
  hasMajor,
  REVIEW_SCHEMA,
  smallPrintLines,
  worstMiss,
} from '../src/stages/render.ts';
import { checkRules } from '../src/stages/rules.ts';
import { STYLE_CUES, STYLE_SCHEMA, styleAsk, styleSystem, tidyScore } from '../src/stages/style.ts';
import { cropCells, groupsFor, kindOf, layoutFor, variantsToDraw } from '../src/stages/variants.ts';
import { keysOf } from '../src/taxonomy.ts';
import { Category, type Product } from '../src/types.ts';
import { slug } from '../src/util.ts';

const EXTRACTOR = fileURLToPath(new URL('../src/sources/tiktok-shop.mjs', import.meta.url));
const FIXTURE = fileURLToPath(new URL('./fixtures/tiktok-shop-product.json', import.meta.url));
// A real drawing (staging, 03/12, scaled to 384 px): a white linen shirt the model drew on #d4d4d4. Its shaded
// shoulder went with the background, so every colour recoloured from it had a bite out of it, and the try-on cut of
// the white one kept a ghost of the shirt.
const WHITE_SHIRT = fileURLToPath(new URL('./fixtures/white-shirt-low-contrast.png', import.meta.url));

const product = (over: Partial<Product> = {}): Product => ({
  region: 'vn',
  marketplace: 'tiktok',
  itemId: '1',
  url: 'https://shop.tiktok.com/view/product/1',
  title: 'Áo thun nữ form rộng cotton basic màu trơn',
  shop: { id: 's1', name: 'Shop', rating: 4.8 },
  badges: [],
  price: 150000,
  originalPrice: 200000,
  currency: 'VND',
  rating: 4.8,
  reviewCount: 120,
  sold: 3000,
  images: ['https://x/1.jpg'],
  sizeGuideImage: null,
  variants: [
    { key: 'den', name: 'Đen', image: null, sizes: ['S', 'M', 'L'], minPrice: 150000, maxPrice: 150000, stock: 20 },
  ],
  description: '',
  specifications: [],
  categories: [],
  reviews: [{ rating: 5, text: 'Đẹp', variant: null, date: '2026-09-01' }],
  crawledAt: '2026-11-14T00:00:00.000Z',
  source: 'crawler',
  ...over,
});

describe('normalize', () => {
  it('đọc review từ chữ trên trang khi dữ liệu trang không có (sao là icon: rating null)', async () => {
    const { reviewsFromText } = await import(EXTRACTOR);
    const text = `Đang hiển thị 17377/17377 đánh giá Đặt lại bộ lọc T**n · Đã xác minh mua hàng VN quần ok
      như mình đặt nhầm size Mặt hàng: Đen, 31-(62-68kg) 2025-12-28 M**w S** · Đã xác minh mua hàng VN vải và đường
      may trung bình Mặt hàng: Trắng, 29-(49-55kg) 2024-12-19 H** · VN đẹp 2026-10-16 Xem thêm`;
    const r = reviewsFromText(text);
    assert.deepEqual(
      r.map((x: { author: string | null; text: string; variant: string | null; time: string; rating: null }) => [
        x.author,
        x.text,
        x.variant,
        x.time.slice(0, 10),
        x.rating,
      ]),
      [
        // The reviewer's name is not kept (requirements 30/11 §2).
        [null, 'quần ok như mình đặt nhầm size', 'Đen, 31-(62-68kg)', '2025-12-28', null],
        [null, 'vải và đường may trung bình', 'Trắng, 29-(49-55kg)', '2024-12-19', null],
        [null, 'đẹp', null, '2026-10-16', null],
      ],
    );
  });

  it('đọc record của extractor từ trang TikTok thật (fixture của app)', async () => {
    const { extractTiktokProduct } = await import(EXTRACTOR);
    const router = JSON.parse(readFileSync(FIXTURE, 'utf8'));
    const p = fromExtractor(
      extractTiktokProduct(router, { url: 'https://shop.tiktok.com/view/product/1' }),
      '2026-11-14T00:00:00Z',
    );
    assert.equal(p.currency, 'VND');
    assert.ok(p.price && p.price > 0);
    assert.ok(!p.originalPrice || p.originalPrice > p.price);
    assert.equal(p.variants.length, 4);
    for (const v of p.variants) assert.match(v.key, /^[a-z0-9-]+$/);
    assert.ok(p.images.every((u) => u.startsWith('https://')));
    assert.ok(!p.categories.includes('TikTok Shop'));
  });

  it('đọc trang browser-ingest, gộp tên màu trùng khoá', () => {
    const page: BrowserPage = {
      productId: '42',
      title: 'Áo polo nam',
      shopName: 'YODY',
      sold: 10,
      rating: 4.6,
      reviewCount: 3,
      price: 219000,
      originalPrice: 199000, // not a discount: dropped
      categories: ['Men'],
      images: ['https://x/a.webp', 'http://not-https/b.jpg'],
      props: [
        {
          name: 'Màu sắc',
          values: [
            { value: 'Đen', image: 'https://x/den.webp' },
            { value: 'ĐEN', image: null },
          ],
        },
        { name: 'Kích cỡ', values: [{ value: 'M', image: null }] },
      ],
      skus: [
        { props: { 'Màu sắc': 'Đen', 'Kích cỡ': 'M' }, price: 219000, originalPrice: null, stock: 5 },
        { props: { 'Màu sắc': 'ĐEN', 'Kích cỡ': 'M' }, price: 229000, originalPrice: null, stock: 0 },
      ],
      specs: [],
      description: '',
      reviews: [{ rating: 5, body: 'ok', variant: 'Đen, M', date: '2026-01-01' }],
      readAt: '2026-11-12T13:40:26.976Z',
    };
    const p = fromBrowserPage(page);
    assert.equal(p.originalPrice, null);
    assert.deepEqual(p.images, ['https://x/a.webp']);
    assert.deepEqual(
      p.variants.map((v) => [v.key, v.sizes, v.stock]),
      [
        ['den', ['M'], 5],
        ['den-2', [], 0],
      ],
    );
  });

  it('slug giống khoá màu của backend', () => {
    assert.equal(slug('Xanh Than'), 'xanh-than');
    assert.equal(slug('Đỏ đô / Burgundy'), 'do-do-burgundy');
  });
});

describe('taxonomy', () => {
  it('slot trong code khớp taxonomy.yaml, mọi cấp đọc được', () => {
    assert.deepEqual([...keysOf('slot')].sort(), [...Category.options].sort());
    assert.deepEqual(keysOf('gender').sort(), ['men', 'unisex', 'women']);
    assert.equal(keysOf('occasion').length, 28);
    assert.equal(keysOf('style').length, 21);
    assert.deepEqual(keysOf('season'), ['freezing', 'cold', 'cool', 'warm', 'hot']);
  });
});

describe('rules', () => {
  it('keeps animal prints and flags underwear and wholesale shorthand', () => {
    for (const title of ['Áo thun zebra', 'Áo sơ mi in hình cobra']) {
      assert.deepEqual(checkRules(product({ title })).reasons, [], title);
    }
    for (const title of ['Áo sportbra', 'Áo sportsbra', 'Áo NuBra', 'Áo BRA-ren', 'Áo thun giá sỉ10'.normalize('NFD')]) {
      assert.ok(checkRules(product({ title })).reasons.some((r) => r.code === 'policy_flag'), title);
    }
  });

  it('xếp nam/nữ và loại đồ như backend', () => {
    assert.deepEqual(classifyTitle('Chân váy jean dáng A'), { gender: 'women', category: 'bottom' });
    assert.deepEqual(classifyTitle('Áo khoác dù nam chống nước'), { gender: 'men', category: 'outerwear' });
    // "Áo dài tay" is a long-sleeved top; an áo dài shows itself ("cách tân", "2 tà", "tay phồng"…).
    assert.equal(classifyTitle('Áo dài tay nữ cổ tròn basic')?.category, 'top');
    assert.equal(classifyTitle('Áo giữ nhiệt nam, áo dài tay nam bóng đá')?.category, 'top');
    assert.equal(classifyTitle('Áo dài cách tân nữ tay phồng')?.category, 'dress');
    assert.equal(classifyTitle('Áo dài tay phồng cổ vuông')?.category, 'dress');
    assert.equal(classifyTitle('Áo dài 2 tà dài tay nữ')?.category, 'dress');
    assert.deepEqual(classifyTitle('Túi xách da nữ đeo chéo'), { gender: 'women', category: 'bag' });
    assert.deepEqual(classifyTitle('Giày sneaker unisex đế bằng'), { gender: 'unisex', category: 'shoes' });
    assert.deepEqual(classifyTitle('Áo dài cách tân nữ'), { gender: 'women', category: 'dress' });
    assert.deepEqual(classifyTitle('Set bộ nữ áo croptop quần ống rộng'), { gender: 'women', category: 'set' });
    assert.equal(classifyTitle('Táo đỏ sấy khô'), null, 'áo must not match inside táo');
    // The product is named first: a pocket or a scarf mentioned later does not make it a bag or an accessory.
    assert.equal(classifyTitle('AV01-Áo Chống Nắng Chất Su mỏng - không có túi')?.category, 'top');
    assert.equal(classifyTitle('Áo thun nữ Poly form rộng kèm khăn')?.category, 'top');
    assert.equal(classifyTitle('Túi mộc canvas gói áo Owlbrand')?.category, 'bag');
  });

  it('cho qua món tốt, loại món thiếu điều kiện kèm lý do', () => {
    assert.deepEqual(checkRules(product()).reasons, []);
    const bad = checkRules(product({ title: 'Quần lót nữ cotton thoáng mát', sold: 10, rating: null }));
    assert.deepEqual(
      bad.reasons.map((r) => r.code),
      ['policy_flag', 'low_rating', 'low_sales'],
    );
  });

  it('bộ lọc cứng Phase 1: ≥ 4.0 sao, ≥ 30 đánh giá, ≥ 100 lượt bán, còn ít nhất 1 size; rating shop không lọc', () => {
    const codes = (over: Partial<Product>) => checkRules(product(over)).reasons.map((r) => r.code);
    assert.deepEqual(codes({ reviewCount: 29 }), ['low_rating']);
    assert.deepEqual(codes({ rating: 3.9 }), ['low_rating']);
    assert.deepEqual(codes({ sold: 99 }), ['low_sales']);
    assert.deepEqual(
      codes({ shop: { id: 's1', name: 'Shop', rating: 3.9 } }),
      [],
      'file Phú không lọc theo rating shop',
    );
    assert.deepEqual(codes({ price: 39000 }), [], 'không có giá tối thiểu mặc định');
    assert.deepEqual(codes({ title: 'Áo len nữ' }), [], 'tiêu đề ngắn không bị loại');
    // The crawl's own price range (§2 price_min / price_max).
    RULES.priceMin = 150000;
    RULES.priceMax = 800000;
    try {
      assert.deepEqual(codes({ price: 120000 }), ['price_outlier']);
      assert.deepEqual(codes({ price: 900000 }), ['price_outlier']);
      assert.deepEqual(codes({ price: 150000 }), []);
    } finally {
      RULES.priceMin = null;
      RULES.priceMax = null;
    }
    assert.deepEqual(
      codes({ variants: [{ ...(product().variants[0] as Product['variants'][number]), sizes: ['Freesize'] }] }),
      [],
      'freesize còn hàng là đủ',
    );
    assert.deepEqual(codes({ variants: [{ ...(product().variants[0] as Product['variants'][number]), sizes: [] }] }), [
      'out_of_stock',
    ]);
    assert.deepEqual(
      codes({ reviews: [{ rating: 5, text: 'Ok', variant: null, date: '2026-11-08' }] }),
      [],
      'review mới đăng không còn bị coi là listing mới',
    );
    // Phase 1 Tết: outer layers and skirts are in; shoes are not.
    assert.deepEqual(codes({ title: 'Áo hoodie nỉ bông form rộng unisex' }), []);
    assert.deepEqual(codes({ title: 'Chân váy chữ A xếp ly dáng dài' }), []);
    assert.deepEqual(codes({ title: 'Giày sneaker trắng nữ đế bằng' }), ['missing_tag']);
    // Functional wear is not for an outfit; fashion that only says "giữ nhiệt" or "tập gym" goes to the style check.
    assert.deepEqual(codes({ title: 'Áo Giữ Nhiệt Nam Dài Tay Có Khẩu Trang Liền Mũ Chất Thun Lạnh' }), [
      'missing_tag',
    ]);
    assert.deepEqual(codes({ title: 'Bộ Quần Áo Giữ Nhiệt Nam Áo Giữ Nhiệt Quần Legging Combat Pro' }), [
      'missing_tag',
    ]);
    assert.deepEqual(codes({ title: 'Áo thun giữ nhiệt nam bó cơ tập gym' }), ['missing_tag']);
    assert.deepEqual(codes({ title: 'Áo Giữ Nhiệt Thun Len Lông Thỏ Nữ Cổ Phối Ren Tay Dài' }), []);
    assert.deepEqual(codes({ title: 'Quần Dài Jogger Nam Nỉ Co Giãn Phong Cách Thể Thao Sport Tập Gym' }), []);
    assert.deepEqual(codes({ title: 'Áo phao nữ giữ nhiệt dáng ngắn' }), []);
    // Missing data is not a rejection either.
    const r = checkRules(product({ shop: { id: 's1', name: 'Shop', rating: null }, reviews: [] }));
    assert.deepEqual(r.reasons, []);
  });
});

describe('cutout holes', () => {
  it('lấp lỗ nhỏ kín bên trong, giữ lỗ lớn và khoảng chạm mép', () => {
    // 12x12: garment fills rows 1-10, cols 1-10; a 1-pixel hole at (5,5), a 4x4 hole at rows 2-5 cols 7-10... open to the edge? no:
    const w = 12,
      h = 12;
    const keep = new Uint8Array(w * h);
    for (let y = 1; y <= 10; y++) for (let x = 1; x <= 10; x++) keep[y * w + x] = 1;
    keep[5 * w + 3] = 0; // small enclosed hole
    for (let y = 6; y <= 9; y++) for (let x = 6; x <= 9; x++) keep[y * w + x] = 0; // 16 px enclosed hole
    fillHoles(keep, w, h, 0.05); // garment 83 px: holes up to ~4 px are filled
    assert.equal(keep[5 * w + 3], 1);
    assert.equal(keep[7 * w + 7], 0);
    assert.equal(keep[0], 0, 'background outside stays');
  });
});

describe('clean photo checks', () => {
  it('nhận watermark lát (đọc thành nhiều mảnh) và chữ vắt qua mép, giữ chữ in trên vải', async () => {
    const dir = mkdtempSync(join(tmpdir(), 'wm-'));
    const mask = join(dir, 'mask.png');
    // Garment in the middle half of a 100x100 photo.
    const m = Buffer.alloc(100 * 100);
    for (let y = 25; y < 75; y++) for (let x = 25; x < 75; x++) m[y * 100 + x] = 255;
    await sharp(m, { raw: { width: 100, height: 100, channels: 1 } })
      .png()
      .toFile(mask);
    const box = (x: number, y: number, w: number, text: string) => ({ x, y, w, h: 0.05, confidence: 1, text });
    assert.match(
      (await hasWatermark([box(0.05, 0.1, 0.3, 'E Core Store'), box(0.6, 0.8, 0.3, 'ore Store')], mask)) ?? '',
      /lặp lại/,
    );
    assert.match((await hasWatermark([box(0.1, 0.5, 0.3, 'SHOPNAME')], mask)) ?? '', /vắt qua mép/);
    assert.equal(await hasWatermark([box(0.3, 0.4, 0.4, 'PANORBIT')], mask), null, 'print on the fabric');
    assert.equal(await hasWatermark([box(0.0, 0.0, 0.2, 'Size M')], mask), null, 'text on the background only');
    rmSync(dir, { recursive: true, force: true });
  });

  it('mặt nạ nền trơn khớp với món đồ, nền không trơn thì báo plain=false', async () => {
    const dir = mkdtempSync(join(tmpdir(), 'bg-'));
    const photo = join(dir, 'p.png');
    const busy = join(dir, 'b.png');
    const px = Buffer.alloc(60 * 60 * 3, 240);
    for (let y = 15; y < 45; y++) for (let x = 15; x < 45; x++) px.fill(20, (y * 60 + x) * 3, (y * 60 + x) * 3 + 3);
    await sharp(px, { raw: { width: 60, height: 60, channels: 3 } })
      .png()
      .toFile(photo);
    const noisy = Buffer.from(px.map((v, i) => (i % 7 === 0 ? 0 : v)));
    for (let i = 0; i < 60 * 3; i++) noisy[i] = (i * 37) % 255; // a busy top row
    await sharp(noisy, { raw: { width: 60, height: 60, channels: 3 } })
      .png()
      .toFile(busy);
    const bg = await backgroundMask(photo);
    assert.equal(bg.plain, true);
    const mask = join(dir, 'm.png');
    await sharp(Buffer.from(bg.garment.map((v) => v * 255)), { raw: { width: 60, height: 60, channels: 1 } })
      .png()
      .toFile(mask);
    assert.equal(await maskIou(mask, bg.garment), 1);
    assert.equal((await backgroundMask(busy)).plain, false);
    rmSync(dir, { recursive: true, force: true });
  });
});

describe('render', () => {
  it('một ảnh vào, một ảnh ra: prompt dọc 1024x1536, có thông tin sản phẩm, chỉ chữ nhỏ OCR chắc chắn', () => {
    const p = drawPrompt('top', ['title: Áo thun boxy', "Brand: SIMON'C"], ['LOCAL BRAND']);
    assert.match(p, /exactly once to draw ONE portrait image \(1024x1536\)/);
    assert.match(p, /Brand: SIMON'C/);
    assert.match(p, /Small print lines on it \(read from the photo\): "LOCAL BRAND"/);
    assert.doesNotMatch(drawPrompt('bottom', [], []), /Small print/);
    // The fixed rules first, the product last: Codex serves the rules from its prompt cache.
    assert.ok(p.indexOf('Rules:') < p.indexOf('This item:'));
    assert.match(
      drawPrompt('top', [], [], ['Cổ áo khác']),
      /A first drawing was rejected for \(Vietnamese\): Cổ áo khác/,
    );
    assert.equal(
      drawPrompt('top', [], []).split('This item:')[0],
      drawPrompt('dress', ['title: x'], [], [], '#939393').split('This item:')[0],
    );
    // The background is the item's: a light garment on a darker grey, named in the item's part of the prompt.
    assert.match(
      drawPrompt('top', [], [], [], '#939393').split('This item:')[1] as string,
      /Background: plain #939393/,
    );
    // OCR misreads big script lettering: only confident lines of two words or more go into the prompt.
    const l = (text: string, confidence: number) => ({ text, confidence });
    assert.deepEqual(
      smallPrintLines([
        l('YOUDent', 0.95),
        l('larj', 0.9),
        l('LOCAL BRAND', 0.95),
        l('BUT YOU HAVE TO START', 0.6),
        l('local  brand', 0.99),
      ]),
      ['LOCAL BRAND'],
    );
    // Review: only a major problem rejects; the schema makes every problem carry a grade.
    assert.equal(hasMajor([{ severity: 'minor', text: 'chữ li ti khác' }]), false);
    assert.equal(
      hasMajor([
        { severity: 'minor', text: 'a' },
        { severity: 'major', text: 'sai màu' },
      ]),
      true,
    );
    assert.deepEqual(REVIEW_SCHEMA.properties.problems.items.required, ['severity', 'text']);
  });
});

describe('gọi Claude', () => {
  it('ảnh gửi kèm mang đúng loại theo nội dung file, không theo đuôi tên', async () => {
    const px = { create: { width: 2, height: 2, channels: 3 as const, background: '#fff' } };
    assert.equal(mediaType(await sharp(px).png().toBuffer()), 'image/png');
    assert.equal(mediaType(await sharp(px).webp().toBuffer()), 'image/webp');
    assert.equal(mediaType(await sharp(px).jpeg().toBuffer()), 'image/jpeg');
  });
});

describe('chấm gu', () => {
  it('Claude xem ảnh shop, chấm đẹp / hợp app / trend theo file xu hướng; phần cố định nằm ở system để được cache', () => {
    const sys = styleSystem('- Tweed đang lên');
    const ask = styleAsk({ title: 'Váy dạ tweed dài tay', price: 516369, category: 'dress', gender: 'women' });
    assert.match(ask, /Product: Váy dạ tweed dài tay/);
    assert.match(ask, /516\.369đ/);
    assert.match(sys, /- Tweed đang lên$/);
    assert.doesNotMatch(sys, /Váy dạ tweed/);
    assert.match(sys, /ignore the model's body, pose/);
    assert.match(sys, /- alluring: .*NOT alluring/);
    assert.match(sys, /will not be shown: give an empty name, no styles\n?\s*and no occasions/);
    assert.deepEqual(STYLE_SCHEMA.required, [
      'looks',
      'fit',
      'trend',
      'functional',
      'why',
      'name',
      'styles',
      'occasions',
    ]);
    assert.match(sys, /- beach: clothing for the beach/);
    assert.match(sys, /suit a beach trip even\s+when the shop does not say so/);
  });

  it('mọi phong cách app có đều có dấu hiệu nhận biết; phong cách và dịp mặc chỉ được chọn trong danh sách của app', () => {
    assert.deepEqual(Object.keys(STYLE_CUES).sort(), keysOf('style').sort());
    assert.deepEqual(STYLE_SCHEMA.properties.styles.items.properties.key.enum, keysOf('style'));
    assert.deepEqual(STYLE_SCHEMA.properties.occasions.items.properties.key.enum, keysOf('occasion'));
  });

  it('tên gọn một dòng, không dấu chấm; mỗi phong cách một lần (giữ điểm cao), mạnh trước', () => {
    const t = tidyScore({
      looks: 4,
      fit: 4,
      trend: 3,
      functional: false,
      why: '',
      name: '  Áo sơ mi   đũi cộc tay. ',
      styles: [
        { key: 'korean', score: 0.5 },
        { key: 'minimal', score: 0.8 },
        { key: 'korean', score: 0.9 },
      ],
      occasions: [
        { key: 'daily', score: 0.6 },
        { key: 'beach', score: 0.9 },
        { key: 'daily', score: 0.3 },
      ],
    });
    assert.deepEqual(t.occasions, [
      { key: 'beach', score: 0.9 },
      { key: 'daily', score: 0.6 },
    ]);
    assert.equal(t.name, 'Áo sơ mi đũi cộc tay');
    assert.deepEqual(t.styles, [
      { key: 'korean', score: 0.9 },
      { key: 'minimal', score: 0.8 },
    ]);
  });
});

describe('colour variants', () => {
  const v = (key: string, over: Partial<Product['variants'][number]> = {}) => ({
    key,
    name: key,
    image: `https://img.example/${key}.jpg`,
    sizes: ['M'],
    minPrice: null,
    maxPrice: null,
    stock: 5,
    ...over,
  });
  type Lab3 = [number, number, number];
  const lookOf = (palette: [Lab3, number][], detail = 1) => ({
    palette: palette.map(([lab, share]) => ({ lab, share })),
    detail,
    shape: { loose: 0, solidity: 1, symmetry: 1 },
  });

  it('chỉ màu còn hàng, có ảnh riêng, mỗi ảnh một lần', () => {
    const got = variantsToDraw([
      v('den'),
      v('het', { stock: 0 }),
      v('khong-anh', { image: null }),
      v('trung', { image: 'https://img.example/den.jpg' }),
      v('chua-ro', { stock: null }),
    ]);
    assert.deepEqual(
      got.map((x) => x.key),
      ['den', 'chua-ro'],
    );
  });

  it('trơn / phối màu / hoạ tiết: nhìn ảnh, và tên có chữ phối thì không coi là trơn', () => {
    const navy = lookOf([
      [[20, 5, -30], 0.6],
      [[30, 4, -28], 0.3],
      [[12, 3, -25], 0.1],
    ]);
    assert.equal(kindOf(navy, 'Xanh Coban'), 'plain');
    assert.equal(kindOf(navy, 'Đen Cổ Đỏ'), 'two-tone');
    const collar = lookOf([
      [[95, 0, 0], 0.9],
      [[45, 65, 45], 0.05],
      [[85, 0, 2], 0.05],
    ]);
    assert.equal(kindOf(collar, 'Trắng'), 'two-tone');
    // Worn: a necklace or hair on a few percent of the garment does not make it two-tone.
    const wornRed = lookOf([
      [[35, 50, 25], 0.7],
      [[28, 45, 20], 0.24],
      [[15, 2, 2], 0.06],
    ]);
    assert.equal(kindOf(wornRed, 'Đỏ Đô', false), 'two-tone');
    assert.equal(kindOf(wornRed, 'Đỏ Đô', true), 'plain');
    assert.equal(kindOf(lookOf([[[50, 30, 20], 1]], 20), 'Kẻ Đỏ'), 'pattern');
    // A collar drawn in the wrong colour barely moves the weighted gap but is the worst miss.
    const drawnWhite = lookOf([[[95, 0, 0], 1]]);
    assert.ok(worstMiss(collar, drawnWhite) > 60);
    assert.ok(worstMiss(collar, collar) < 1);
    // Both ways: a white collar on 1% of the shop photo still tells it from a drawing with a red one on 5%.
    const blackWhiteCollar = lookOf([
      [[8, 0, 0], 0.99],
      [[88, 0, 0], 0.01],
    ]);
    const blackRedCollar = lookOf([
      [[8, 0, 0], 0.95],
      [[45, 65, 45], 0.05],
    ]);
    assert.ok(worstMiss(blackWhiteCollar, blackRedCollar) > 60);
  });

  it('bố cục theo dáng: áo 4 màu/ảnh (2×2), quần dài 5 màu một hàng, chia đều', () => {
    assert.deepEqual(layoutFor(1.06, 4), { w: 1024, h: 1536, rows: 2, cols: 2 });
    assert.deepEqual(groupsFor(1.06, 4), [4]);
    assert.deepEqual(groupsFor(1.06, 9), [3, 3, 3]);
    assert.deepEqual(groupsFor(1.06, 6), [3, 3]);
    assert.deepEqual(groupsFor(1.06, 1), [1]);
    assert.equal(layoutFor(1.06, 5), null);
    assert.deepEqual(groupsFor(0.4, 5), [5]);
    assert.deepEqual(layoutFor(0.4, 4), { w: 1536, h: 1024, rows: 1, cols: 4 });
  });

  it('tô màu trên máy: áo đổi màu, giữ nền và bóng; màu lẫn vào nền thì đổi nền', async () => {
    const dir = mkdtempSync(join(tmpdir(), 'recolor-'));
    const W = 200;
    const H = 300;
    const px = Buffer.alloc(W * H * 3, 0xd0);
    for (let y = 60; y < 240; y++)
      for (let x = 50; x < 150; x++)
        px.fill(235 + Math.round(((x - 50) / 100) * 15), (y * W + x) * 3, (y * W + x) * 3 + 3);
    const raw = join(dir, 'white.png');
    await sharp(px, { raw: { width: W, height: H, channels: 3 } })
      .png()
      .toFile(raw);
    const labAt = async (f: string, x: number, y: number) => {
      const { data } = await sharp(f).raw().toBuffer({ resolveWithObject: true });
      const i = (y * W + x) * 3;
      return toLab(data[i] as number, data[i + 1] as number, data[i + 2] as number);
    };
    const navy: [number, number, number] = [22, 8, -35];
    const r = await recolor(raw, navy, join(dir, 'navy.png'));
    assert.deepEqual(r, { clipped: 0, background: '#d0d0d0' });
    assert.ok(deltaE(await labAt(join(dir, 'navy.png'), 100, 150), navy) < 4);
    // Shading kept: the right side stays lighter than the left, as drawn.
    assert.ok((await labAt(join(dir, 'navy.png'), 145, 150))[0] > (await labAt(join(dir, 'navy.png'), 55, 150))[0]);
    assert.ok(deltaE(await labAt(join(dir, 'navy.png'), 5, 5), toLab(0xd0, 0xd0, 0xd0)) < 1);
    const grey = await recolor(raw, toLab(0xd2, 0xd2, 0xd2), join(dir, 'grey.png'));
    assert.notEqual(grey?.background, '#d0d0d0');
    // Turned white, the shirt would come close to its light grey: the background goes to a darker grey.
    const white = await recolor(raw, toLab(0xf4, 0xf4, 0xf4), join(dir, 'white2.png'));
    assert.ok(
      deltaE(toLab(0xf4, 0xf4, 0xf4), toLab(...(backgroundFor(toLab(0xf4, 0xf4, 0xf4)) as [number, number, number]))) >=
        30,
    );
    assert.equal(
      white?.background,
      `#${backgroundFor(toLab(0xf4, 0xf4, 0xf4))
        .map((c) => c.toString(16).padStart(2, '0'))
        .join('')}`,
    );
    rmSync(dir, { recursive: true, force: true });
  });

  it('ảnh hiện lên nền trắng; ô lưới bị đè ra mép thì bỏ', async () => {
    const dir = mkdtempSync(join(tmpdir(), 'cells-'));
    const W = 400;
    const H = 600;
    const px = Buffer.alloc(W * H * 3, 0xe8);
    const box = (x0: number, y0: number, x1: number, y1: number) => {
      for (let y = y0; y < y1; y++) for (let x = x0; x < x1; x++) px.fill(40, (y * W + x) * 3, (y * W + x) * 3 + 3);
    };
    box(40, 40, 160, 260);
    box(240, 40, 360, 260);
    box(40, 340, 160, 560);
    box(180, 340, 300, 560); // crosses into the bottom-left cell: both cells are cut through
    const raw = join(dir, 'grid.png');
    await sharp(px, { raw: { width: W, height: H, channels: 3 } })
      .png()
      .toFile(raw);
    const got = await cropCells(raw, { w: W, h: H, rows: 2, cols: 2 }, join(dir, 'cell'));
    assert.deepEqual(
      got.map((f) => (f ? 'ok' : null)),
      ['ok', 'ok', null, null],
    );
    const bg = await composeDrawing(got[0] as string, join(dir, 'card.webp'));
    assert.equal(bg, '#ffffff');
    const meta = await sharp(join(dir, 'card.jpg')).metadata();
    assert.deepEqual([meta.width, meta.height], [960, 1280]);
    rmSync(dir, { recursive: true, force: true });
  });

  // A garment of `rgb` on a plain grey drawing, set on the card; the card's pixels just outside its left edge and
  // under its hem, as lightness.
  const besideGarment = async (rgb: number[], drawingBg = 0x70) => {
    const dir = mkdtempSync(join(tmpdir(), 'card-'));
    const W = 300;
    const H = 400;
    const px = Buffer.alloc(W * H * 3, drawingBg);
    for (let y = 50; y < 350; y++) for (let x = 60; x < 240; x++) px.set(rgb, (y * W + x) * 3);
    const raw = join(dir, 'drawing.png');
    await sharp(px, { raw: { width: W, height: H, channels: 3 } })
      .png()
      .toFile(raw);
    const bg = await composeDrawing(raw, join(dir, 'card.webp'));
    const { data, info } = await sharp(join(dir, 'card.jpg')).raw().toBuffer({ resolveWithObject: true });
    const at = (x: number, y: number) => data[(y * info.width + x) * 3] as number;
    // The garment fills 85% of the card's height, centred: 1088 px of 1280, so its left edge at 480 - 1088*0.3.
    const half = Math.round((1088 * 180) / 300 / 2);
    const out = { bg, side: at(480 - half - 2, 640), far: at(40, 640), hem: at(480, 640 + 544 + 3) };
    rmSync(dir, { recursive: true, force: true });
    return out;
  };

  it('áo trắng có bóng ôm sát viền trên nền trắng; áo màu khác thì không', async () => {
    const white = await besideGarment([0xfb, 0xfb, 0xfa]);
    assert.equal(white.bg, '#ffffff');
    assert.ok(white.far >= 250, `xa áo vẫn trắng (${white.far})`);
    assert.ok(white.side < 245, `sát mép áo có bóng (${white.side})`);
    assert.ok(white.hem < white.side + 10, `dưới gấu áo có bóng (${white.hem})`);
    const navy = await besideGarment([30, 40, 90], 0xe0);
    assert.ok(navy.side >= 248, `áo màu không có bóng (${navy.side})`);
  });
});

describe('try-on pictures', () => {
  // A drawing: plain #e0e0e0 background, navy garments, a soft contact shadow under the first one.
  const drawing = async (dir: string, boxes: [number, number, number, number][], shadow = true) => {
    const W = 300;
    const H = 450;
    const px = Buffer.alloc(W * H * 3, 0xe0);
    const fill = (x0: number, y0: number, x1: number, y1: number, rgb: number[]) => {
      for (let y = y0; y < y1; y++) for (let x = x0; x < x1; x++) px.set(rgb, (y * W + x) * 3);
    };
    const [x0, , x1, y1] = boxes[0] as [number, number, number, number];
    if (shadow) fill(x0 + 5, y1, x1 + 5, y1 + 8, [0xd2, 0xd2, 0xd2]);
    for (const b of boxes) fill(...b, [30, 40, 90]);
    const f = join(dir, 'drawing.png');
    await sharp(px, { raw: { width: W, height: H, channels: 3 } })
      .png()
      .toFile(f);
    return f;
  };

  it('tách món khỏi nền và bỏ bóng đổ; set tách thành áo trên, quần dưới', async () => {
    const dir = mkdtempSync(join(tmpdir(), 'tryon-'));
    const one = await cutPieces(await drawing(dir, [[100, 50, 200, 150]]));
    assert.equal(one.pieces.length, 1);
    assert.deepEqual(one.pieces[0]?.box, { x0: 100, y0: 50, x1: 199, y1: 149 }, 'bóng dưới áo không tính là áo');
    assert.ok(one.plain > 0.99);
    const set = await cutPieces(
      await drawing(
        dir,
        [
          [100, 40, 200, 160],
          [110, 190, 190, 420],
        ],
        false,
      ),
    );
    assert.deepEqual(
      set.pieces.map((p) => p.box.y0),
      [40, 190],
    );
    rmSync(dir, { recursive: true, force: true });
  });

  it('nền mỗi món cách xa độ sáng của món: áo sáng nền xám đậm hơn, áo tối nền xám nhạt', () => {
    for (let l = 0; l <= 100; l += 5) {
      const bg = toLab(...(backgroundFor([l, 0, 0]) as [number, number, number]));
      assert.ok(Math.abs(bg[0] - l) >= RENDER.backgroundGap - 1, `L ${l}: nền L ${bg[0].toFixed(1)}`);
      assert.ok(Math.abs(bg[1]) < 1 && Math.abs(bg[2]) < 1, 'xám trung tính');
    }
    assert.ok(toLab(...(backgroundFor(toLab(0xf6, 0xf6, 0xf6)) as [number, number, number]))[0] < 70, 'áo trắng');
    assert.ok(toLab(...(backgroundFor([22, 8, -35]) as [number, number, number]))[0] > 85, 'áo navy');
  });

  it('ảnh cắt phải giữ trọn món: nền gần trùng bóng của áo, hay vẽ nhiều món, thì không đạt', async () => {
    // The real drawing: the cut keeps under half of the shirt.
    const real = await cutQuality(WHITE_SHIRT, 'top');
    assert.ok(real.kept < TRYON.minKept, `kept ${real.kept}`);
    assert.equal(real.many, false);

    const dir = mkdtempSync(join(tmpdir(), 'cut-'));
    const W = 300;
    const H = 450;
    // A light grey garment shaded from 238 down to 200 on its left, on `bg`, with a soft contact shadow.
    const shaded = async (bg: number, name: string) => {
      const px = Buffer.alloc(W * H * 3, bg);
      for (let y = 60; y < 380; y++)
        for (let x = 80; x < 220; x++)
          px.fill(Math.round(200 + ((x - 80) / 140) * 38), (y * W + x) * 3, (y * W + x) * 3 + 3);
      for (let x = 85; x < 225; x++)
        for (let y = 380; y < 386; y++) px.fill(bg - 8, (y * W + x) * 3, (y * W + x) * 3 + 3);
      const f = join(dir, name);
      await sharp(px, { raw: { width: W, height: H, channels: 3 } })
        .png()
        .toFile(f);
      return f;
    };
    assert.ok((await cutQuality(await shaded(0xd4, 'light.png'), 'top')).kept < TRYON.minKept, 'nền xám nhạt');
    const garment = toLab(219, 219, 219);
    const bg = backgroundFor(garment)[0];
    assert.ok((await cutQuality(await shaded(bg, 'contrast.png'), 'top')).kept > 0.95, 'nền theo backgroundFor');

    // Three tees side by side: one is kept, and the drawing is said to show several.
    const px = Buffer.alloc(W * H * 3, 0xe8);
    for (const x0 of [20, 115, 210])
      for (let y = 150; y < 300; y++) for (let x = x0; x < x0 + 70; x++) px.set([30, 40, 90], (y * W + x) * 3);
    await sharp(px, { raw: { width: W, height: H, channels: 3 } })
      .png()
      .toFile(join(dir, 'three.png'));
    const three = await cutQuality(join(dir, 'three.png'), 'top');
    assert.ok(three.kept < TRYON.minKept && three.many);
    // A set is two pieces by design.
    const set = await cutQuality(join(dir, 'three.png'), 'set');
    assert.equal(set.many, false);
    rmSync(dir, { recursive: true, force: true });
  });

  it('8 px/cm trong khung: áo neo gấu ở đáy, quần neo cạp ở đỉnh, căn giữa theo cổ / cạp', async () => {
    const dir = mkdtempSync(join(tmpdir(), 'tryon-'));
    const cut = await cutPieces(
      await drawing(
        dir,
        [
          [100, 40, 200, 140],
          [110, 190, 190, 410],
        ],
        false,
      ),
    );
    const top = await placePiece(
      cut,
      cut.pieces[0] as (typeof cut.pieces)[number],
      'top',
      'women',
      60,
      join(dir, 'top.png'),
    );
    assert.deepEqual(top.frame, [640, 640]);
    assert.equal(top.bbox.y1 - top.bbox.y0 + 1, 480, '60 cm × 8 px');
    assert.equal(top.bbox.y1, 639, 'gấu sát đáy khung');
    assert.equal(top.hemY, 639);
    assert.equal((top.bbox.x0 + top.bbox.x1 + 1) / 2, 320, 'cổ áo ở giữa khung');
    assert.deepEqual(top.problems, []);
    assert.equal(top.shadow, false, 'áo màu không có bóng');
    const bottom = await placePiece(
      cut,
      cut.pieces[1] as (typeof cut.pieces)[number],
      'bottom',
      'men',
      100,
      join(dir, 'bottom.png'),
    );
    assert.deepEqual(bottom.frame, [720, 920]);
    assert.equal(bottom.bbox.y0, 0, 'cạp sát đỉnh khung');
    assert.equal(bottom.waistY, 0);
    const meta = await sharp(join(dir, 'top.png')).metadata();
    assert.deepEqual([meta.width, meta.height, meta.channels], [640, 640, 4], 'PNG nền trong suốt');
    const tooLong = await placePiece(
      cut,
      cut.pieces[0] as (typeof cut.pieces)[number],
      'top',
      'women',
      95,
      join(dir, 'long.png'),
    );
    assert.ok(tooLong.problems.includes('over_frame_height'));
    rmSync(dir, { recursive: true, force: true });
  });

  it('áo trắng: ảnh try-on có bóng ôm viền, trong khung, không đổi số đo', async () => {
    const dir = mkdtempSync(join(tmpdir(), 'tryon-'));
    const W = 300;
    const H = 450;
    const px = Buffer.alloc(W * H * 3, 0x60);
    for (let y = 40; y < 140; y++) for (let x = 100; x < 200; x++) px.set([0xfa, 0xfa, 0xf9], (y * W + x) * 3);
    const f = join(dir, 'white.png');
    await sharp(px, { raw: { width: W, height: H, channels: 3 } })
      .png()
      .toFile(f);
    const cut = await cutPieces(f);
    const top = await placePiece(
      cut,
      cut.pieces[0] as (typeof cut.pieces)[number],
      'top',
      'women',
      60,
      join(dir, 't.png'),
    );
    assert.equal(top.shadow, true);
    assert.equal(top.bbox.y1, 639, 'gấu vẫn sát đáy khung');
    const { data, info } = await sharp(join(dir, 't.png')).raw().toBuffer({ resolveWithObject: true });
    assert.deepEqual([info.width, info.height, info.channels], [640, 640, 4]);
    const alphaAt = (x: number, y: number) => data[(y * 640 + x) * 4 + 3] as number;
    assert.ok(alphaAt(top.bbox.x0 - 2, 400) > 0, 'sát mép áo có bóng');
    assert.equal(alphaAt(10, 10), 0, 'xa áo vẫn trong suốt');
    rmSync(dir, { recursive: true, force: true });
  });

  it('chiều dài: bảng size (size M, rồi freesize, rồi size giữa), không có thì mặc định theo món', () => {
    const row = (size: string, top: number | null, bottom: number | null = null) => ({
      size,
      topLengthCm: top,
      bottomLengthCm: bottom,
      dressLengthCm: null,
    });
    assert.deepEqual(chartLength({ sizes: [row('S', 62), row('M', 65), row('L', 68)] }, 'top'), { cm: 65, size: 'M' });
    assert.deepEqual(chartLength({ sizes: [row('Freesize', 58)] }, 'top'), { cm: 58, size: 'Freesize' });
    assert.deepEqual(
      chartLength({ sizes: [row('28', null, 98), row('30', null, 100), row('32', null, 102)] }, 'bottom'),
      { cm: 100, size: '30' },
    );
    assert.equal(chartLength({ sizes: [row('M', null)] }, 'top'), null);
    assert.equal(chartLength(null, 'top'), null);
    assert.equal(defaultLength('Áo thun nữ form rộng', 'top', 'women'), 60);
    assert.equal(defaultLength('Áo thun nam basic', 'top', 'men'), 70);
    assert.equal(defaultLength('Chân váy midi xếp ly', 'bottom', 'women'), 75);
    assert.equal(defaultLength('Quần short nam thể thao', 'bottom', 'men'), 45);
    assert.equal(defaultLength('Quần ống rộng nữ', 'bottom', 'women'), 95);
    // A set: the shirt's rule is the top's only; its trousers are trousers.
    const set = 'Bộ đũi xước áo cộc quần dài Nam (VẢI KHÔNG DÀY)Menswear Sơ Mi';
    assert.equal(defaultLength(set, 'top', 'men'), 75);
    assert.equal(defaultLength(set, 'bottom', 'men'), 100);
    assert.equal(defaultLength('Set blazer chân váy ngắn', 'bottom', 'women'), 40);
    assert.equal(defaultLength('Set croptop quần short', 'bottom', 'women'), 35);
    assert.equal(defaultLength('Áo dài cách tân nam', 'dress', 'men'), 105);
    assert.equal(defaultLength('Áo croptop nữ', 'top', 'women'), 42);
    // A set whose top lost its ruffle is not whole, though the set as a whole kept enough (its shorts are whole).
    assert.equal(cutWhole({ share: 0.4, kept: 0.87, pieceKept: 0.83, many: false }), false);
    assert.equal(cutWhole({ share: 0.4, kept: 0.95, pieceKept: 0.94, many: false }), true);
    // The title silent on length: the drawn shape says shorts or trousers; a title that says wins.
    const box = (w: number, h: number) => ({ x0: 0, y0: 0, x1: w, y1: h });
    const velvet = 'Sét Bộ Nhung Thu Đông, Chất Nhung Mềm Mịn';
    assert.equal(defaultLength(velvet, 'bottom', 'women', box(400, 260)), 35);
    assert.equal(defaultLength(velvet, 'bottom', 'men', box(400, 260)), 45);
    assert.equal(defaultLength(velvet, 'bottom', 'women', box(300, 390)), 65);
    assert.equal(defaultLength(velvet, 'bottom', 'women', box(300, 600)), 95);
    assert.equal(defaultLength('Quần short jean', 'bottom', 'women', box(300, 600)), 35);
    assert.equal(defaultLength(velvet, 'top', 'women', box(400, 260)), 60);
  });
});

describe('giá sản phẩm', () => {
  it('trang có lựa chọn quà tặng 1₫: giá và các màu như không có nó', async () => {
    const { extractTiktokProduct } = await import(EXTRACTOR);
    const read = (router: unknown) =>
      fromExtractor(
        extractTiktokProduct(router, { url: 'https://shop.tiktok.com/view/product/1' }),
        '2026-12-02T00:00:00Z',
      );
    const plain = read(JSON.parse(readFileSync(FIXTURE, 'utf8')));
    const router = JSON.parse(readFileSync(FIXTURE, 'utf8'));
    const info = Object.values(router.loaderData['(product_name_slug$)/(product_id)/page'].page_config.components_map)
      .map((c) => (c as { component_data?: { product_info?: Record<string, unknown> } }).component_data?.product_info)
      .find(Boolean) as { sale_props: { prop_name: string; sale_prop_values: object[] }[]; skus: object[] };
    const colour = info.sale_props[0] as { prop_name: string; sale_prop_values: object[] };
    colour.sale_prop_values.push({ prop_value_id: 'gift', prop_value: 'Áo tube màu ngẫu nhiên' });
    info.skus.push({
      sku_id: 'gift',
      sku_sale_props: [{ prop_name: colour.prop_name, prop_value: 'Áo tube màu ngẫu nhiên' }],
      price: { sale_price_decimal: '1', origin_price_decimal: '50000' },
      stock: 100,
    });
    const withGift = read(router);
    assert.equal(withGift.price, plain.price);
    assert.equal(withGift.variants.length, plain.variants.length);
  });

  it('quà tặng bán kèm 1₫ không phải giá của sản phẩm', async () => {
    const { realPrices } = await import('../src/sources/tiktok-shop.mjs');
    assert.deepEqual(realPrices([1, 255_411, 255_411, 189_000]), [255_411, 255_411, 189_000]);
    assert.deepEqual(realPrices([9_000, 129_000, 135_000]), [129_000, 135_000]);
    // A cheap product stays cheap; every option that cheap is kept.
    assert.deepEqual(realPrices([19_000, 25_000]), [19_000, 25_000]);
    assert.deepEqual(realPrices([500]), [500]);
  });
});

describe('thẻ sản phẩm trên trang tìm kiếm', () => {
  it('giá người mua trả lấy từ dữ liệu trang, không có thì đọc chữ trên thẻ (giá đầu tiên, không phải giá gạch)', async () => {
    const { extractTiktokSearch, priceFromText } = await import('../src/sources/tiktok-shop.mjs');
    assert.equal(priceFromText('Áo thun ₫98.349 ₫197.803 -50% Đã bán 98,2K'), 98349);
    assert.equal(priceFromText('Quần 129.000₫ 4.7 Đã bán 1,2K'), 129000);
    assert.equal(priceFromText('Không có giá'), null);
    const router = {
      loaderData: {
        page: {
          products: [
            { product_id: '1729427801636113250', title: 'Áo', product_price_info: { sale_price_decimal: '62087' } },
          ],
        },
      },
    };
    const cards = [
      {
        id: '1729427801636113250',
        url: 'https://shop.tiktok.com/vn/pdp/1729427801636113250',
        text: '₫70.000',
        labels: [],
      },
      {
        id: '1732146493100099547',
        url: 'https://shop.tiktok.com/vn/pdp/1732146493100099547',
        text: 'Set ₫98.349 ₫197.803',
        labels: [],
      },
    ];
    const { items } = extractTiktokSearch(router, cards, 'https://shop.tiktok.com/vn/s?q=ao');
    assert.deepEqual(
      items.map((x) => x.price),
      [62087, 98349],
    );
  });
});
