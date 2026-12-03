import { z } from 'zod';
import type { Db } from '#/db/client.ts';
import { AppError } from '#/platform/errors.ts';
import { itemFileKey } from '#/platform/files.ts';
import { afterReview, appFacingChange } from '../flow.ts';
import { workRepository } from '../repository.ts';
import { type Drop, retainFiles } from '../retention.ts';
import type { ItemKey } from './get-item.ts';

export const reviewItemSchema = z.object({
  action: z.enum(['approve', 'retry', 'drop']),
  // The product's updatedAt as the person saw it: a product that changed since is not decided on blindly.
  seenAt: z.string().max(40),
});
export type ReviewItemInput = z.infer<typeof reviewItemSchema>;

// A person's decision on the admin page (flow.ts afterReview), written like a step's outcome: the files the new state
// no longer needs are let go, and the backend is told when what the app shows changed.
export async function reviewItemUseCase(db: Db, key: ItemKey, input: ReviewItemInput, drop: Drop, now = Date.now()) {
  const row = await workRepository.itemForReview(db, key.region, key.marketplace, key.itemId);
  if (!row) throw new AppError('NOT_FOUND', 'product');
  if (row.status === 'leased' || row.updatedAt !== input.seenAt) throw new AppError('ITEM_BUSY');
  let set = afterReview(row, input.action, now);
  if (!set) throw new AppError('NOT_POSSIBLE', input.action);
  const at = new Date(now).toISOString();
  const { keep, drop: gone } = retainFiles(
    row.files ?? {},
    {},
    {
      itemState: set.itemState ?? row.itemState,
      step: set.step ?? row.step,
      nextDueAt: set.nextDueAt,
    },
  );
  set = { ...set, files: keep, updatedAt: at, ...(appFacingChange(row.itemState, set, []) ? { changedAt: at } : {}) };
  if (!(await workRepository.applyReview(db, row, row.updatedAt, set))) throw new AppError('ITEM_BUSY');
  if (gone.length) await drop.keys(gone.map((p) => itemFileKey(row.region, row.marketplace, row.itemId, p)));
  return { itemState: set.itemState ?? row.itemState, step: set.step ?? row.step, updatedAt: at };
}
