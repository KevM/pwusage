import { beforeEach, expect, it, vi } from 'vitest';
import { NextRequest } from 'next/server';

const mocks = vi.hoisted(() => ({
    user: vi.fn(), access: vi.fn(), read: vi.fn(), demand: vi.fn(),
}));
vi.mock('@/lib/auth-checks', () => ({ getCurrentUser: mocks.user, verifySiteAccess: mocks.access }));
vi.mock('@/lib/solar-analysis-repo', () => ({
    readSolarAnalysis: mocks.read, recordSolarAnalysisDemand: mocks.demand,
}));

import { GET } from './route';

const get = () => GET(new NextRequest('https://example.test/api/site/site-1/solar-analysis'), {
    params: Promise.resolve({ id: 'site-1' }),
});

beforeEach(() => vi.resetAllMocks());

it.each([null, { id: 'non-member' }])('denies access before reading or requesting a refresh', async user => {
    mocks.user.mockResolvedValue(user);
    mocks.access.mockResolvedValue(false);
    expect((await get()).status).toBe(401);
    expect(mocks.read).not.toHaveBeenCalled();
    expect(mocks.demand).not.toHaveBeenCalled();
});

it('returns the stored timestamp and records demand for an authorized member', async () => {
    const snapshot = { computedAt: '2026-11-01T12:00:00Z' };
    mocks.user.mockResolvedValue({ id: 'member' });
    mocks.access.mockResolvedValue(true);
    mocks.read.mockResolvedValue(snapshot);
    const response = await get();
    expect(response.status).toBe(200);
    expect(response.headers.get('Cache-Control')).toBe('private, no-store');
    expect(await response.json()).toEqual({ snapshot });
    expect(mocks.access).toHaveBeenCalledWith('site-1');
    expect(mocks.demand).toHaveBeenCalledWith('site-1');
});


it('returns a pending envelope and requests the first calculation for a member', async () => {
    mocks.user.mockResolvedValue({ id: 'member' });
    mocks.access.mockResolvedValue(true);
    mocks.read.mockResolvedValue(null);
    const response = await get();
    expect(response.status).toBe(200);
    expect(await response.json()).toEqual({ snapshot: null });
    expect(mocks.demand).toHaveBeenCalledWith('site-1');
});
