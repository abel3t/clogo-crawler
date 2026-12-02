import { z } from 'zod';
import type { Db } from '#/db/client.ts';
import { workRepository } from '../repository.ts';

export const addKeywordsSchema = z.object({
  region: z.string().default('vn'),
  marketplace: z.string().default('tiktok'),
  keywords: z
    .array(
      z.object({
        keyword: z.string().trim().min(1).max(100),
        group: z.string().trim().min(1).max(60),
        priority: z.number().int().min(0).max(999).default(0),
      }),
    )
    .min(1)
    .max(500),
});
export type AddKeywordsInput = z.infer<typeof addKeywordsSchema>;

// Keywords the hub searches by itself; one already known is left as it is.
export async function addKeywordsUseCase(db: Db, input: AddKeywordsInput, now = Date.now()) {
  const at = new Date(now).toISOString();
  const added = await workRepository.insertKeywords(
    db,
    input.keywords.map((k) => ({
      region: input.region,
      marketplace: input.marketplace,
      keyword: k.keyword,
      keywordGroup: k.group,
      priority: k.priority,
      step: 'search' as const,
      status: 'ready' as const,
      notBefore: at,
      createdAt: at,
      updatedAt: at,
    })),
  );
  return { added, known: input.keywords.length - added };
}
