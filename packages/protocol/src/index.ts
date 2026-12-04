// What the hub and the agents say to each other (docs/design.md, "Giao thức"). Both sides parse with these schemas,
// so a change here is made on both sides in the same commit.
import { z } from 'zod';

// Raised on a change an older agent cannot follow; the hub then answers PROTOCOL_OLD ("update the agent").
export const PROTOCOL_VERSION = 2;

// The work agents do: what needs a browser on a Vietnamese IP, the local models, or a person's ChatGPT/Claude login
// (render, and the size chart read in tryon). `rules`, `gate`, `dedupe` and `publish` run on the hub itself.
// Version 2 dropped `appeal`: the AI's eye-catching score only ordered the drawing, at a Claude call per product.
export const AGENT_KINDS = ['search', 'pdp', 'refresh', 'images', 'render', 'tryon'] as const;
export const AgentKind = z.enum(AGENT_KINDS);
export type AgentKind = z.infer<typeof AgentKind>;

// The network an agent crawls through. An agent on a proxy or WARP stops when it fails, never falls back to `direct`.
// `none`: no network chosen yet, so it opens no page (it may still do the other kinds).
export const NETWORKS = ['none', 'direct', 'warp', 'proxy'] as const;
export const Network = z.enum(NETWORKS);
export type Network = z.infer<typeof Network>;

export const AgentInfo = z.object({
  version: z.string().min(1).max(40),
  protocol: z.number().int(),
  kinds: z.array(AgentKind).min(1),
  network: Network,
});
export type AgentInfo = z.infer<typeof AgentInfo>;

// --- connecting an agent ------------------------------------------------------------------------------------------
// The agent sends the hub's key (HUB_KEY, given to it by a person) once and gets a token of its own: from then on it
// calls with that token and keeps no key, so one machine can be revoked without changing the key for the others.

export const ConnectRequest = z.object({ name: z.string().trim().min(1).max(60), key: z.string().min(1).max(200) });
export type ConnectRequest = z.infer<typeof ConnectRequest>;

export const ConnectResponse = z.object({ agentId: z.string(), token: z.string() });
export type ConnectResponse = z.infer<typeof ConnectResponse>;

// --- work ---------------------------------------------------------------------------------------------------------

export const LeaseRequest = z.object({
  agent: AgentInfo,
  // Free slots per kind; the hub leases at most this many of each.
  free: z.partialRecord(AgentKind, z.number().int().min(1).max(20)),
});
export type LeaseRequest = z.infer<typeof LeaseRequest>;

export const LeasedTask = z.object({
  taskId: z.string(),
  kind: AgentKind,
  key: z.string(),
  input: z.unknown(),
  // Single use: a second `done` with the same token is ignored, so a retried upload is harmless.
  leaseToken: z.string(),
  leaseUntil: z.iso.datetime(),
  // The product's files from earlier steps that this step reads (STEP_INPUTS), name → a download URL valid
  // FILE_URL_TTL_MS.
  files: z.record(z.string(), z.string()).default({}),
});
export type LeasedTask = z.infer<typeof LeasedTask>;

// `idleMs`: with no task, how long to wait before asking again (the hub's queue is empty or its daily budget is spent);
// an agent waits at least this, longer if it keeps getting nothing.
export const LeaseResponse = z.object({ tasks: z.array(LeasedTask), idleMs: z.number().int().min(0) });
export type LeaseResponse = z.infer<typeof LeaseResponse>;

// --- files ----------------------------------------------------------------------------------------------------------
// What one step hands the next (the page, the cutout, the drawings) goes through the hub's storage: the agent asks for
// upload URLs while it holds the lease, uploads, and names the files in `done`. A name is a path under the product
// ("page.json", "render/default.webp"); the next steps get download URLs for every name in their lease.

export const FILE_URL_TTL_MS = 60 * 60_000;

// The files each step reads, of those the earlier steps stored: a lease brings download URLs for these only, so a daily
// refresh downloads nothing and no step fetches pictures it does not use. An executor reading another file must be
// added here (apps/agent/test/step-inputs.test.ts checks).
export const STEP_INPUTS: Record<AgentKind, readonly string[]> = {
  search: [],
  pdp: [],
  refresh: [],
  images: ['page.json'],
  render: ['page.json', 'images.tgz', 'images.json'],
  tryon: ['page.json', 'drawings.tgz', 'render.json'],
};

