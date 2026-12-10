import { beforeEach, describe, expect, it, vi } from 'vitest';
import { NextRequest } from 'next/server';
import { smartShiftJobCookieName } from '@/lib/smart-shift-job-pick';

const mocks = vi.hoisted(() => ({
    access: vi.fn(),
    evaluate: vi.fn(),
    present: vi.fn(),
}));

vi.mock('@/lib/auth-checks', () => ({ verifySiteAccess: mocks.access }));
vi.mock('@/lib/observability', () => ({
    observeRoute: (_name: string, handler: () => Promise<Response>) => () => handler(),
    setLogContext: vi.fn(),
}));
vi.mock('@/lib/pwusage-core-wasm', () => ({ warmPWUsageCoreWasm: vi.fn() }));
vi.mock('@/lib/smart-shift-service', () => ({ evaluateSmartShiftForSite: mocks.evaluate }));
vi.mock('@/lib/smart-shift-presentation', () => ({ buildSmartShiftPresentation: mocks.present }));

import { GET } from './route';

function request(url: string, cookie?: string) {
    return new NextRequest(url, cookie ? { headers: { cookie } } : undefined);
}

const context = { params: Promise.resolve({ id: 's1' }) };

describe('GET /api/site/[id]/smart-shift job pick', () => {
    beforeEach(() => {
        vi.clearAllMocks();
        mocks.access.mockResolvedValue(true);
        mocks.evaluate.mockResolvedValue({ jobs: [] });
        mocks.present.mockReturnValue({});
    });

    const passedPick = () => mocks.evaluate.mock.calls[0][1].jobPick;
    const cookieName = smartShiftJobCookieName('s1');

    it('prefers ?jobId= over the cookie', async () => {
        await GET(request('http://x/api/site/s1/smart-shift?jobId=b', `${cookieName}=c`), context);
        expect(passedPick()).toBe('b');
    });

    it('falls back to the cookie when there is no ?jobId=', async () => {
        await GET(request('http://x/api/site/s1/smart-shift', `${cookieName}=job%20c`), context);
        expect(passedPick()).toBe('job c');
    });

    it('passes no pick when neither is set or the cookie is malformed', async () => {
        await GET(request('http://x/api/site/s1/smart-shift'), context);
        expect(passedPick()).toBeNull();
        mocks.evaluate.mockClear();
        await GET(request('http://x/api/site/s1/smart-shift', `${cookieName}=%E0%A4%A`), context);
        expect(passedPick()).toBeNull();
    });
});
