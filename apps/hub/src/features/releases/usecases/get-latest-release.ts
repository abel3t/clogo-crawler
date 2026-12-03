import type { FileBucket } from '#/features/files/schema.ts';
import { LatestRelease, RELEASES } from '../schema.ts';

// GET /agent/app/latest: the newest release of the desktop app, as the Tauri updater reads it (it compares the version
// with its own and picks its platform), each file's link pointing at this hub. Null: none published yet (204).
export async function getLatestReleaseUseCase(bucket: FileBucket, origin: string) {
  const file = await bucket.get(`${RELEASES}latest.json`);
  if (!file) return null;
  const latest = LatestRelease.parse(await new Response(file.body).json());
  const platforms = Object.fromEntries(
    Object.entries(latest.platforms).map(([target, p]) => [
      target,
      { signature: p.signature, url: `${origin}/agent/app/files/${encodeURIComponent(p.url)}` },
    ]),
  );
  return { ...latest, platforms };
}
