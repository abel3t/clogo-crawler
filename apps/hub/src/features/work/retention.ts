// Which of a product's files stay in storage once a step's outcome is written (protocol KEPT_FILES, STEP_INPUTS):
// what a later picture step reads and what the app's backend takes stay; the rest goes, and so does a file's older copy
// once a newer one is stored. Turned down, a product keeps only what the backend takes (a drawing need not be made
// again if it comes back with the same pictures); turned down for good or gone, nothing; waiting for a person, all.
import { isKeptFile, PICTURE_FOLDERS, PICTURE_STEPS, STEP_INPUTS } from '@clogo-crawler/protocol';
import type { ItemState, Step } from '#/db/schema.ts';

export type StoredFiles = Record<string, string>;

// Deleting from storage (R2): given keys, or all a lease's folder holds (listed first: its names are not known).
export type Drop = { keys(keys: string[]): Promise<void>; folder(prefix: string): Promise<void> };

// Whether a file named so stays: null keeps everything.
function wanted(after: {
  itemState: ItemState;
  step: Step;
  nextDueAt?: string | null;
}): ((n: string) => boolean) | null {
  if (after.itemState === 'needs_review') return null;
  if (after.itemState === 'removed' || (after.itemState === 'rejected' && after.nextDueAt === null)) return () => false;
  const read = new Set<string>();
  const from = after.itemState === 'rejected' ? -1 : (PICTURE_STEPS as readonly string[]).indexOf(after.step);
  if (from >= 0) for (const s of PICTURE_STEPS.slice(from)) for (const n of STEP_INPUTS[s]) read.add(n);
  return (n) => isKeptFile(n) || read.has(n);
}

// `before`: the row's files; `added`: what this step stored (name → path). `keep` goes in the row, in the same update
// as the step's outcome; `drop` (paths) is deleted from storage after that update.
export function retainFiles(
  before: StoredFiles,
  added: StoredFiles,
  after: { itemState: ItemState; step: Step; nextDueAt?: string | null },
): { keep: StoredFiles; drop: string[] } {
  // A new set of pictures (render/…, tryon/…) replaces the whole old set: a colour no longer sold has no file in it.
  const renewed = PICTURE_FOLDERS.filter((f) => Object.keys(added).some((n) => n.startsWith(f)));
  const superseded = (n: string) => renewed.some((f) => n.startsWith(f)) && !(n in added);
  const merged = { ...Object.fromEntries(Object.entries(before).filter(([n]) => !superseded(n))), ...added };
  const keeps = wanted(after);
  const keep = keeps ? Object.fromEntries(Object.entries(merged).filter(([n]) => keeps(n))) : merged;
  const replaced = Object.entries(before)
    .filter(([n, path]) => (added[n] && added[n] !== path) || superseded(n))
    .map(([, path]) => path);
  const unwanted = Object.entries(merged)
    .filter(([n]) => !(n in keep))
    .map(([, path]) => path);
  return { keep, drop: [...replaced, ...unwanted] };
}
