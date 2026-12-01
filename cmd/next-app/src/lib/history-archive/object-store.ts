/** Minimal object-store surface the day-record archive needs. */
export interface ArchiveObjectStore {
  readonly bucket: string;
  /** Conditional create; throws ObjectExistsError if the key already exists. Default type `application/octet-stream`. */
  put(key: string, body: Buffer, opts?: PutOptions): Promise<void>;
  /** Reads exactly `length` bytes at `offset`; throws ArchiveReadError otherwise. */
  getRange(key: string, offset: number, length: number): Promise<Buffer>;
  head(key: string): Promise<{ size: number } | null>;
  /** All keys under `prefix`. */
  list(prefix: string): AsyncIterable<string>;
  delete(key: string): Promise<void>;
  /** A presigned GET for one key, valid `expiresInSeconds` (at most MAX_SIGNED_URL_SECONDS). Signing does no I/O. */
  signedGetUrl(key: string, expiresInSeconds: number): Promise<string>;
}

export interface PutOptions {
  contentType?: string;
}

/** Signed links are handed to clients; keep them short-lived. */
export const MAX_SIGNED_URL_SECONDS = 900;

export function assertSignedUrlExpiry(expiresInSeconds: number): void {
  if (!Number.isInteger(expiresInSeconds) || expiresInSeconds < 1 || expiresInSeconds > MAX_SIGNED_URL_SECONDS) {
    throw new RangeError(`Signed URL expiry must be 1-${MAX_SIGNED_URL_SECONDS} s, got ${expiresInSeconds}`);
  }
}

export class ObjectExistsError extends Error {
  constructor(key: string) {
    super(`Object already exists: ${key}`);
    this.name = 'ObjectExistsError';
  }
}

/** Wraps any R2 read failure or short read. */
export class ArchiveReadError extends Error {
  constructor(message: string, options?: { cause?: unknown }) {
    super(message, options);
    this.name = 'ArchiveReadError';
  }
}
