import { z } from 'zod';
import type { Db } from '#/db/client.ts';
import { AppError } from '#/platform/errors.ts';
import { type FileUrls, itemFileKey } from '#/platform/files.ts';
import { workRepository } from '../repository.ts';

export const itemKeySchema = z.object({
  region: z.string().max(8).default('vn'),
  marketplace: z.string().max(20).default('tiktok'),
  itemId: z.string().regex(/^\d{1,30}$/),
});
export type ItemKey = z.infer<typeof itemKeySchema>;

// Reads one of the product's stored files (a small JSON), or null.
export type ReadFile = (key: string) => Promise<string | null>;

type Problems = { problems?: { text?: string; severity?: string }[] | string[] };
const problemText = (p: Problems['problems']) =>
  (p ?? []).map((x) => (typeof x === 'string' ? x : (x.text ?? ''))).filter(Boolean);

// One product as a person deciding about it needs it: its numbers, the shop's photos, its drawings and try-on
// pictures, and what the checks found wrong with them.
export async function getItemUseCase(db: Db, key: ItemKey, urls: FileUrls, read: ReadFile) {
  const row = await workRepository.itemForReview(db, key.region, key.marketplace, key.itemId);
  if (!row) throw new AppError('NOT_FOUND', 'product');
  const files = row.files ?? {};
  const fileKey = (path: string) => itemFileKey(row.region, row.marketplace, row.itemId, path);
  const json = async <T>(name: string): Promise<T | null> => {
    const path = files[name];
    const text = path ? await read(fileKey(path)).catch(() => null) : null;
    try {
      return text ? (JSON.parse(text) as T) : null;
    } catch {
      return null;
    }
  };
  const [page, render, tryon] = await Promise.all([
    json<{ images?: string[] }>('page.json'),
    json<{ base?: Problems & { color?: string; ok?: boolean }; colours?: (Problems & { color?: string })[] }>(
      'render.json',
    ),
    json<{ assets?: (Problems & { file?: string; status?: string })[] }>('tryon.json'),
  ]);
  const pictures = async (folder: string) =>
    Promise.all(
      Object.entries(files)
        .filter(([n]) => n.startsWith(folder))
        .map(async ([name, path]) => ({ name, url: await urls.url('GET', fileKey(path)) })),
    );
  return {
    region: row.region,
    marketplace: row.marketplace,
    itemId: row.itemId,
    url: row.url,
    itemState: row.itemState,
    step: row.step,
    status: row.status,
    rejectReason: row.rejectReason,
    lastError: row.lastError,
    facts: row.facts,
    commissionRate: row.commissionRate,
    firstSeenAt: row.firstSeenAt,
    updatedAt: row.updatedAt,
    changedAt: row.changedAt,
    // The shop's own photos, on TikTok's servers.
    photos: (page?.images ?? []).slice(0, 6),
    drawings: await pictures('render/'),
    tryon: await pictures('tryon/'),
    drawingProblems: [render?.base, ...(render?.colours ?? [])]
      .filter((c) => c && problemText(c.problems).length)
      .map((c) => ({ color: c?.color ?? null, problems: problemText(c?.problems) })),
    tryonProblems: (tryon?.assets ?? [])
      .filter((a) => a.status !== 'ok')
      .map((a) => ({ file: a.file ?? null, problems: problemText(a.problems) })),
  };
}
