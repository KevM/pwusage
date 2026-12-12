import { beforeEach, describe, expect, it, vi } from 'vitest';

const { passMock, guardMock, recordMock } = vi.hoisted(() => ({ passMock: vi.fn(), guardMock: vi.fn(), recordMock: vi.fn() }));
vi.mock('@/lib/history-archive/bucket-guard', () => ({ assertBucketMatchesDatabase: guardMock }));
vi.mock('@/lib/history-archive/run-archive-pass', () => ({ runArchivePass: passMock }));
vi.mock('@/lib/history-archive/archive-schedule', () => ({ recordArchivePass: recordMock }));
vi.mock('@/lib/db', () => ({ pool: {} }));

import { GET, maxDuration } from './route';

function req(auth?: string) {
  return { headers: { get: (k: string) => (k === 'authorization' ? auth : null) } } as unknown as Request;
}

describe('archive-history cron', () => {
  beforeEach(() => {
    vi.unstubAllEnvs();
    vi.stubEnv('CRON_SECRET', 'secret');
    guardMock.mockReset().mockResolvedValue(undefined);
    recordMock.mockReset().mockResolvedValue(undefined);
    passMock.mockReset().mockResolvedValue({ swept: 0, monthsArchived: 1, stopped: 'done' });
    vi.spyOn(console, 'log').mockImplementation(() => undefined);
    vi.spyOn(console, 'error').mockImplementation(() => undefined);
  });

  it('rejects a missing bearer', async () => {
    expect((await GET(req() as never)).status).toBe(401);
    expect((await GET(req('Bearer wrong') as never)).status).toBe(401);
    expect(passMock).not.toHaveBeenCalled();
  });

  it('is a no-op when disabled', async () => {
    const res = await GET(req('Bearer secret') as never);
    expect(res.status).toBe(200);
    expect(await res.json()).toMatchObject({ stopped: 'disabled' });
    expect(passMock).not.toHaveBeenCalled();
  });

  it('is a no-op when enabled without R2 credentials', async () => {
    vi.stubEnv('HISTORY_ARCHIVE_ENABLED', 'true');
    expect(await (await GET(req('Bearer secret') as never)).json()).toMatchObject({ stopped: 'disabled' });
  });

  it('runs one pass when enabled and configured', async () => {
    vi.stubEnv('HISTORY_ARCHIVE_ENABLED', 'true');
    vi.stubEnv('R2_ACCOUNT_ID', 'acct');
    vi.stubEnv('R2_ACCESS_KEY_ID', 'id');
    vi.stubEnv('R2_SECRET_ACCESS_KEY', 'sk');
    vi.stubEnv('R2_HISTORY_BUCKET', 'bucket');
    const res = await GET(req('Bearer secret') as never);
    expect(await res.json()).toMatchObject({ success: true, monthsArchived: 1, stopped: 'done' });
    expect(passMock).toHaveBeenCalledWith(expect.anything(), expect.objectContaining({ budgetMs: 40_000 }));
    // The pg_cron gate reads this to decide when the next hourly slot calls the app.
    expect(recordMock).toHaveBeenCalledWith(expect.anything(), { swept: 0, monthsArchived: 1, stopped: 'done' });
  });

  it('still answers with the summary when recording the schedule fails', async () => {
    vi.stubEnv('HISTORY_ARCHIVE_ENABLED', 'true');
    vi.stubEnv('R2_ACCOUNT_ID', 'acct');
    vi.stubEnv('R2_ACCESS_KEY_ID', 'id');
    vi.stubEnv('R2_SECRET_ACCESS_KEY', 'sk');
    vi.stubEnv('R2_HISTORY_BUCKET', 'bucket');
    vi.spyOn(console, 'warn').mockImplementation(() => undefined);
    recordMock.mockRejectedValue(new Error('db down'));
    const res = await GET(req('Bearer secret') as never);
    expect(res.status).toBe(200);
    expect(await res.json()).toMatchObject({ success: true, monthsArchived: 1 });
  });

  it('refuses to run when the bucket does not match the database', async () => {
    vi.stubEnv('HISTORY_ARCHIVE_ENABLED', 'true');
    vi.stubEnv('R2_ACCOUNT_ID', 'acct');
    vi.stubEnv('R2_ACCESS_KEY_ID', 'id');
    vi.stubEnv('R2_SECRET_ACCESS_KEY', 'sk');
    vi.stubEnv('R2_HISTORY_BUCKET', 'bucket');
    guardMock.mockRejectedValue(new Error('Refusing to run'));
    const res = await GET(req('Bearer secret') as never);
    expect(res.status).toBe(503);
    expect(passMock).not.toHaveBeenCalled();
  });

  it('503 without leaking the error', async () => {
    vi.stubEnv('HISTORY_ARCHIVE_ENABLED', 'true');
    vi.stubEnv('R2_ACCOUNT_ID', 'acct');
    vi.stubEnv('R2_ACCESS_KEY_ID', 'id');
    vi.stubEnv('R2_SECRET_ACCESS_KEY', 'sk');
    vi.stubEnv('R2_HISTORY_BUCKET', 'bucket');
    passMock.mockRejectedValue(new Error('db down'));
    const res = await GET(req('Bearer secret') as never);
    expect(res.status).toBe(503);
    expect(JSON.stringify(await res.json())).not.toContain('db down');
    // Left as it was: the gate's own checks still see the work, and a failure keeps nothing new to record.
    expect(recordMock).not.toHaveBeenCalled();
  });

  it('stays within the Hobby 60 s cap', () => {
    expect(maxDuration).toBe(60);
  });
});
