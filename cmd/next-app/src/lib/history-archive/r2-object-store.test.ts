import { describe, expect, it } from 'vitest';
import { createR2Client } from './r2-object-store';

describe('createR2Client', () => {
  const client = createR2Client({ accountId: 'acct', accessKeyId: 'k', secretAccessKey: 's' });

  it('only calculates and validates checksums when required', async () => {
    expect(await client.config.requestChecksumCalculation()).toBe('WHEN_REQUIRED');
    expect(await client.config.responseChecksumValidation()).toBe('WHEN_REQUIRED');
  });

  it('retries modestly and times out requests', async () => {
    expect(await client.config.maxAttempts()).toBe(3);
    const handler = client.config.requestHandler as unknown as { configProvider: Promise<{ connectionTimeout: number; requestTimeout: number }> };
    expect(await handler.configProvider).toMatchObject({ connectionTimeout: 2000, requestTimeout: 5000 });
  });

  it('targets the account R2 endpoint in region auto', async () => {
    expect(await client.config.region()).toBe('auto');
    expect((await client.config.endpoint?.())?.hostname).toBe('acct.r2.cloudflarestorage.com');
  });
});
