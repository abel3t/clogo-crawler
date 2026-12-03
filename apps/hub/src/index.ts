// The hub: hands out work to the agents and keeps the crawl's state (docs/design.md). Middleware and routes only; each
// route validates its input once and calls exactly one use-case (features/<feature>/usecases).
import {
  ConnectRequest,
  DoneRequest,
  ExportTakenRequest,
  ExportUrlsRequest,
  FailRequest,
  FilesRequest,
  HeartbeatRequest,
  LeaseRequest,
  PROTOCOL_VERSION,
} from '@clogo-crawler/protocol';
import { Hono } from 'hono';
import { createMiddleware } from 'hono/factory';
import type { ContentfulStatusCode } from 'hono/utils/http-status';
import { dbOf } from '#/db/client.ts';
import type { Agent } from '#/features/agents/schema.ts';
import { authenticateAgentUseCase } from '#/features/agents/usecases/authenticate-agent.ts';
import { connectAgentUseCase } from '#/features/agents/usecases/connect-agent.ts';
import { listAgentsUseCase } from '#/features/agents/usecases/list-agents.ts';
import { revokeAgentSchema, revokeAgentUseCase } from '#/features/agents/usecases/revoke-agent.ts';
import { exportQuerySchema } from '#/features/export/schema.ts';
import { getExportUrlsUseCase } from '#/features/export/usecases/get-export-urls.ts';
import { listExportUseCase } from '#/features/export/usecases/list-export.ts';
import { takeExportUseCase } from '#/features/export/usecases/take-export.ts';
import { readFileUseCase } from '#/features/files/usecases/read-file.ts';
import { writeFileUseCase } from '#/features/files/usecases/write-file.ts';
import { getLatestReleaseUseCase } from '#/features/releases/usecases/get-latest-release.ts';
import { readReleaseFileUseCase } from '#/features/releases/usecases/read-release-file.ts';
import type { WriteBudget } from '#/features/usage/schema.ts';
import { refreshUsageUseCase } from '#/features/usage/usecases/refresh-usage.ts';
import type { Drop } from '#/features/work/retention.ts';
import { addItemsSchema, addItemsUseCase } from '#/features/work/usecases/add-items.ts';
import { addKeywordsSchema, addKeywordsUseCase } from '#/features/work/usecases/add-keywords.ts';
import { completeWorkUseCase } from '#/features/work/usecases/complete-work.ts';
import { extendLeaseUseCase } from '#/features/work/usecases/extend-lease.ts';
import { failWorkUseCase } from '#/features/work/usecases/fail-work.ts';
import { getItemUseCase, itemKeySchema } from '#/features/work/usecases/get-item.ts';
import { getOverviewUseCase } from '#/features/work/usecases/get-overview.ts';
import { getUploadUrlsUseCase } from '#/features/work/usecases/get-upload-urls.ts';
import { getWorkStatsUseCase } from '#/features/work/usecases/get-work-stats.ts';
import { leaseWorkUseCase } from '#/features/work/usecases/lease-work.ts';
import { listItemsSchema, listItemsUseCase } from '#/features/work/usecases/list-items.ts';
import { reviewItemSchema, reviewItemUseCase } from '#/features/work/usecases/review-item.ts';
import { runGateUseCase } from '#/features/work/usecases/run-gate.ts';
import { syncKeywordsUseCase } from '#/features/work/usecases/sync-keywords.ts';
import { tidyReviewUseCase } from '#/features/work/usecases/tidy-review.ts';
import { wakeDueWorkUseCase } from '#/features/work/usecases/wake-due-work.ts';
import { watchFeedUseCase } from '#/features/work/usecases/watch-feed.ts';
import { accessTradeLookup } from '#/platform/accesstrade.ts';
import { AppError } from '#/platform/errors.ts';
import { fileUrlsFor } from '#/platform/files.ts';
import { sameSecret } from '#/platform/secrets.ts';
import { parseInput, validate } from '#/platform/validate.ts';