// The steps that make the product's pictures, in order: a file one of them reads is kept until it has run.
export const PICTURE_STEPS = ['images', 'render', 'tryon'] as const satisfies readonly AgentKind[];

// What stays in storage once the picture steps are done, for the app's backend to take (export): the page, the vector
// (finding duplicates), the size chart, and the pictures: render.json and render/<colour>.webp (the finished
// drawings), tryon.json and tryon/<colour>-<part>-<gender>.png. Everything else a step stored is deleted as soon as no
// later step reads it (the cutouts once drawn, the raw drawings once cut for try-on); a product turned down keeps only
// these, and one turned down for good or gone, nothing. A product waiting for a person keeps all. Once the backend has
// copied a product's pictures (POST /export/taken), the picture files go too; render.json and tryon.json stay.
export const KEPT_FILES: readonly string[] = ['page.json', 'vector.f32', 'sizes.json', 'render.json', 'tryon.json'];
export const PICTURE_FOLDERS = ['render/', 'tryon/'] as const;
export const isKeptFile = (name: string) =>
  KEPT_FILES.includes(name) || PICTURE_FOLDERS.some((f) => name.startsWith(f));

// A colour (a variant key; '' for the product's own drawing) as it appears in picture file names: render/<slug>.webp.
export const pictureSlug = (colour: string) =>
  colour
    .normalize('NFD')
    .replace(/[\u0300-\u036f]/g, '')
    .replace(/đ/gi, 'd')
    .toLowerCase()
    .replace(/[^a-z0-9_-]+/g, '-')
    .replace(/^[-_]+|[-_]+$/g, '') || 'default';
export const FileName = z
  .string()
  .max(120)
  .regex(/^[a-z0-9][a-z0-9_-]*(\/[a-z0-9][a-z0-9_.-]*)*\.[a-z0-9]{1,8}$/);

export const FilesRequest = z.object({ leaseToken: z.string().min(1), put: z.array(FileName).min(1).max(30) });
export type FilesRequest = z.infer<typeof FilesRequest>;

// PUT each file's bytes to its URL (with its Content-Type) before it expires.
export const FilesResponse = z.object({ put: z.record(z.string(), z.string()), expiresAt: z.iso.datetime() });
export type FilesResponse = z.infer<typeof FilesResponse>;

export const HeartbeatRequest = z.object({ leaseToken: z.string().min(1) });
export type HeartbeatRequest = z.infer<typeof HeartbeatRequest>;

export const HeartbeatResponse = z.object({ leaseUntil: z.iso.datetime() });
export type HeartbeatResponse = z.infer<typeof HeartbeatResponse>;

export const DoneRequest = z.object({
  leaseToken: z.string().min(1),
  // Small results inline; large ones (page JSON, pictures) uploaded first (FilesRequest) and named here.
  result: z.unknown(),
  files: z.array(FileName).max(50).default([]),
});
export type DoneRequest = z.infer<typeof DoneRequest>;

// `accepted: false`: the lease was no longer this agent's (it ran out and another agent took the task, or this result
// was already sent). Nothing to retry.
export const DoneResponse = z.object({ accepted: z.boolean() });
export type DoneResponse = z.infer<typeof DoneResponse>;

// --- what each kind of task hands back (DoneRequest.result) ----------------------------------------------------------

// Descriptive text is cut to size rather than refused: a crawled page is too dear to lose over a long string (a
// breadcrumb ending with the product's name). Numbers and structure stay strict.
const text = (max: number) => z.string().transform((s) => s.trim().slice(0, max));
const texts = (max: number, count: number) => z.array(text(max)).transform((a) => a.filter(Boolean).slice(0, count));

// What a product page (or a search result card, partly) shows. The hub judges it with Phú's hard filters.
export const ProductFacts = z.object({
  title: text(500).optional(),
  price: z.number().nonnegative().optional(),
  rating: z.number().min(0).max(5).optional(),
  reviewCount: z.number().int().nonnegative().optional(),
  sold: z.number().int().nonnegative().optional(),
  // Sizes with stock; 0 = sold out. Unknown on a search card.
  sizesInStock: z.number().int().nonnegative().optional(),
  categoryPath: texts(100, 10).optional(),
  // Campaign badges read off the page ("Tết", "Xu hướng").
  badges: texts(40, 10).optional(),
});
export type ProductFacts = z.infer<typeof ProductFacts>;

