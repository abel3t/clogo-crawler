import { createHash } from 'node:crypto';
import { readFileSync } from 'node:fs';

// Keep the original review window: a later gallery image may be a banner unrelated to the garment.
export function distinctStylePhotos(files: string[], limit: number): string[] {
  const seen = new Set<string>();
  return files.slice(0, limit).filter((file) => {
    const digest = createHash('sha256').update(readFileSync(file)).digest('hex');
    if (seen.has(digest)) return false;
    seen.add(digest);
    return true;
  });
}
