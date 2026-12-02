// URLs for the files one step hands the next. Two ways, by FILES_MODE:
// - "hub": the URL points at the hub itself (/files/<key>), signed with an HMAC the hub checks; the bytes go through
//   the Worker to the FILES binding. Works with local R2 (wrangler dev, tests). Each file costs a Worker request.
// - "r2": a presigned R2 (S3 API) URL: the agent talks to R2 directly, no Worker request. Needs an R2 API token for
//   the bucket (R2_ACCESS_KEY_ID, R2_SECRET_ACCESS_KEY).
import { FILE_URL_TTL_MS } from '@clogo-crawler/protocol';
import { AwsClient } from 'aws4fetch';

export type FileMethod = 'GET' | 'PUT';
// `until`: when the URL stops working (default FILE_URL_TTL_MS from now); an upload URL ends with the lease.
export type FileUrls = { url(method: FileMethod, key: string, until?: number): Promise<string> };

export type FilesEnv = {
  FILES_MODE: string;
  HUB_KEY: string;
  CF_ACCOUNT_ID: string;
  R2_BUCKET: string;
};
type R2Keys = { R2_ACCESS_KEY_ID?: string; R2_SECRET_ACCESS_KEY?: string };

// Where a product's file lives in the bucket.
export const itemFileKey = (region: string, marketplace: string, itemId: string, name: string) =>
  `items/${region}/${marketplace}/${itemId}/${name}`;

async function hmac(secret: string, text: string): Promise<string> {
  const key = await crypto.subtle.importKey(
    'raw',
    // Its own key, derived from the hub's key, so a file signature can never stand for anything else. A new HUB_KEY
    // ends the file URLs handed out (they live an hour anyway).
    new TextEncoder().encode(`${secret}:files`),
    { name: 'HMAC', hash: 'SHA-256' },
    false,
    ['sign'],
  );
  const sig = await crypto.subtle.sign('HMAC', key, new TextEncoder().encode(text));
  return [...new Uint8Array(sig)].map((b) => b.toString(16).padStart(2, '0')).join('');
}

const signed = (method: FileMethod, key: string, exp: number) => `${method}\n${key}\n${exp}`;

export function hubFileUrls(secret: string, origin: string, now = Date.now()): FileUrls {
  return {
    async url(method, key, until) {
      const exp = Math.min(until ?? Number.POSITIVE_INFINITY, now + FILE_URL_TTL_MS);
      const sig = await hmac(secret, signed(method, key, exp));
      return `${origin}/files/${key}?m=${method}&exp=${exp}&sig=${sig}`;
    },
  };
}

// True when the URL's signature is the hub's, for this method and key, and it has not expired.
export async function verifyHubFileUrl(
  secret: string,
  method: FileMethod,
  key: string,
  q: { m?: string; exp?: string; sig?: string },
  now = Date.now(),
): Promise<boolean> {
  const exp = Number(q.exp);
  if (q.m !== method || !Number.isFinite(exp) || exp < now || !q.sig) return false;
  return (await hmac(secret, signed(method, key, exp))) === q.sig;
}

export function r2FileUrls(env: FilesEnv & R2Keys, now = Date.now()): FileUrls {
  if (!env.R2_ACCESS_KEY_ID || !env.R2_SECRET_ACCESS_KEY)
    throw new Error('FILES_MODE r2 needs R2_ACCESS_KEY_ID and R2_SECRET_ACCESS_KEY');
  const aws = new AwsClient({
    accessKeyId: env.R2_ACCESS_KEY_ID,
    secretAccessKey: env.R2_SECRET_ACCESS_KEY,
    service: 's3',
    region: 'auto',
  });
  const base = `https://${env.CF_ACCOUNT_ID}.r2.cloudflarestorage.com/${env.R2_BUCKET}`;
  return {
    async url(method, key, until) {
      const ms = Math.min(until ?? Number.POSITIVE_INFINITY, now + FILE_URL_TTL_MS) - now;
      const url = `${base}/${key}?X-Amz-Expires=${Math.max(60, Math.ceil(ms / 1000))}`;
      const req = await aws.sign(new Request(url, { method }), { aws: { signQuery: true } });
      return req.url;
    },
  };
}

export function fileUrlsFor(env: FilesEnv, origin: string): FileUrls {
  return env.FILES_MODE === 'r2' ? r2FileUrls(env as FilesEnv & R2Keys) : hubFileUrls(env.HUB_KEY, origin);
}
