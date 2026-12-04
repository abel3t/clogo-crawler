import type { Db } from '#/db/client.ts';
import { sha256 } from '#/platform/secrets.ts';
import { groupPriority, parseKeywordsFile, RETIRED, vnMonth } from '../keywords-file.ts';
import { workRepository } from '../repository.ts';

// reference/keywords.txt (as bundled with this deploy) into Keywords: new keywords are added, ready at once; known
// ones get their group and this month's priority (a group comes into season, another goes out). One moved to [bỏ]
// rests for good (idle, never due), and the products it found that wait for their first page are turned down
// with it, so the crawl's daily pages go to the keywords kept; one moved back out of [bỏ] is searched again. A
// keyword whose priority changes takes the products it found that wait for their first page along. A keyword taken
// out of the file is left as it is.
// The cron asks every 5 minutes with `onlyIfChanged`: the file and the Vietnamese month it last synced are kept as a
// checkpoint, so a deploy with a changed file (or the first deploy) syncs within minutes and a new month reorders the
// seasons, while a run with nothing new costs one row read. POST /admin/keywords/sync syncs whatever the checkpoint.
export async function syncKeywordsUseCase(
  db: Db,
  fileText: string,
  now = Date.now(),
  opts: { onlyIfChanged?: boolean } = {},
) {
  const at = new Date(now).toISOString();
  const month = vnMonth(now);
  const mark = `${await sha256(fileText)}:${month}`;
  if (opts.onlyIfChanged && (await workRepository.checkpoint(db, 'keywords')) === mark) return null;
  const groups = parseKeywordsFile(fileText);
  const rows = groups.flatMap((group, index) =>
    group.keywords.map((keyword) => ({
      region: 'vn',
      marketplace: 'tiktok',
      keyword,
      keywordGroup: group.name,
      priority: groupPriority(group, index, month),
      step: 'search' as const,
      status: group.name === RETIRED ? ('idle' as const) : ('ready' as const),
      notBefore: at,
      createdAt: at,
      updatedAt: at,
    })),
  );
  const retired = groups.find((g) => g.name === RETIRED)?.keywords ?? [];
  // The products a keyword found carry its priority until their first page: when the keyword's changes, they move by
  // as much (keeping a Tết badge's bonus), so beach keywords made all-year bring up what they found out of season.
  const before = new Map(
    (await workRepository.keywordPriorities(db, 'vn', 'tiktok')).map((r) => [r.keyword, r.priority]),
  );
  const byDelta = new Map<number, string[]>();
  for (const r of rows) {
    const old = before.get(r.keyword);
    if (old === undefined || old === r.priority || r.keywordGroup === RETIRED) continue;
    byDelta.set(r.priority - old, [...(byDelta.get(r.priority - old) ?? []), r.keyword]);
  }
  let moved = 0;
  for (const [delta, keywords] of byDelta)
    moved += await workRepository.shiftFoundBy(db, 'vn', 'tiktok', keywords, delta, at);
  const result = {
    keywords: rows.length,
    ...(await workRepository.upsertKeywords(db, rows)),
    dropped: await workRepository.dropFoundBy(db, 'vn', 'tiktok', retired, at),
    moved,
  };
  await workRepository.saveCheckpoint(db, 'keywords', mark, at);
  return result;
}
