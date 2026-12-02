import type { ExportUrlsRequest, ExportUrlsResponse } from '@clogo-crawler/protocol';
import type { Db } from '#/db/client.ts';
import { AppError } from '#/platform/errors.ts';
import { type FileUrls, itemFileKey } from '#/platform/files.ts';
import { exportRepository } from '../repository.ts';
import { isPictureImage, picturesVersion } from '../schema.ts';

// Each URL is a signature, and a Worker gets 10 ms of CPU: a request asks for this many at most.
export const MAX_URLS = 40;

// POST /export/urls: download URLs for the files the backend needs (a page whose hash changed, a new set of pictures).
// A name the product no longer has, or a picture already taken (deleted here), is left out.
export async function getExportUrlsUseCase(
  db: Db,
  input: ExportUrlsRequest,
  urls: FileUrls,
): Promise<ExportUrlsResponse> {
  if (input.items.reduce((n, i) => n + i.files.length, 0) > MAX_URLS) throw new AppError('INVALID', 'files');
  const items: ExportUrlsResponse['items'] = [];
  for (const item of input.items) {
    const row = await exportRepository.files(db, item);
    const files = row?.files ?? {};
    const taken = row?.takenVersion != null && row.takenVersion === picturesVersion(files);
    const out: Record<string, string> = {};
    for (const name of item.files) {
      const path = files[name];
      if (!path || (taken && isPictureImage(name))) continue;
      out[name] = await urls.url('GET', itemFileKey(item.region, item.marketplace, item.itemId, path));
    }
    items.push({ region: item.region, marketplace: item.marketplace, itemId: item.itemId, urls: out });
  }
  return { items };
}
