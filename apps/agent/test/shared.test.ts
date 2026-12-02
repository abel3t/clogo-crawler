import { spawnSync } from 'node:child_process';
import { mkdirSync, mkdtempSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';
import { dataHashOf, imageHashOf, largerPicture, packOnly, pictureId } from '../src/executors/shared.ts';
import type { Pipeline, Product } from '../src/pipeline.ts';

const pic = (id: string, host = 'p16-oec-sg', idc = 'my3') =>
  `https://${host}.ibyteimg.com/tos-alisg-i-aphluv4xwc-sg/${id}~tplv-aphluv4xwc-resize-webp:800:800.webp?dr=15582&t=555f072d&idc=${idc}`;
const A = '730d778c997441c38d31370ea1d07bff';
const B = '74e6fecdb2f840ccba8c88294803a715';
const C = 'b1303c6e577143e9b2d014995e5f9096';

const product = (over: Partial<Product> = {}): Product => ({
  itemId: '1729',
  title: 'Áo len',
  images: [pic(A), pic(B)],
  variants: [{ key: 'do', image: pic(C), sizes: ['M', 'L'] }],
  price: 199_000,
  rating: 4.6,
  reviewCount: 120,
  sold: 900,
  categories: ['Áo'],
  badges: [],
  sizeGuideImage: null,
  ...over,
});

describe('ảnh có đổi không: theo mã ảnh của TikTok, không theo link', () => {
  it('cùng ảnh qua máy chủ CDN khác, tham số khác: cùng mã; link dạng lạ thì lấy nguyên link', () => {
    expect(pictureId(pic(A))).toBe(A);
    expect(pictureId(pic(A, 'p16-oec-va', 'my'))).toBe(A);
    expect(pictureId('https://example.test/x.jpg')).toBe('https://example.test/x.jpg');
  });

  it('đổi CDN, đổi thứ tự ảnh: không đổi; thêm ảnh, đổi ảnh một màu: có đổi', () => {
    const base = imageHashOf(product());
    expect(imageHashOf(product({ images: [pic(B, 'p19-oec-sg'), pic(A, 'p16-oec-va', 'my')] }))).toBe(base);
    expect(imageHashOf(product({ images: [pic(A), pic(B), pic(C)] }))).not.toBe(base);
    expect(imageHashOf(product({ variants: [{ key: 'do', image: pic(A), sizes: ['M', 'L'] }] }))).not.toBe(base);
  });

  it('bước ảnh lấy ảnh 1200 px thay vì 800 px của trang; link dạng khác giữ nguyên', () => {
    expect(largerPicture(pic(A))).toContain(`${A}~tplv-aphluv4xwc-resize-webp:1200:1200.webp?`);
    expect(largerPicture('https://example.test/x.jpg')).toBe('https://example.test/x.jpg');
    expect(pictureId(largerPicture(pic(A)))).toBe(A);
  });

  it('page.json chỉ lưu lại khi trang đổi thật: giá, lượt bán, đánh giá, CDN thì không; size, tên thì có', () => {
    const base = dataHashOf(product());
    expect(dataHashOf(product({ price: 150_000, sold: 1200, reviewCount: 130, rating: 4.7 }))).toBe(base);
    expect(dataHashOf(product({ images: [pic(A, 'p16-oec-va'), pic(B, 'p16-oec-va')] }))).toBe(base);
    expect(dataHashOf(product({ variants: [{ key: 'do', image: pic(C), sizes: ['M'] }] }))).not.toBe(base);
    expect(dataHashOf(product({ title: 'Áo len mới' }))).not.toBe(base);
  });
});

describe('đóng gói đúng file cần', () => {
  it('chỉ những file kê ra, giữ đường dẫn dưới thư mục dữ liệu; không có gì để giữ thì báo lỗi', () => {
    const dataDir = mkdtempSync(join(tmpdir(), 'pipe-'));
    const folder = join(dataDir, 'renders', '1729');
    mkdirSync(join(folder, '_'), { recursive: true });
    for (const f of ['_-render-v3.webp', '_-render-v3.jpg', '_/drawing.png', '_/codex.log'])
      writeFileSync(join(folder, f), f);
    const p = { dataDir } as Pipeline;
    const out = packOnly(
      p,
      'renders/1729',
      [join(folder, '_-render-v3.webp'), join(folder, 'gone.webp')],
      join(dataDir, 'r.tgz'),
    );
    const listed = spawnSync('tar', ['-tzf', out], { encoding: 'utf8' }).stdout.trim().split('\n');
    expect(listed).toEqual(['renders/1729/_-render-v3.webp']);
    expect(() => packOnly(p, 'renders/1729', [join(folder, 'gone.webp')], join(dataDir, 'x.tgz'))).toThrow(/nothing/);
  });
});
