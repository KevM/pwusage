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
});