type AppEnv = { Bindings: Env; Variables: { agent: Agent } };
export const app = new Hono<AppEnv>();

const gated = (env: Env) => env.ACCESSTRADE_GATE === 'on';
// CRAWL_PHASE "build" (before the app has users): the free quota goes to crawling many products, and the AI draws
// only each product's main colour (its patterned colours wait for "serve"). "serve": the app's users come first.
const renderColours = (env: Env) => (env.CRAWL_PHASE === 'serve' ? 'all' : 'plain');
const keywordsFile = async () => (await import('#/platform/keywords-text.ts')).default;
const trendsFile = async () => (await import('#/platform/trends-text.ts')).default;

// Files no step or the app needs any more (features/work/retention.ts), deleted once the row no longer names them. One
// that fails to go only takes storage; it is never handed out again.
const dropFiles = (env: Env): Drop => {
  const keys = async (list: string[]) => {
    await env.FILES.delete(list).catch((err) => console.error('drop files', list.length, err));
  };
  return {
    keys,
    // A lease's folder holds a handful of files: one listing.
    async folder(prefix) {
      const listed = await env.FILES.list({ prefix }).catch((err) => console.error('list files', prefix, err));
      if (listed?.objects.length) await keys(listed.objects.map((o) => o.key));
    },
  };
};

const budgetOf = (env: Env): WriteBudget => ({
  soft: Number(env.WRITE_BUDGET_SOFT),
  hard: Number(env.WRITE_BUDGET_HARD),
});

// A person (or the admin page) with the hub's key: `Authorization: Bearer <HUB_KEY>`.
const requireAdmin = createMiddleware<AppEnv>(async (c, next) => {
  const key = c.req.header('Authorization')?.match(/^Bearer\s+(\S+)$/i)?.[1];
  if (!key || !c.env.HUB_KEY || !(await sameSecret(key, c.env.HUB_KEY))) throw new AppError('KEY_WRONG');
  await next();
});

// The app's backend, pulling what the app shows (docs/design.md §8): `Authorization: Bearer <EXPORT_KEY>`, a key of
// its own, so neither side holds the other's.
const requireBackend = createMiddleware<AppEnv>(async (c, next) => {
  const key = c.req.header('Authorization')?.match(/^Bearer\s+(\S+)$/i)?.[1];
  if (!key || !c.env.EXPORT_KEY || !(await sameSecret(key, c.env.EXPORT_KEY))) throw new AppError('KEY_WRONG');
  await next();
});

// What anyone may call (connecting an agent): limited per IP (wrangler.jsonc OPEN_LIMIT), so the key cannot be guessed
// at speed and a flood cannot spend the account's D1 writes, which the app needs too.
const openLimit = createMiddleware<AppEnv>(async (c, next) => {
  const ip = c.req.header('CF-Connecting-IP') ?? 'unknown';
  if (!(await c.env.OPEN_LIMIT.limit({ key: ip })).success) throw new AppError('RATE_LIMITED');
  await next();
});

// An agent, with the token it got when it connected.
const requireAgent = createMiddleware<AppEnv>(async (c, next) => {
  c.set('agent', await authenticateAgentUseCase(dbOf(c.env), c.req.header('Authorization')));
  await next();
});

app.get('/health', (c) => c.json({ ok: true, protocol: PROTOCOL_VERSION }));

// --- people (with the hub's key) ----------------------------------------------------------------------------------

// The page is open (it holds nothing); what it shows needs the key.
app.get('/admin', async (c) => c.html((await import('#/platform/admin-page.ts')).default));

app.get('/admin/overview', requireAdmin, async (c) => c.json(await getOverviewUseCase(dbOf(c.env), budgetOf(c.env))));

// The products tab: a list by state, one product in full, and a person's decision on one.
app.get('/admin/items', requireAdmin, validate('query', listItemsSchema), async (c) =>
  c.json(await listItemsUseCase(dbOf(c.env), c.get('query'), fileUrlsFor(c.env, new URL(c.req.url).origin))),
);