export const SearchResult = z.object({
  items: z.array(ProductFacts.extend({ itemId: z.string().regex(/^\d{5,25}$/), url: z.url() })).max(500),
});
export type SearchResult = z.infer<typeof SearchResult>;

// What the agent reads of the product itself: its slot and who it is for, and why it is outside the catalog (kids,
// shoes, a pack of several, a forbidden word…). The hub turns down a product with any `outOfScope` reason for good.
export const ProductProfile = z.object({
  category: text(20).optional(),
  gender: text(10).optional(),
  outOfScope: texts(200, 10).default([]),
});
export type ProductProfile = z.infer<typeof ProductProfile>;

// pdp and refresh. The page itself goes to R2 (DoneRequest.files); the hashes tell the hub what changed.
export const PageResult = z.object({
  facts: ProductFacts,
  profile: ProductProfile.default({ outOfScope: [] }),
  dataHash: z.string().min(1).max(100),
  imageHash: z.string().min(1).max(100),
});
export type PageResult = z.infer<typeof PageResult>;

// Every agent must embed with the same model, or the vectors (duplicates, "similar") cannot be compared; changing it
// means embedding the whole catalog again.
export const EMBED_MODEL = 'Marqo/marqo-fashionSigLIP';

// images: the photos judged and cut out (files images.tgz, images.json) and the best one's vector (vector.f32). Not
// usable (`reason`) when no photo can be drawn from: none clean, or none showing one garment whole, facing the camera
// and large enough (`no_source`), found here before any drawing is paid for.
// The style check, at the end of images for a product with photos to draw from, when the hub sends `style: { trends }`
// in the input (reference/trends.txt, the app's taste and the season's trends): Claude's scores of the garment from
// the shop's photos, 1-5 each (looks, fit for an outfit app, trend), and whether it is functional wear. The hub
// decides what passes (work/rules.ts), before any drawing is paid for.
export const StyleScore = z.object({
  looks: z.number().int().min(1).max(5),
  fit: z.number().int().min(1).max(5),
  trend: z.number().int().min(1).max(5),
  functional: z.boolean(),
  why: text(600),
  // The short name the app shows instead of the shop's title, and the garment's looks (style keys of the app's list,
  // with how sure, strongest first). Absent from agents before 0.3.6.
  name: text(80).optional(),
  styles: z
    .array(z.object({ key: text(30), score: z.number().min(0).max(1) }))
    .max(3)
    .optional(),
  // Where people would wear it (occasion keys of the app's list), strongest first. Absent from agents before 0.3.7.
  occasions: z
    .array(z.object({ key: text(30), score: z.number().min(0).max(1) }))
    .max(4)
    .optional(),
});
export type StyleScore = z.infer<typeof StyleScore>;

export const ImagesResult = z.object({
  usable: z.boolean(),
  reason: text(200).optional(),
  model: z.literal(EMBED_MODEL),
  style: StyleScore.optional(),
});
export type ImagesResult = z.infer<typeof ImagesResult>;

// `left`: the colours not drawn yet (the hub asked for no AI colour drawing: input `colours: 'plain'`), to draw later.
export const RenderResult = z.object({
  ok: z.boolean(),
  reason: text(200).optional(),
  left: texts(60, 50).default([]),
});

// How much of a product's colours a render task draws: 'plain' only what costs no AI drawing (its own colour, plain
// colours recoloured on the machine), 'all' every colour. In its input as `colours`.
export const RENDER_COLOURS = ['plain', 'all'] as const;
export type RenderColours = (typeof RENDER_COLOURS)[number];
export type RenderResult = z.infer<typeof RenderResult>;

export const TryonResult = z.object({ ok: z.boolean(), needsReview: z.boolean().default(false) });
export type TryonResult = z.infer<typeof TryonResult>;

