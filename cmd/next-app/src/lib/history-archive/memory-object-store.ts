import {
  ArchiveReadError,
  ObjectExistsError,
  assertSignedUrlExpiry,
  type ArchiveObjectStore,
  type PutOptions,
} from './object-store';

/** In-memory ArchiveObjectStore for tests. */
export class MemoryObjectStore implements ArchiveObjectStore {
  private readonly objects = new Map<string, Buffer>();
  private readonly types = new Map<string, string>();
  private readonly failures = new Map<keyof ArchiveObjectStore, Error>();

  constructor(readonly bucket: string) {}

  /** Makes the next call to `op` reject with `error` (once). */
  failNext(op: keyof ArchiveObjectStore, error: Error): void {
    this.failures.set(op, error);
  }

  private maybeFail(op: keyof ArchiveObjectStore): void {
    const error = this.failures.get(op);
    if (error) {
      this.failures.delete(op);
      throw error;
    }
  }

  async put(key: string, body: Buffer, opts: PutOptions = {}): Promise<void> {
    this.maybeFail('put');
    if (this.objects.has(key)) throw new ObjectExistsError(key);
    this.objects.set(key, Buffer.from(body));
    this.types.set(key, opts.contentType ?? 'application/octet-stream');
  }

  /** The content type an object was stored with (test helper). */
  contentType(key: string): string | undefined {
    return this.types.get(key);
  }

  /** The whole object (test helper), or undefined. */
  bytes(key: string): Buffer | undefined {
    const obj = this.objects.get(key);
    return obj ? Buffer.from(obj) : undefined;
  }

  async signedGetUrl(key: string, expiresInSeconds: number): Promise<string> {
    this.maybeFail('signedGetUrl');
    assertSignedUrlExpiry(expiresInSeconds);
    return `memory://${this.bucket}/${key}?expires=${expiresInSeconds}`;
  }

  async getRange(key: string, offset: number, length: number): Promise<Buffer> {
    this.maybeFail('getRange');
    const obj = this.objects.get(key);
    if (!obj) throw new ArchiveReadError(`Object not found: ${key}`);
    if (offset < 0 || length < 0 || offset + length > obj.length) {
      throw new ArchiveReadError(`Range ${offset}+${length} outside ${key} (${obj.length} bytes)`);
    }
    return Buffer.from(obj.subarray(offset, offset + length));
  }

  async head(key: string): Promise<{ size: number } | null> {
    this.maybeFail('head');
    const obj = this.objects.get(key);
    return obj ? { size: obj.length } : null;
  }

  async *list(prefix: string): AsyncIterable<string> {
    this.maybeFail('list');
    for (const key of [...this.objects.keys()].sort()) {
      if (key.startsWith(prefix)) yield key;
    }
  }

  async delete(key: string): Promise<void> {
    this.maybeFail('delete');
    this.objects.delete(key);
    this.types.delete(key);
  }
}