app.get('/admin/items/:itemId', requireAdmin, async (c) => {
  const key = parseInput(itemKeySchema, { ...c.req.query(), itemId: c.req.param('itemId') }, 'product');
  const read = async (k: string) => (await c.env.FILES.get(k))?.text() ?? null;
  return c.json(await getItemUseCase(dbOf(c.env), key, fileUrlsFor(c.env, new URL(c.req.url).origin), read));
});

app.post('/admin/items/:itemId/review', requireAdmin, validate('json', reviewItemSchema), async (c) => {
  const key = parseInput(itemKeySchema, { ...c.req.query(), itemId: c.req.param('itemId') }, 'product');
  return c.json(await reviewItemUseCase(dbOf(c.env), key, c.get('json'), dropFiles(c.env)));
});

app.get('/admin/agents', requireAdmin, async (c) => c.json(await listAgentsUseCase(dbOf(c.env))));

app.post('/admin/agents/:agentId/revoke', requireAdmin, validate('param', revokeAgentSchema), async (c) =>
  c.json(await revokeAgentUseCase(dbOf(c.env), c.get('param'))),
);

app.get('/admin/work/stats', requireAdmin, async (c) =>
  c.json(await getWorkStatsUseCase(dbOf(c.env), budgetOf(c.env))),
);

app.post('/admin/keywords/sync', requireAdmin, async (c) =>
  c.json(await syncKeywordsUseCase(dbOf(c.env), await keywordsFile())),
);

app.post('/admin/keywords', requireAdmin, validate('json', addKeywordsSchema), async (c) =>
  c.json(await addKeywordsUseCase(dbOf(c.env), c.get('json'))),
);

app.post('/admin/items', requireAdmin, validate('json', addItemsSchema), async (c) =>
  c.json(await addItemsUseCase(dbOf(c.env), c.get('json'))),
);

// --- the app's backend (export, item.v1) ---------------------------------------------------------------------------

app.get('/export/items', requireBackend, validate('query', exportQuerySchema), async (c) =>
  c.json(await listExportUseCase(dbOf(c.env), c.get('query'))),
);

app.post('/export/urls', requireBackend, validate('json', ExportUrlsRequest), async (c) =>
  c.json(await getExportUrlsUseCase(dbOf(c.env), c.get('json'), fileUrlsFor(c.env, new URL(c.req.url).origin))),
);

app.post('/export/taken', requireBackend, validate('json', ExportTakenRequest), async (c) =>
  c.json(await takeExportUseCase(dbOf(c.env), c.get('json'), dropFiles(c.env))),
);

// --- agents -------------------------------------------------------------------------------------------------------

app.post('/agent/connect', openLimit, validate('json', ConnectRequest), async (c) =>
  c.json(await connectAgentUseCase(dbOf(c.env), c.get('json'), c.env.HUB_KEY)),
);

// The desktop app updating itself (Tauri updater): the newest release, and its files. Connected agents only.
app.get('/agent/app/latest', requireAgent, async (c) => {
  const latest = await getLatestReleaseUseCase(c.env.FILES, new URL(c.req.url).origin);
  return latest ? c.json(latest) : c.body(null, 204);
});

app.get('/agent/app/files/:name', requireAgent, async (c) => {
  const file = await readReleaseFileUseCase(c.env.FILES, c.req.param('name'));
  const headers: Record<string, string> = { 'content-type': file.contentType };
  if (file.size !== null) headers['content-length'] = String(file.size);
  return new Response(file.body, { headers });
});

app.post('/pool/lease', requireAgent, validate('json', LeaseRequest), async (c) =>
  c.json(
    await leaseWorkUseCase(
      dbOf(c.env),
      c.get('agent'),
      c.get('json'),
      budgetOf(c.env),
      fileUrlsFor(c.env, new URL(c.req.url).origin),
      renderColours(c.env),
      await trendsFile(),
    ),
  ),
);

