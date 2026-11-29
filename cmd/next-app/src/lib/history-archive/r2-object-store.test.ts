import { describe, expect, it, vi } from 'vitest';
import { IoDeadlineError, withIoDeadline } from '../io-deadline';
import { R2ObjectStore, createR2Client } from './r2-object-store';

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

describe('R2ObjectStore deadline handling', () => {
  const store = new R2ObjectStore({ accountId: 'a', accessKeyId: 'k', secretAccessKey: 's', bucket: 'b' });
  const send = vi.fn();
  (store as unknown as { client: { send: typeof send } }).client = { send };

  it('passes the deadline signal to the SDK', async () => {
    send.mockReset().mockResolvedValue({ ContentLength: 3 });
    await withIoDeadline(1000, () => store.head('k'));
    expect(send.mock.calls[0][1]).toEqual({ abortSignal: expect.any(AbortSignal) });
    send.mockClear();
    await store.head('k');
    expect(send.mock.calls[0]).toHaveLength(1);
  });

  it('refuses to send once the deadline has aborted', async () => {
    send.mockReset();
    const parent = new AbortController();
    parent.abort(new IoDeadlineError());
    await expect(withIoDeadline(1000, () => store.delete('k'), parent.signal)).rejects.toBeInstanceOf(IoDeadlineError);
    expect(send).not.toHaveBeenCalled();
  });
});
