import { beforeEach, describe, expect, it, vi } from 'vitest';

const mocks = vi.hoisted(() => ({ query: vi.fn(), log: vi.fn() }));

vi.mock('@/lib/db', () => ({ pool: { query: mocks.query } }));
vi.mock('@/lib/observability', () => ({
    logEvent: mocks.log,
    errorFields: (error: unknown) => ({ error: String(error) }),
}));

import { checkGrantRateLimit, grantRateLimitResponseHeaders } from './grant-rate-limit';

const grantId = '87ed8088-70f1-482c-86ce-c4ef67106e8d';
const now = new Date('2026-11-28T12:00:00Z');

function counterRow(count: number, windowStart: Date) {
    return { rows: [{ count, window_start: windowStart }] };
}

describe('checkGrantRateLimit', () => {
    beforeEach(() => {
        mocks.query.mockReset();
        mocks.log.mockReset();
    });

    it('allows when the returned count is within 60', async () => {
        mocks.query.mockResolvedValueOnce(counterRow(60, now));

        await expect(checkGrantRateLimit(grantId, now)).resolves.toEqual({ allowed: true });

        expect(mocks.query).toHaveBeenCalledTimes(1);
        const [sql, params] = mocks.query.mock.calls[0];
        expect(sql).toContain('ON CONFLICT (grant_id)');
        expect(params).toEqual([grantId, now, 60]);
    });

    it('blocks the 61st request with the seconds left in the window', async () => {
        mocks.query.mockResolvedValueOnce(counterRow(61, new Date(+now - 15_000)));

        await expect(checkGrantRateLimit(grantId, now)).resolves.toEqual({ allowed: false, reason: 'rate_limited', retryAfterSeconds: 45 });
    });

    it('never asks a blocked caller to wait less than 1 second', async () => {
        mocks.query.mockResolvedValueOnce(counterRow(61, new Date(+now - 59_900)));

        await expect(checkGrantRateLimit(grantId, now)).resolves.toEqual({ allowed: false, reason: 'rate_limited', retryAfterSeconds: 1 });
    });

    it('fails closed and logs when the counter query fails', async () => {
        mocks.query.mockRejectedValueOnce(new Error('timeout exceeded when trying to connect'));

        await expect(checkGrantRateLimit(grantId, now)).resolves.toEqual({ allowed: false, reason: 'unavailable', retryAfterSeconds: 5 });
        expect(mocks.log).toHaveBeenCalledWith('warn', 'grant_rate_limit.error', expect.objectContaining({ grantId }));
    });

    it('fails open while the counter table does not exist yet', async () => {
        mocks.query.mockRejectedValueOnce(Object.assign(new Error('relation "GrantRateLimit" does not exist'), { code: '42P01' }));

        await expect(checkGrantRateLimit(grantId, now)).resolves.toEqual({ allowed: true });
        expect(mocks.log).toHaveBeenCalledWith('warn', 'grant_rate_limit.error', expect.objectContaining({ grantId }));
    });
});

describe('grantRateLimitResponseHeaders', () => {
    it('sets Retry-After in whole seconds', () => {
        expect(grantRateLimitResponseHeaders({ retryAfterSeconds: 30 })).toEqual({ 'Retry-After': '30' });
    });
});
