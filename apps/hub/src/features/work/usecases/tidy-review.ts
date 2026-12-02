import type { Db } from '#/db/client.ts';
import { itemFileKey } from '#/platform/files.ts';
import { workRepository } from '../repository.ts';
import type { Drop } from '../retention.ts';
import { REVIEW_KEEP } from '../schema.ts';

// Hourly: a product waiting for a person keeps everything its steps made (retention.ts), for whoever looks. Nobody
// looking within REVIEW_KEEP.ms, the big working files go (the cutouts, the failed drawings: most of the storage);
// its page stays, so drawing it again starts from cutting the photos out again.
export async function tidyReviewUseCase(db: Db, drop: Drop, now = Date.now()) {
  const before = new Date(now - REVIEW_KEEP.ms).toISOString();
  const rows = await workRepository.reviewFilesBefore(db, before, REVIEW_KEEP.batch);
  const tidied = rows.flatMap((r) => {
    const files = r.files ?? {};
    const gone = Object.keys(files).filter((n) => (REVIEW_KEEP.names as readonly string[]).includes(n));
    if (!gone.length) return [];
    const keep = Object.fromEntries(Object.entries(files).filter(([n]) => !gone.includes(n)));
    return [{ ...r, keep, gone: gone.map((n) => itemFileKey(r.region, r.marketplace, r.itemId, files[n] as string)) }];
  });
  if (!tidied.length) return { tidied: 0 };
  // The rows first: a file is deleted only once no row names it.
  await workRepository.setFiles(db, tidied, new Date(now).toISOString());
  await drop.keys(tidied.flatMap((t) => t.gone));
  return { tidied: tidied.length };
}
