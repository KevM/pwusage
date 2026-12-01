import { beforeEach, describe, expect, it, vi } from 'vitest';
import { MemoryObjectStore } from '@/lib/history-archive/memory-object-store';

const { verifyAccessMock, siteMock, boundaryMock, filesMock, storeMock } = vi.hoisted(() => ({
    verifyAccessMock: vi.fn(), siteMock: vi.fn(), boundaryMock: vi.fn(), filesMock: vi.fn(), storeMock: vi.fn(),
}));

vi.mock('@/lib/auth-checks', () => ({ verifySiteAccess: verifyAccessMock }));
vi.mock('@/lib/site-repo', () => ({ SiteRepo: class { getSite = siteMock; getHistoryBackfillFrom = boundaryMock; } }));
vi.mock('@/lib/db', () => ({ pool: { tag: 'pool' } }));
vi.mock('@/lib/history-archive/config', () => ({ objectStoreFromEnv: storeMock, archiveKeyPrefix: () => '' }));
vi.mock('@/lib/history-archive/day-year-files', async importOriginal => ({
    ...await importOriginal<typeof import('@/lib/history-archive/day-year-files')>(),
    readCurrentYearFiles: filesMock,
}));

import { GET } from './route';

const NO_STORE = 'private, no-store, max-age=0';
const TZ = 'America/Chicago';
const get = (id = 'site-1') => GET(new Request(`https://example.test/api/site/${id}/days/years`), { params: Promise.resolve({ id }) });
const row = (year: number) => ({
    year, objectKey: `v1/site-1/days/${year}.0123456789abcdef.json.gz`, sha256: 'f'.repeat(64), bytes: 1234, dayCount: 365, digest: `d${year}`,
});

describe('GET /api/site/[id]/days/years', () => {
    beforeEach(() => {
        vi.clearAllMocks();
        vi.setSystemTime(new Date('2026-11-30T18:00:00.000Z'));
        verifyAccessMock.mockResolvedValue(true);
        siteMock.mockResolvedValue({ id: 'site-1', timezone: TZ, installed: new Date('2023-11-14T18:00:00Z') });
        boundaryMock.mockResolvedValue(new Date('2023-11-28T18:00:00Z'));
        storeMock.mockReturnValue(new MemoryObjectStore('history-bucket'));
        filesMock.mockResolvedValue([row(2024), row(2025)]);
    });

    it('401s without access to the site and reads nothing', async () => {
        verifyAccessMock.mockResolvedValue(false);
        const res = await get();
        expect(res.status).toBe(401);
        expect(res.headers.get('Cache-Control')).toBe(NO_STORE);
        expect(filesMock).not.toHaveBeenCalled();
        expect(verifyAccessMock).toHaveBeenCalledWith('site-1');
    });

    it('404s for an unknown site', async () => {
        siteMock.mockResolvedValue(null);
        expect((await get()).status).toBe(404);
        expect(filesMock).not.toHaveBeenCalled();
    });

    it("lists only this site's current files in this environment's bucket, each with a five-minute signed link", async () => {
        const res = await get();
        expect(res.status).toBe(200);
        expect(res.headers.get('Cache-Control')).toBe(NO_STORE);
        expect(filesMock).toHaveBeenCalledWith({ tag: 'pool' }, 'site-1', 'history-bucket', new Date('2026-11-30T18:00:00.000Z'));
        expect(await res.json()).toEqual({
            version: 1, timeZone: TZ, historyStart: '2023-11-28', expiresAt: '2026-11-30T18:05:00.000Z',
            years: [2024, 2025].map(year => ({
                year, version: `d${year}`, sha256: 'f'.repeat(64), bytes: 1234, days: 365,
                url: `memory://history-bucket/v1/site-1/days/${year}.0123456789abcdef.json.gz?expires=300`,
            })),
        });
    });

    it('never signs a key outside the requested site folder', async () => {
        filesMock.mockResolvedValue([{ ...row(2024), objectKey: 'v1/site-2/days/2024.0123456789abcdef.json.gz' }, row(2025)]);
        const body = await (await get()).json();
        expect(body.years.map((y: { year: number }) => y.year)).toEqual([2025]);
    });

    it('answers no years when R2 is not configured', async () => {
        storeMock.mockReturnValue(null);
        const res = await get();
        expect(res.status).toBe(200);
        expect((await res.json()).years).toEqual([]);
        expect(filesMock).not.toHaveBeenCalled();
    });

    it('500s without leaking details when the read fails', async () => {
        filesMock.mockRejectedValue(new Error('db down'));
        const res = await get();
        expect(res.status).toBe(500);
        expect(await res.json()).toEqual({ error: 'Failed to list year files' });
    });
});
