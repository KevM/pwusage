import { describe, expect, it } from 'vitest';
import { assertBucketMatchesDatabase } from './bucket-guard';

const pool = (dev: boolean) => ({ query: async () => ({ rows: [{ present: dev, dev }] }) }) as never;
const bucket = (name: string) => ({ bucket: name });

describe('assertBucketMatchesDatabase', () => {
  it('accepts dev database + dev bucket + dev/ prefix', async () => {
    await expect(assertBucketMatchesDatabase(pool(true), bucket('pwusage-history-dev'), 'dev/', {})).resolves.toBeUndefined();
  });
  it('accepts prod database + prod bucket', async () => {
    await expect(assertBucketMatchesDatabase(pool(false), bucket('pwusage-history-prod'), '', {})).resolves.toBeUndefined();
  });
  it('refuses the dev database with the prod bucket', async () => {
    await expect(assertBucketMatchesDatabase(pool(true), bucket('pwusage-history-prod'), 'dev/', {})).rejects.toThrow(/dev database/);
  });
  it('refuses the dev database without the dev/ prefix', async () => {
    await expect(assertBucketMatchesDatabase(pool(true), bucket('pwusage-history-dev'), '', {})).rejects.toThrow(/prefix/);
  });
  it('refuses an unmarked database with the dev bucket', async () => {
    await expect(assertBucketMatchesDatabase(pool(false), bucket('pwusage-history-dev'), '', {})).rejects.toThrow(/not marked dev/);
  });
  it('honours R2_DEV_BUCKET', async () => {
    const env = { R2_DEV_BUCKET: 'custom-dev' };
    await expect(assertBucketMatchesDatabase(pool(true), bucket('custom-dev'), 'dev/', env)).resolves.toBeUndefined();
    await expect(assertBucketMatchesDatabase(pool(false), bucket('custom-dev'), '', env)).rejects.toThrow();
  });
  it('refuses the prod bucket on the dev database even when R2_DEV_BUCKET names it', async () => {
    // A mis-set Dev env must not turn the guard into permission to write, tombstone or sweep prod's bucket.
    await expect(assertBucketMatchesDatabase(pool(true), bucket('pwusage-history-prod'), 'dev/', { R2_DEV_BUCKET: 'pwusage-history-prod' }))
      .rejects.toThrow(/prod bucket/);
    await expect(assertBucketMatchesDatabase(pool(true), bucket('prod-x'), 'dev/', { R2_DEV_BUCKET: 'prod-x', R2_PROD_BUCKET: 'prod-x' }))
      .rejects.toThrow(/prod bucket/);
  });
});