app.post('/pool/files', requireAgent, validate('json', FilesRequest), async (c) =>
  c.json(
    await getUploadUrlsUseCase(
      dbOf(c.env),
      c.get('agent'),
      c.get('json'),
      fileUrlsFor(c.env, new URL(c.req.url).origin),
    ),
  ),
);

// FILES_MODE "hub": the signed URLs above point here (platform/files.ts).
app.get('/files/*', async (c) => {
  const key = c.req.path.slice('/files/'.length);
  const file = await readFileUseCase(c.env.FILES, c.env.HUB_KEY, key, c.req.query());
  return new Response(file.body, { headers: { 'content-type': file.contentType } });
});

app.put('/files/*', async (c) =>
  c.json(
    await writeFileUseCase(c.env.FILES, c.env.HUB_KEY, c.req.path.slice('/files/'.length), c.req.query(), {
      stream: c.req.raw.body,
      length: Number(c.req.header('content-length')),
      contentType: c.req.header('content-type') ?? 'application/octet-stream',
    }),
  ),
);

app.post('/pool/heartbeat', requireAgent, validate('json', HeartbeatRequest), async (c) =>
  c.json(await extendLeaseUseCase(dbOf(c.env), c.get('agent'), c.get('json'))),
);

app.post('/pool/done', requireAgent, validate('json', DoneRequest), async (c) =>
  c.json(
    await completeWorkUseCase(dbOf(c.env), c.get('agent'), c.get('json'), {
      gated: gated(c.env),
      drop: dropFiles(c.env),
    }),
  ),
);

app.post('/pool/fail', requireAgent, validate('json', FailRequest), async (c) =>
  c.json(await failWorkUseCase(dbOf(c.env), c.get('agent'), c.get('json'), { drop: dropFiles(c.env) })),
);

app.notFound((c) => c.json({ error: { code: 'NOT_FOUND', message: 'not found' } }, 404));

app.onError((err, c) => {
  if (err instanceof AppError) {
    return c.json({ error: { code: err.code, message: err.message } }, err.status as ContentfulStatusCode);
  }
  console.error(err);
  return c.json({ error: { code: 'INTERNAL', message: 'internal error' } }, 500);
});

export default {
  fetch: app.fetch,
  // Every 5 minutes: wake what is due, run the AccessTrade gate, check a slice of the shown products against the feed
  // (watch-feed.ts), sync reference/keywords.txt when this deploy's copy or
  // the Vietnamese month changed (the season's groups go first), read today's D1 usage (budget guard). Hourly: give up
  // leases that ran out on their last attempt, and tidy the products long waiting for a person (tidy-review.ts). One part failing does not stop the others.
  async scheduled(controller, env) {
    const db = dbOf(env);
    const at = new Date(controller.scheduledTime);
    const hourly = at.getUTCMinutes() < 5;
    const run = (name: string, job: () => Promise<unknown>) => job().catch((err) => console.error(name, err));
    await run('wake', () => wakeDueWorkUseCase(db, Date.now(), hourly));
    const { ACCESSTRADE_KEY, CF_ANALYTICS_TOKEN } = env;
    if (gated(env) && ACCESSTRADE_KEY) await run('gate', () => runGateUseCase(db, accessTradeLookup(ACCESSTRADE_KEY)));
    if (ACCESSTRADE_KEY) await run('feed', () => watchFeedUseCase(db, accessTradeLookup(ACCESSTRADE_KEY)));
    if (hourly) await run('review', () => tidyReviewUseCase(db, dropFiles(env)));
    await run('keywords', async () =>
      syncKeywordsUseCase(db, await keywordsFile(), Date.now(), { onlyIfChanged: true }),
    );
    await run('usage', () =>
      refreshUsageUseCase(db, { id: env.CF_ACCOUNT_ID, ...(CF_ANALYTICS_TOKEN ? { token: CF_ANALYTICS_TOKEN } : {}) }),
    );
  },
} satisfies ExportedHandler<Env>;
