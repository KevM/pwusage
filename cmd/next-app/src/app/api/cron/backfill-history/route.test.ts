import { beforeEach, describe, expect, it, vi } from 'vitest';

const { passMock, logMock } = vi.hoisted(() => ({ passMock: vi.fn(), logMock: vi.fn() }));
vi.mock('@/lib/history-archive/backfill-history', () => ({
  runBackfillPass: passMock,
  createBackfillStore: () => ({}),
  defaultBackfillTesla: () => ({}),
}));
vi.mock('@/lib/db', () => ({ pool: {} }));
vi.mock('@/lib/observability', async importOriginal => ({
  ...(await importOriginal<typeof import('@/lib/observability')>()),
  logEvent: logMock,
}));

import { GET, maxDuration } from './route';

function req(auth?: string) {
  return { headers: { get: (k: string) => (k === 'authorization' ? auth : null) } } as unknown as Request;
}

function enable() {
  vi.stubEnv('HISTORY_BACKFILL_ENABLED', 'true');
  vi.stubEnv('HISTORY_ARCHIVE_ENABLED', 'true');
  vi.stubEnv('R2_ACCOUNT_ID', 'acct');
  vi.stubEnv('R2_ACCESS_KEY_ID', 'id');
  vi.stubEnv('R2_SECRET_ACCESS_KEY', 'sk');
  vi.stubEnv('R2_HISTORY_BUCKET', 'bucket');
}

const summary = {
  sitesTouched: 1, daysFilled: 4, sitesFinished: 0, stopped: 'done',
  sites: [{ siteId: 's1', outcome: 'partial', daysFilled: 4, checkedFrom: '2026-05-01' }],
};

describe('backfill-history cron', () => {
  beforeEach(() => {
    vi.unstubAllEnvs();
    vi.stubEnv('CRON_SECRET', 'secret');
    passMock.mockReset().mockResolvedValue(summary);
    logMock.mockReset();
  });

  it('rejects a missing or wrong bearer', async () => {
    expect((await GET(req() as never)).status).toBe(401);
    expect((await GET(req('Bearer wrong') as never)).status).toBe(401);
    expect(passMock).not.toHaveBeenCalled();
  });

  it('is a no-op unless HISTORY_BACKFILL_ENABLED is on', async () => {
    enable();
    vi.stubEnv('HISTORY_BACKFILL_ENABLED', '');
    expect(await (await GET(req('Bearer secret') as never)).json()).toMatchObject({ stopped: 'disabled' });
    expect(passMock).not.toHaveBeenCalled();
  });

  it('is a no-op while the archive is off: backfilled payloads must reach R2', async () => {
    enable();
    vi.stubEnv('HISTORY_ARCHIVE_ENABLED', '');
    expect(await (await GET(req('Bearer secret') as never)).json()).toMatchObject({ stopped: 'disabled' });
    vi.stubEnv('HISTORY_ARCHIVE_ENABLED', 'true');
    vi.stubEnv('R2_HISTORY_BUCKET', '');
    expect(await (await GET(req('Bearer secret') as never)).json()).toMatchObject({ stopped: 'disabled' });
    expect(passMock).not.toHaveBeenCalled();
  });

  it('runs one pass with the allowlist and size cap, and logs one completed event', async () => {
    enable();
    vi.stubEnv('HISTORY_BACKFILL_SITE_IDS', 's1,s2');
    vi.stubEnv('HISTORY_BACKFILL_MAX_DB_MB', '100');
    const res = await GET(req('Bearer secret') as never);
    expect(await res.json()).toMatchObject({ success: true, daysFilled: 4, stopped: 'done' });
    expect(passMock).toHaveBeenCalledWith(
      expect.objectContaining({ maxDbBytes: 100 * 1024 * 1024 }),
      { siteIds: ['s1', 's2'], budgetMs: 35_000 },
    );
    expect(logMock).toHaveBeenCalledWith('info', 'cron.backfill-history.completed', expect.objectContaining({
      sitesTouched: 1, daysFilled: 4, sitesFinished: 0, stopped: 'done', sites: summary.sites,
    }));
  });

  it('503 without leaking the error', async () => {
    enable();
    passMock.mockRejectedValue(new Error('db down'));
    const res = await GET(req('Bearer secret') as never);
    expect(res.status).toBe(503);
    expect(JSON.stringify(await res.json())).not.toContain('db down');
    expect(logMock).toHaveBeenCalledWith('error', 'cron.backfill-history.failed', expect.anything());
  });

  it('stays within the Hobby 60 s cap', () => {
    expect(maxDuration).toBe(60);
  });
});
