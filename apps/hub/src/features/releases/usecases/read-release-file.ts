import type { FileBucket } from '#/features/files/schema.ts';
import { AppError } from '#/platform/errors.ts';
import { RELEASES, releaseFileName } from '../schema.ts';

// GET /agent/app/files/<name>: one file of a release (the app's update package). A name that is not a plain file name
// is NOT_FOUND, like a missing file.
export async function readReleaseFileUseCase(bucket: FileBucket, name: string) {
  const parsed = releaseFileName.safeParse(name);
  if (!parsed.success || parsed.data === 'latest.json') throw new AppError('NOT_FOUND', 'file');
  const file = await bucket.get(`${RELEASES}${parsed.data}`);
  if (!file) throw new AppError('NOT_FOUND', 'file');
  return {
    body: file.body,
    contentType: file.httpMetadata?.contentType ?? 'application/octet-stream',
    size: file.size ?? null,
  };
}
