import { AppError } from '#/platform/errors.ts';
import { verifyHubFileUrl } from '#/platform/files.ts';
import type { FileBucket } from '../schema.ts';

// GET /files/<key> with the hub's signature (FILES_MODE "hub"): the file's bytes. A bad or old signature is NOT_FOUND,
// like a missing file.
export async function readFileUseCase(
  bucket: FileBucket,
  secret: string,
  key: string,
  query: Record<string, string>,
  now = Date.now(),
) {
  if (!(await verifyHubFileUrl(secret, 'GET', key, query, now))) throw new AppError('NOT_FOUND', 'file');
  const file = await bucket.get(key);
  if (!file) throw new AppError('NOT_FOUND', 'file');
  return { body: file.body, contentType: file.httpMetadata?.contentType ?? 'application/octet-stream' };
}
