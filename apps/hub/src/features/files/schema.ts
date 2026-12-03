// The largest file an agent may store through the hub (a product page, a drawing, a try-on PNG are far smaller).
export const MAX_FILE_BYTES = 25 * 1024 * 1024;

// The FILES bucket, as much of R2 as the hub uses.
export type FileBucket = {
  get(key: string): Promise<{ body: ReadableStream; size?: number; httpMetadata?: { contentType?: string } } | null>;
  put(
    key: string,
    value: ReadableStream | ArrayBuffer,
    options?: { httpMetadata?: { contentType?: string } },
  ): Promise<unknown>;
};
