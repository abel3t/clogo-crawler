import type { ExportTakenRequest, ExportTakenResponse } from '@clogo-crawler/protocol';
import type { Db } from '#/db/client.ts';
import type { Drop } from '#/features/work/retention.ts';
import { itemFileKey } from '#/platform/files.ts';
import { exportRepository } from '../repository.ts';
import { isPictureImage, picturesVersion } from '../schema.ts';

// POST /export/taken: the backend copied these sets of pictures into the app's own storage, so their files go here.
// Their names stay in the row (the lists, render.json and tryon.json, say a drawing was made: a product back from a
// rejection with the same pictures is not drawn again). A set that is no longer the product's is ignored.
export async function takeExportUseCase(
  db: Db,
  input: ExportTakenRequest,
  drop: Drop,
  now = Date.now(),
): Promise<ExportTakenResponse> {
  const at = new Date(now).toISOString();
  const keys: string[] = [];
  let taken = 0;
  for (const item of input.items) {
    const row = await exportRepository.files(db, item);
    const files = row?.files ?? {};
    if (picturesVersion(files) !== item.version) continue;
    if (!(await exportRepository.markTaken(db, item, item.version, at))) continue;
    taken++;
    for (const [name, path] of Object.entries(files)) {
      if (isPictureImage(name)) keys.push(itemFileKey(item.region, item.marketplace, item.itemId, path));
    }
  }
  if (keys.length) await drop.keys(keys);
  return { taken };
}
