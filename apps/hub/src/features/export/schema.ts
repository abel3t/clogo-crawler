import { PICTURE_FOLDERS } from '@clogo-crawler/protocol';
import { z } from 'zod';

export const exportQuerySchema = z.object({
  after: z.string().max(200).optional(),
  limit: z.coerce.number().int().min(1).max(100).default(50),
});
export type ExportQuery = z.infer<typeof exportQuerySchema>;

// A set of pictures is named by the folder its last step (tryon) stored its list in: a new set, a new folder.
export const picturesVersion = (files: Record<string, string>) => files['tryon.json']?.split('/')[0] ?? null;

// The set's files: its two lists and every picture.
export const isPictureFile = (name: string) =>
  name === 'render.json' || name === 'tryon.json' || PICTURE_FOLDERS.some((f) => name.startsWith(f));

// What the hub deletes once the backend copied them: the pictures, not the lists (they say a drawing was made).
export const isPictureImage = (name: string) => PICTURE_FOLDERS.some((f) => name.startsWith(f));
