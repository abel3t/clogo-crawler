// Local development only (the local D1 of `pnpm dev`): queue work by hand, straight into the database. Never touches
// a remote database. (Agents connect with HUB_KEY from .dev.vars.)
//   pnpm dev:local add-items <itemId>...      queue products (pdp, ready) by their TikTok id
//   pnpm dev:local add-keywords "<keyword>"... queue keyword searches (ready now, high priority)
import { spawnSync } from 'node:child_process';

const [command, ...args] = process.argv.slice(2);

function d1(sql: string) {
  const r = spawnSync(
    'pnpm',
    ['exec', 'wrangler', 'd1', 'execute', 'DB', '--local', '--persist-to', '../../.wrangler/state', '--command', sql],
    { encoding: 'utf8' },
  );
  if (r.status !== 0) throw new Error(r.stderr || r.stdout);
}

const now = new Date().toISOString();
if (command === 'add-items') {
  if (!args.length || args.some((id) => !/^\d{5,25}$/.test(id))) throw new Error('add-items <itemId>...');
  const rows = args.map(
    (id) =>
      `('vn', 'tiktok', '${id}', 'https://shop.tiktok.com/vn/pdp/x/${id}', 'candidate', 'pdp', 'ready', '${now}', '${now}', '${now}')`,
  );
  d1(`INSERT OR IGNORE INTO CrawlItems (region, marketplace, itemId, url, itemState, step, status, notBefore, firstSeenAt, updatedAt)
      VALUES ${rows.join(', ')}`);
  console.log(`queued ${args.length}`);
} else if (command === 'add-keywords') {
  const words = args.map((k) => k.trim().toLowerCase()).filter(Boolean);
  if (!words.length || words.some((k) => /['\\]/.test(k) || k.length > 100))
    throw new Error('add-keywords "<keyword>"...');
  const rows = words.map(
    (k) => `('vn', 'tiktok', '${k}', 'thử', 'search', 'ready', 300, '${now}', '${now}', '${now}')`,
  );
  d1(`INSERT OR IGNORE INTO Keywords (region, marketplace, keyword, keywordGroup, step, status, priority, notBefore, createdAt, updatedAt)
      VALUES ${rows.join(', ')}`);
  console.log(`queued ${words.length} keywords`);
} else {
  console.log('dev:local add-items <itemId>... | add-keywords "<keyword>"...');
  process.exit(1);
}
