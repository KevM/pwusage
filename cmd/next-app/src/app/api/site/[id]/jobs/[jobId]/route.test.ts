import { beforeEach, expect, it, vi } from 'vitest';
import { NextRequest } from 'next/server';

const mocks = vi.hoisted(() => ({
    access: vi.fn(),
    evaluate: vi.fn(),
    listOrSeed: vi.fn(),
    update: vi.fn(),
}));

vi.mock('next/server', async importOriginal => ({
    ...(await importOriginal<typeof import('next/server')>()),
    after: (fn: () => Promise<void>) => void fn,
}));
vi.mock('@/lib/auth-checks', () => ({ verifySiteAccess: mocks.access }));
vi.mock('@/lib/observability', () => ({
    observeRoute: (_name: string, handler: () => Promise<Response>) => () => handler(),
    setLogContext: vi.fn(),
}));
vi.mock('@/lib/smart-shift-jobs-repo', () => ({
    SmartShiftJobsNotFoundError: class extends Error {},
    SmartShiftJobsValidationError: class extends Error {},
    SmartShiftJobsRepo: class {
        listOrSeed = mocks.listOrSeed;
        update = mocks.update;
    },
}));
vi.mock('@/lib/ev-calendar/job-sync-hook', () => ({ syncEvCalendarAfterJobChange: vi.fn() }));
vi.mock('@/lib/smart-shift-presentation', () => ({ buildSmartShiftPresentation: vi.fn(() => ({})) }));
vi.mock('@/lib/smart-shift-service', () => ({ evaluateSmartShiftForSite: mocks.evaluate }));

import { PATCH } from './route';

beforeEach(() => {
    vi.clearAllMocks();
    mocks.access.mockResolvedValue(true);
    mocks.listOrSeed.mockResolvedValue([]);
    mocks.update.mockResolvedValue({ id: 'j2', kind: 'other' });
    mocks.evaluate.mockResolvedValue({ jobs: [] });
});

it('evaluates for the edited job so the response stays on it', async () => {
    const req = new NextRequest('http://x/api/site/s1/jobs/j2?includeSmartShift=1', {
        method: 'PATCH',
        headers: { 'content-type': 'application/json', host: 'x', origin: 'http://x' },
        body: JSON.stringify({ name: 'Dryer' }),
    });
    const res = await PATCH(req, { params: Promise.resolve({ id: 's1', jobId: 'j2' }) });
    expect(res.status).toBe(200);
    expect(mocks.evaluate.mock.calls[0][1]).toMatchObject({ jobPick: 'j2' });
});
