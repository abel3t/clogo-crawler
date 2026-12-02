import { AppError } from '#/platform/errors.ts';
import { verifyHubFileUrl } from '#/platform/files.ts';
import { type FileBucket, MAX_FILE_BYTES } from '../schema.ts';

// PUT /files/<key> with the hub's signature (FILES_MODE "hub"): stores the request's body, streamed.
export async function writeFileUseCase(
  bucket: FileBucket,
  secret: string,
  key: string,
  query: Record<string, string>,
  body: { stream: ReadableStream | ArrayBuffer | null; length: number; contentType: string },
  now = Date.now(),
) {
  if (!(await verifyHubFileUrl(secret, 'PUT', key, query, now))) throw new AppError('NOT_FOUND', 'file');
  if (!body.stream || !(body.length > 0)) throw new AppError('INVALID', 'content-length');
  if (body.length > MAX_FILE_BYTES) throw new AppError('INVALID', 'content-length');
  await bucket.put(key, body.stream, { httpMetadata: { contentType: body.contentType } });
  return { stored: key };
}
