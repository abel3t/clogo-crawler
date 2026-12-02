import { z } from 'zod';
import type { Db } from '#/db/client.ts';
import { workRepository } from '../repository.ts';

export const addItemsSchema = z.object({
  region: z.string().default('vn'),
  marketplace: z.string().default('tiktok'),
  items: z
    .array(
      z.object({
        itemId: z.string().regex(/^\d{5,25}$/),
        url: z.url(),
        priority: z.number().int().min(0).max(999).default(0),
      }),
    )
    .min(1)
    .max(500),
});
export type AddItemsInput = z.infer<typeof addItemsSchema>;

// Products a person adds by hand; one already known is left as it is.
export async function addItemsUseCase(db: Db, input: AddItemsInput, now = Date.now()) {
  const at = new Date(now).toISOString();
  const added = await workRepository.insertItems(
    db,
    input.items.map((i) => ({
      region: input.region,
      marketplace: input.marketplace,
      itemId: i.itemId,
      url: i.url,
      priority: i.priority,
      itemState: 'candidate' as const,
      step: 'pdp' as const,
      status: 'ready' as const,
      notBefore: at,
      firstSeenAt: at,
      updatedAt: at,
    })),
  );
  return { added, known: input.items.length - added };
}
