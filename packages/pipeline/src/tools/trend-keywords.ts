// pnpm trend:keywords <photos or folders> [--group "xuân trung quốc: 1-4"] [--write]
// Reads photos of what is in style in China (saved by a person, see stages/trend-keywords.ts) and prints the search
// keywords reference/keywords.txt does not have yet, and the looks to note in reference/trends.txt. With --write the
// keywords go into that group of keywords.txt; deploying the hub is still the editor's step, after reading the diff.
import { mkdtempSync, readdirSync, readFileSync, statSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { extname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { parseArgs } from 'node:util';
import { addToGroup, knownKeywords, newKeywords, readTrendPhotos } from '../stages/trend-keywords.ts';

const { values, positionals } = parseArgs({
  allowPositionals: true,
  options: {
    group: { type: 'string' },
    write: { type: 'boolean' },
    keywords: {
      type: 'string',
      default: fileURLToPath(new URL('../../../../reference/keywords.txt', import.meta.url)),
    },
    help: { type: 'boolean' },
  },
});

const USAGE = `Dùng: pnpm trend:keywords <ảnh hoặc thư mục ảnh…> [--group "xuân trung quốc: 1-4"] [--write]
  Ảnh: jpg, png, webp chụp/lưu từ Douyin, Xiaohongshu, Taobao (ảnh sản phẩm, ảnh outfit, ảnh chụp màn hình).
  --group  nhóm trong keywords.txt, dạng "tên: tháng-tháng" (bắt buộc khi --write)
  --write  thêm từ khoá mới vào nhóm đó; xem lại bằng git diff rồi mới deploy hub`;

const PHOTO = new Set(['.jpg', '.jpeg', '.png', '.webp', '.avif', '.gif']);

function photosIn(paths: string[]): string[] {
  const out: string[] = [];
  // pnpm runs the script from the repo root; INIT_CWD is where the editor typed the command.
  for (const p of paths.map((x) => resolve(process.env.INIT_CWD ?? process.cwd(), x))) {
    if (statSync(p).isDirectory())
      out.push(
        ...readdirSync(p)
          .filter((f) => PHOTO.has(extname(f).toLowerCase()))
          .sort()
          .map((f) => join(p, f)),
      );
    else if (PHOTO.has(extname(p).toLowerCase())) out.push(p);
  }
  return out;
}

if (values.help || !positionals.length) {
  console.log(USAGE);
  process.exit(values.help ? 0 : 1);
}
// The same shape the hub reads (features/work/keywords-file.ts), so the group is searched in those months.
const header = values.group ? `[${values.group.trim()}]` : null;
if (header && !/^\[[^:\]]+:\s*\d{1,2}\s*-\s*\d{1,2}\]$/.test(header)) {
  console.error(`--group phải có dạng "tên: tháng-tháng", ví dụ "xuân trung quốc: 1-4" (nhận: ${values.group})`);
  process.exit(1);
}
if (values.write && !header) {
  console.error('--write cần --group');
  process.exit(1);
}
const photos = photosIn(positionals);
if (!photos.length) {
  console.error('Không thấy ảnh nào (jpg, png, webp, avif, gif).');
  process.exit(1);
}

const dir = mkdtempSync(join(tmpdir(), 'trend-keywords-'));
console.log(`${photos.length} ảnh, gửi Claude theo lượt (thư mục làm việc: ${dir})`);
const r = await readTrendPhotos(dir, photos, (done, all) => console.log(`  ${done}/${all}`));
writeFileSync(join(dir, 'answers.json'), JSON.stringify(r.photos, null, 2));

for (const p of r.photos) {
  console.log(`\n${p.file}`);
  if (!p.items.length) console.log('  (không thấy món nào)');
  for (const i of p.items)
    console.log(`  ${i.inScope ? '•' : '×'} ${i.garment}${i.inScope ? `\n      ${i.keywords.join(' | ')}` : ''}`);
}
if (r.failed.length) console.log(`\nClaude không trả lời cho ${r.failed.length} ảnh:\n  ${r.failed.join('\n  ')}`);

const fileText = readFileSync(values.keywords, 'utf8');
const fresh = newKeywords(r.photos, knownKeywords(fileText));
const looks = [...new Set(r.photos.flatMap((p) => p.items.filter((i) => i.inScope).map((i) => i.trend.trim())))];

console.log(`\nTừ khoá mới (${fresh.length}, đã bỏ từ khoá keywords.txt có sẵn và từ khoá luật hub sẽ loại):`);
console.log(fresh.join('\n') || '(không có)');
console.log('\nKiểu đang lên, để ghi vào reference/trends.txt nếu hợp gu app:');
console.log(looks.map((l) => `- ${l}`).join('\n') || '(không có)');
console.log(`\n~${r.tokens} token Claude; câu trả lời đầy đủ: ${join(dir, 'answers.json')}`);

if (values.write && header && fresh.length) {
  writeFileSync(values.keywords, addToGroup(fileText, header, fresh));
  console.log(`\nĐã thêm ${fresh.length} từ khoá vào ${header} trong ${values.keywords}. Xem git diff rồi deploy hub.`);
}
