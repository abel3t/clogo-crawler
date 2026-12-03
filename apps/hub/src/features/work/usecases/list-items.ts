import { z } from 'zod';
import type { Db } from '#/db/client.ts';
import type { ItemState } from '#/db/schema.ts';
import { type FileUrls, itemFileKey } from '#/platform/files.ts';
import { workRepository } from '../repository.ts';

// The admin page's tabs: what the app shows, what waits for a person, what was turned down.
const TABS = {
  shown: ['active', 'out_of_stock'],
  review: ['needs_review'],
  rejected: ['rejected', 'removed'],
} as const satisfies Record<string, readonly ItemState[]>;

export const listItemsSchema = z.object({
  tab: z.enum(['shown', 'review', 'rejected']).default('shown'),
  // "<updatedAt>|<itemId>" of the last product of the page before.
  after: z
    .string()
    .max(200)
    .regex(/^[^|]+\|\d+$/)
    .optional(),
  // Each product signs a URL for its picture: kept small for the Worker's CPU.
  limit: z.coerce.number().int().min(1).max(40).default(24),
});
export type ListItemsInput = z.infer<typeof listItemsSchema>;

// The picture a product is known by: its main drawing, else its first.
const thumbOf = (files: Record<string, string>) =>
  files['render/default.webp'] ?? Object.entries(files).find(([n]) => n.startsWith('render/'))?.[1] ?? null;

export async function listItemsUseCase(db: Db, input: ListItemsInput, urls: FileUrls) {
  const [at, itemId] = input.after ? input.after.split('|') : [];
  const rows = await workRepository.listItems(
    db,
    [...TABS[input.tab]],
    input.limit,
    at && itemId ? { at, itemId } : null,
  );
  const items = await Promise.all(
    rows.map(async (r) => {
      const files = r.files ? (JSON.parse(r.files) as Record<string, string>) : {};
      const thumb = thumbOf(files);
      const facts = r.facts ? (JSON.parse(r.facts) as Record<string, unknown>) : {};
      return {
        region: r.region,
        marketplace: r.marketplace,
        itemId: r.itemId,
        url: r.url,
        itemState: r.itemState,
        step: r.step,
        status: r.status,
        rejectReason: r.rejectReason,
        lastError: r.lastError,
        title: facts.title ?? null,
        price: facts.price ?? null,
        sold: facts.sold ?? null,
        rating: facts.rating ?? null,
        category: facts.category ?? null,
        gender: facts.gender ?? null,
        commissionRate: r.commissionRate,
        updatedAt: r.updatedAt,
        changedAt: r.changedAt,
        thumb: thumb ? await urls.url('GET', itemFileKey(r.region, r.marketplace, r.itemId, thumb)) : null,
      };
    }),
  );
  const last = rows.at(-1);
  return { items, next: rows.length === input.limit && last ? `${last.updatedAt}|${last.itemId}` : null };
}
