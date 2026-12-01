import {
  DeleteObjectCommand,
  GetObjectCommand,
  type GetObjectCommandOutput,
  HeadObjectCommand,
  type HeadObjectCommandOutput,
  PutObjectCommand,
  S3Client,
  paginateListObjectsV2,
} from '@aws-sdk/client-s3';
import { getSignedUrl } from '@aws-sdk/s3-request-presigner';
import { checkIoDeadline, ioSignal } from '../io-deadline';
import {
  ArchiveReadError,
  ObjectExistsError,
  assertSignedUrlExpiry,
  type ArchiveObjectStore,
  type PutOptions,
} from './object-store';

function httpStatus(err: unknown): number | undefined {
  return (err as { $metadata?: { httpStatusCode?: number } })?.$metadata?.httpStatusCode;
}

export interface R2ClientOptions {
  accountId: string;
  accessKeyId: string;
  secretAccessKey: string;
}

/**
 * The S3 client for R2. Checksums are only calculated/validated when an operation requires them:
 * the app verifies sha256 itself, and ranged reads must not be validated against a whole-object
 * checksum. Timeouts keep a stalled connection inside the cron's hard I/O deadline.
 */
export function createR2Client(opts: R2ClientOptions): S3Client {
  return new S3Client({
    region: 'auto',
    endpoint: `https://${opts.accountId}.r2.cloudflarestorage.com`,
    credentials: { accessKeyId: opts.accessKeyId, secretAccessKey: opts.secretAccessKey },
    requestChecksumCalculation: 'WHEN_REQUIRED',
    responseChecksumValidation: 'WHEN_REQUIRED',
    maxAttempts: 3,
    requestHandler: { connectionTimeout: 2000, requestTimeout: 5000 },
  });
}

/** Cloudflare R2 (S3-compatible) implementation. Thin SDK-error mapping only. */
export class R2ObjectStore implements ArchiveObjectStore {
  readonly bucket: string;
  private readonly client: S3Client;

  constructor(opts: {
    accountId: string;
    accessKeyId: string;
    secretAccessKey: string;
    bucket: string;
  }) {
    this.bucket = opts.bucket;
    this.client = createR2Client(opts);
  }

  /** Sends one command, refusing to start past the caller's I/O deadline and aborting in flight when it expires. */
  private send<T = unknown>(command: object): Promise<T> {
    checkIoDeadline();
    const abortSignal = ioSignal();
    const send = this.client.send.bind(this.client) as (command: object, options?: { abortSignal: AbortSignal }) => Promise<T>;
    return abortSignal ? send(command, { abortSignal }) : send(command);
  }

  async put(key: string, body: Buffer, opts: PutOptions = {}): Promise<void> {
    try {
      await this.send(
        new PutObjectCommand({
          Bucket: this.bucket,
          Key: key,
          Body: body,
          ContentType: opts.contentType ?? 'application/octet-stream',
          IfNoneMatch: '*',
        }),
      );
    } catch (err) {
      if (httpStatus(err) === 412) throw new ObjectExistsError(key);
      throw err;
    }
  }

  async getRange(key: string, offset: number, length: number): Promise<Buffer> {
    try {
      const res = await this.send<GetObjectCommandOutput>(
        new GetObjectCommand({
          Bucket: this.bucket,
          Key: key,
          Range: `bytes=${offset}-${offset + length - 1}`,
        }),
      );
      const bytes = Buffer.from((await res.Body?.transformToByteArray()) ?? []);
      if (bytes.length !== length) {
        throw new ArchiveReadError(`Short read for ${key}: wanted ${length}, got ${bytes.length}`);
      }
      return bytes;
    } catch (err) {
      if (err instanceof ArchiveReadError) throw err;
      throw new ArchiveReadError(`Failed to read ${key}`, { cause: err });
    }
  }

  async head(key: string): Promise<{ size: number } | null> {
    try {
      const res = await this.send<HeadObjectCommandOutput>(new HeadObjectCommand({ Bucket: this.bucket, Key: key }));
      return { size: res.ContentLength ?? 0 };
    } catch (err) {
      if (httpStatus(err) === 404 || (err as { name?: string })?.name === 'NotFound') return null;
      throw new ArchiveReadError(`Failed to head ${key}`, { cause: err });
    }
  }

  async *list(prefix: string): AsyncIterable<string> {
    try {
      for await (const page of paginateListObjectsV2(
        { client: this.client },
        { Bucket: this.bucket, Prefix: prefix },
      )) {
        for (const obj of page.Contents ?? []) {
          if (obj.Key) yield obj.Key;
        }
      }
    } catch (err) {
      throw new ArchiveReadError(`Failed to list ${prefix}`, { cause: err });
    }
  }

  async delete(key: string): Promise<void> {
    await this.send(new DeleteObjectCommand({ Bucket: this.bucket, Key: key }));
  }

  async signedGetUrl(key: string, expiresInSeconds: number): Promise<string> {
    assertSignedUrlExpiry(expiresInSeconds);
    return getSignedUrl(this.client, new GetObjectCommand({ Bucket: this.bucket, Key: key }), { expiresIn: expiresInSeconds });
  }
}
