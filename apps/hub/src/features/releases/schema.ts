import { z } from 'zod';

// The desktop app's releases, in the hub's FILES bucket under releases/ (put there by apps/desktop/scripts/release.mjs):
// releases/latest.json says which is the newest, the files sit next to it. Only connected agents can read them.
export const RELEASES = 'releases/';

// A file name inside releases/: no folders, nothing that walks out of it.
export const releaseFileName = z.string().regex(/^[\w][\w .-]{0,120}$/);

// releases/latest.json, in the Tauri updater's format (its `platforms` keyed "darwin-aarch64"…), except that each
// platform's `url` is just the file's name in releases/: the hub turns it into its own link.
export const LatestRelease = z.object({
  version: z.string().min(1).max(40),
  notes: z.string().max(4000).optional(),
  pub_date: z.string().max(40).optional(),
  platforms: z.record(z.string(), z.object({ signature: z.string().min(1), url: releaseFileName })),
});
export type LatestRelease = z.infer<typeof LatestRelease>;
