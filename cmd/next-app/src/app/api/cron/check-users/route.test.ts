import { beforeEach, describe, expect, it, vi } from 'vitest';
import { NextRequest } from 'next/server';

const mocks = vi.hoisted(() => ({
  isDevDatabase: vi.fn(async () => false),
  verifyAllUserStatuses: vi.fn(async () => ({ total: 0, skipped: 0, active: 0, inactive: 0, errors: 0 })),
  cleanupExpiredOAuthRecords: vi.fn(async () => ({})),
}));

vi.mock('@/lib/db', () => ({ pool: {} }));
vi.mock('@/lib/history-archive/bucket-guard', () => ({ isDevDatabase: mocks.isDevDatabase }));
vi.mock('@/lib/user-repo', () => ({
  UserRepo: class { verifyAllUserStatuses = mocks.verifyAllUserStatuses; },
}));
vi.mock('@/lib/site-membership-flag', () => ({ siteMembershipEnabled: () => false }));
vi.mock('@/lib/site-membership-daily', () => ({ reconcileDueMemberships: vi.fn() }));
vi.mock('@/lib/site-repo', () => ({ SiteRepo: class {} }));
vi.mock('@/lib/oauth/oauth-repo', () => ({ cleanupExpiredOAuthRecords: mocks.cleanupExpiredOAuthRecords }));

import { GET, maxDuration } from './route';

const request = () => new NextRequest('https://example.test/api/cron/check-users', {
  headers: { authorization: 'Bearer secret' },
});

describe('check-users cron', () => {
  beforeEach(() => {
    vi.stubEnv('CRON_SECRET', 'secret');
    mocks.isDevDatabase.mockResolvedValue(false);
    mocks.verifyAllUserStatuses.mockClear();
  });

  it('asks for the 60 s Hobby limit so the 50 s deadline can finish the run', () => {
    expect(maxDuration).toBe(60);
  });

  it('verifies accounts on production', async () => {
    const response = await GET(request());
    expect(response.status).toBe(200);
    expect(mocks.verifyAllUserStatuses).toHaveBeenCalledOnce();
  });

  it('leaves the dev copy alone: its scrubbed accounts would be rewritten every day', async () => {
    mocks.isDevDatabase.mockResolvedValue(true);
    const response = await GET(request());
    expect(await response.json()).toEqual({ success: true, stopped: 'dev-database' });
    expect(mocks.verifyAllUserStatuses).not.toHaveBeenCalled();
  });
});