// Why a task failed. `captcha` and `region_blocked` are the site refusing this agent, `quota` its person's ChatGPT or
// Claude plan out of uses, `network` the network it was told to crawl through not working (it never falls back to the
// machine's own): none is the task failing, so it goes straight back to the queue for another agent, and this agent
// stops asking for that kind until it can again. `stopped`: the agent was closed (or found, on its next start, a task
// it held when the machine went off) and hands the task back unfinished, so it need not wait for the lease to run out.
export const FailReason = z.enum([
  'captcha',
  'region_blocked',
  'quota',
  'network',
  'stopped',
  'not_found',
  'timeout',
  'error',
]);
export type FailReason = z.infer<typeof FailReason>;

export const FailRequest = z.object({
  leaseToken: z.string().min(1),
  reason: FailReason,
  detail: z.string().max(500).optional(),
});
export type FailRequest = z.infer<typeof FailRequest>;

// --- export: what the app's backend takes (item.v1) ---------------------------------------------------------------
// The backend pulls, never the hub pushing: GET /export/items?after=<next>&limit=<n> with `Authorization: Bearer
// <EXPORT_KEY>` gives the products whose app-facing state changed, oldest change first; it checks them and writes its
// own database. It asks for download URLs only of what it needs (POST /export/urls: a page whose hash changed, new
// pictures), and says when it has copied a product's pictures (POST /export/taken), so the hub can delete them.

export const EXPORT_FORMAT = 'item.v1';

// active: show it. hidden: do not show it now (sold out, turned down, waiting for a person); it may come back.
// removed: gone from the marketplace for good.
export const ExportState = z.enum(['active', 'hidden', 'removed']);
export type ExportState = z.infer<typeof ExportState>;

export const ExportItem = z.object({
  format: z.literal(EXPORT_FORMAT),
  region: z.string(),
  marketplace: z.string(),
  itemId: z.string(),
  url: z.string(),
  state: ExportState,
  // Why hidden: out_of_stock, rejected:<filter>, needs_review.
  reason: z.string().nullable(),
  // The page's numbers as last crawled (ProductFacts, with category and gender).
  facts: z.record(z.string(), z.unknown()).nullable(),
  commissionRate: z.number().nullable(),
  // Changes when the page itself changes (not its daily numbers): ask for page.json again then.
  dataHash: z.string().nullable(),
  // The finished pictures, once made: `version` changes with each new set (copy them again), `files` names them
  // (render.json, render/…, tryon.json, tryon/…); the picture files are gone once taken, the names of the set remain.
  pictures: z.object({ version: z.string(), files: z.array(z.string()) }).nullable(),
  // Colours (variant keys) with no drawing yet: show them from the shop's photo, or not at all, until they come.
  coloursLeft: z.array(z.string()),
  // The style check's scores (StyleScore), for ordering what the app suggests; null when it was never scored.
  style: StyleScore.nullable(),
  changedAt: z.iso.datetime(),
});
export type ExportItem = z.infer<typeof ExportItem>;

// `next`: pass it as `after` for the following page; null when there is nothing more for now.
export const ExportResponse = z.object({ items: z.array(ExportItem), next: z.string().nullable() });
export type ExportResponse = z.infer<typeof ExportResponse>;

const ExportKey = z.object({ region: z.string().min(1), marketplace: z.string().min(1), itemId: z.string().min(1) });

export const ExportUrlsRequest = z.object({
  items: z
    .array(ExportKey.extend({ files: z.array(FileName).min(1).max(40) }))
    .min(1)
    .max(20),
});
export type ExportUrlsRequest = z.infer<typeof ExportUrlsRequest>;

// Per product, name → a download URL valid FILE_URL_TTL_MS; a name the product no longer has is left out.
export const ExportUrlsResponse = z.object({
  items: z.array(ExportKey.extend({ urls: z.record(z.string(), z.string()) })),
});
export type ExportUrlsResponse = z.infer<typeof ExportUrlsResponse>;

// The backend copied these pictures (`version` as exported): the hub deletes the picture files. A version that is no
// longer the product's (newer pictures came meanwhile) is ignored.
export const ExportTakenRequest = z.object({
  items: z
    .array(ExportKey.extend({ version: z.string().min(1) }))
    .min(1)
    .max(100),
});
export type ExportTakenRequest = z.infer<typeof ExportTakenRequest>;

export const ExportTakenResponse = z.object({ taken: z.number().int() });
export type ExportTakenResponse = z.infer<typeof ExportTakenResponse>;
