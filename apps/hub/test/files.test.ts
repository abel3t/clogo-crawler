import { describe, expect, it } from 'vitest';
import type { FileBucket } from '../src/features/files/schema.ts';
import { readFileUseCase } from '../src/features/files/usecases/read-file.ts';
import { writeFileUseCase } from '../src/features/files/usecases/write-file.ts';
import { addItemsSchema, addItemsUseCase } from '../src/features/work/usecases/add-items.ts';
import { getUploadUrlsUseCase } from '../src/features/work/usecases/get-upload-urls.ts';
import { hubFileUrls, r2FileUrls, verifyHubFileUrl } from '../src/platform/files.ts';
import { openTestDb } from './db.ts';
import { connectAgent, done, goodPage, HUB, imagesOk, itemRow, leaseOne, NOW, SECRET } from './work.ts';

const query = (url: string) => Object.fromEntries(new URL(url).searchParams);

describe('file giữa các bước', () => {
  it('link do hub ký: đúng phương thức, đúng file, còn hạn mới dùng được', async () => {
    const put = await hubFileUrls(SECRET, HUB, NOW).url('PUT', 'items/vn/tiktok/1/page.json');
    expect(put.startsWith(`${HUB}/files/items/vn/tiktok/1/page.json?m=PUT&exp=`)).toBe(true);
    const q = query(put);
    expect(await verifyHubFileUrl(SECRET, 'PUT', 'items/vn/tiktok/1/page.json', q, NOW)).toBe(true);
    expect(await verifyHubFileUrl(SECRET, 'GET', 'items/vn/tiktok/1/page.json', q, NOW)).toBe(false);
    expect(await verifyHubFileUrl(SECRET, 'PUT', 'items/vn/tiktok/2/page.json', q, NOW)).toBe(false);
    expect(await verifyHubFileUrl('other-secret', 'PUT', 'items/vn/tiktok/1/page.json', q, NOW)).toBe(false);
    expect(await verifyHubFileUrl(SECRET, 'PUT', 'items/vn/tiktok/1/page.json', q, NOW + 61 * 60_000)).toBe(false);
  });

  it('link R2 ký sẵn (FILES_MODE r2) trỏ thẳng vào bucket', async () => {
    const urls = r2FileUrls({
      FILES_MODE: 'r2',
      HUB_KEY: SECRET,
      CF_ACCOUNT_ID: 'acc',
      R2_BUCKET: 'crawl-pool-files',
      R2_ACCESS_KEY_ID: 'key',
      R2_SECRET_ACCESS_KEY: 'secret',
    });
    const url = new URL(await urls.url('PUT', 'items/vn/tiktok/1/page.json'));
    expect(url.origin + url.pathname).toBe(
      'https://acc.r2.cloudflarestorage.com/crawl-pool-files/items/vn/tiktok/1/page.json',
    );
    expect(url.searchParams.get('X-Amz-Expires')).toBe('3600');
    expect(url.searchParams.get('X-Amz-Signature')).toMatch(/^[0-9a-f]{64}$/);
  });

  it('chỉ máy đang giữ việc mới xin được link tải lên; bước sau chỉ nhận link tải về file nó cần', async () => {
    const { db, close } = await openTestDb();
    const a = await connectAgent(db, 'mac');
    const b = await connectAgent(db, 'vps');
    await addItemsUseCase(
      db,
      addItemsSchema.parse({ items: [{ itemId: '800001', url: 'https://x.test/800001' }] }),
      NOW,
    );
    const pdp = await leaseOne(db, a, 'pdp');
    expect(pdp.files).toEqual({});
    const files = hubFileUrls(SECRET, HUB, NOW);
    const up = await getUploadUrlsUseCase(db, a, { leaseToken: pdp.leaseToken, put: ['page.json'] }, files, NOW);
    expect(Object.keys(up.put)).toEqual(['page.json']);
    // Under the lease's own folder, and only until the lease ends.
    expect(up.put['page.json']).toMatch(/\/files\/items\/vn\/tiktok\/800001\/l[\w-]{10}\/page\.json\?m=PUT/);
    expect(up.expiresAt).toBe(pdp.leaseUntil);
    // Not b's lease.
    await expect(
      getUploadUrlsUseCase(db, b, { leaseToken: pdp.leaseToken, put: ['page.json'] }, files, NOW),
    ).rejects.toMatchObject({
      code: 'LEASE_LOST',
    });

    await done(db, a, pdp, goodPage(), NOW, { files: ['page.json'] });
    const images = await leaseOne(db, b, 'images');
    expect(Object.keys(images.files)).toEqual(['page.json']);
    const pageFolder = (await itemRow(db, '800001')).files?.['page.json'];
    expect(pageFolder).toMatch(/^l[\w-]{10}\/page\.json$/);
    await done(db, b, images, imagesOk, NOW, { files: ['images.tgz', 'vector.f32'] });
    const stored = (await itemRow(db, '800001')).files ?? {};
    expect(Object.keys(stored).sort()).toEqual(['images.tgz', 'page.json', 'vector.f32']);
    // render reads the page and the cutouts, not the vector.
    const render = await leaseOne(db, a, 'render');
    expect(Object.keys(render.files).sort()).toEqual(['images.tgz', 'page.json']);
    // Each lease its own folder; the page stays where the pdp lease put it.
    expect(stored['page.json']).toBe(pageFolder);
    expect(stored['images.tgz']?.split('/')[0]).not.toBe(pageFolder?.split('/')[0]);
    // Once ended, no more uploads on that lease.
    await expect(
      getUploadUrlsUseCase(db, b, { leaseToken: images.leaseToken, put: ['x.png'] }, files, NOW),
    ).rejects.toMatchObject({
      code: 'LEASE_LOST',
    });
    await close();
  });

  it('FILES_MODE hub: tải lên rồi tải về qua chính hub (R2 local); chữ ký sai thì như không có file', async () => {
    const { env, close } = await openTestDb();
    const bucket = env.FILES as FileBucket;
    const urls = hubFileUrls(SECRET, HUB, NOW);
    const key = 'items/vn/tiktok/900001/page.json';
    const bytes = new TextEncoder().encode('{"title":"Áo len"}');
    // The Worker passes the request's body, whose length R2 knows from Content-Length; here, the bytes.
    const body = { stream: bytes.buffer as ArrayBuffer, length: bytes.length, contentType: 'application/json' };
    expect(await writeFileUseCase(bucket, SECRET, key, query(await urls.url('PUT', key)), body, NOW)).toEqual({
      stored: key,
    });
    const file = await readFileUseCase(bucket, SECRET, key, query(await urls.url('GET', key)), NOW);
    expect(file.contentType).toBe('application/json');
    expect(JSON.parse(await new Response(file.body).text())).toEqual({ title: 'Áo len' });

    // A GET signature does not upload; a forged one reads nothing.
    await expect(
      writeFileUseCase(bucket, SECRET, key, query(await urls.url('GET', key)), body, NOW),
    ).rejects.toMatchObject({
      code: 'NOT_FOUND',
    });
    const forged = { ...query(await urls.url('GET', key)), sig: '0'.repeat(64) };
    await expect(readFileUseCase(bucket, SECRET, key, forged, NOW)).rejects.toMatchObject({ code: 'NOT_FOUND' });
    await close();
  });
});
