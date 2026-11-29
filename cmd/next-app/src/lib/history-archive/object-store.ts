/** Minimal object-store surface the day-record archive needs. */
export interface ArchiveObjectStore {
  readonly bucket: string;
  /** Conditional create; throws ObjectExistsError if the key already exists. */
  put(key: string, body: Buffer): Promise<void>;
  /** Reads exactly `length` bytes at `offset`; throws ArchiveReadError otherwise. */
  getRange(key: string, offset: number, length: number): Promise<Buffer>;
  head(key: string): Promise<{ size: number } | null>;
  /** All keys under `prefix`. */
  list(prefix: string): AsyncIterable<string>;
  delete(key: string): Promise<void>;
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
