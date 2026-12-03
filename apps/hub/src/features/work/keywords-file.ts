// reference/keywords.txt: the keywords the hub searches by itself, in season groups. "[name: from-to]" starts a group
// searched in those months (wrapping the year: "11-2" is November to February), "[quanh năm]" one searched all year,
// "[bỏ]" the ones never searched again (RETIRED: taking a line out of the file would leave its row searching);
// "#" lines are notes. Pure: the file's text in, rows out.

export const RETIRED = 'bỏ';

export type KeywordGroup = { name: string; months: [number, number] | null; keywords: string[] };

export function parseKeywordsFile(text: string): KeywordGroup[] {
  const groups: KeywordGroup[] = [];
  const seen = new Set<string>();
  for (const raw of text.split('\n')) {
    const line = raw.trim();
    if (!line || line.startsWith('#')) continue;
    const head = line.match(/^\[([^:\]]+)(?::\s*(\d{1,2})\s*-\s*(\d{1,2}))?\]$/);
    if (head) {
      const [, name = '', from, to] = head;
      groups.push({ name: name.trim(), months: from && to ? [Number(from), Number(to)] : null, keywords: [] });
      continue;
    }
    const keyword = line.replace(/\s+/g, ' ').toLowerCase();
    // A keyword listed twice belongs to its first group.
    if (seen.has(keyword)) continue;
    seen.add(keyword);
    if (!groups.length) groups.push({ name: 'khác', months: null, keywords: [] });
    groups.at(-1)?.keywords.push(keyword);
  }
  return groups;
}

export const inSeason = (months: [number, number], month: number) =>
  months[0] <= months[1] ? month >= months[0] && month <= months[1] : month >= months[0] || month <= months[1];

// In season first, in the file's order; then the all-year groups; out of season last. Below REFRESH_PRIORITY.
export function groupPriority(group: KeywordGroup, index: number, month: number): number {
  if (group.name === RETIRED) return 0;
  if (!group.months) return 100;
  return inSeason(group.months, month) ? 300 - 10 * index : 0;
}

// The month in Vietnam, which the seasons follow.
export const vnMonth = (now: number) => new Date(now + 7 * 3_600_000).getUTCMonth() + 1;
