import { NextRequest } from 'next/server';
import { beforeEach, describe, expect, it, vi } from 'vitest';

const {
    verifySiteAccessMock,
    isCrossOriginMock,
    listOrSeedMock,
    createMock,
    duplicateMock,
    reorderMock,
    selectMock,
    updateMock,
    deleteMock,
    syncHookMock,
} = vi.hoisted(() => ({
    verifySiteAccessMock: vi.fn(),
    isCrossOriginMock: vi.fn(),
    listOrSeedMock: vi.fn(),
    createMock: vi.fn(),
    duplicateMock: vi.fn(),
    reorderMock: vi.fn(),
    selectMock: vi.fn(),
    updateMock: vi.fn(),
    deleteMock: vi.fn(),
    syncHookMock: vi.fn(),
}));

vi.mock('@/lib/auth-checks', () => ({ verifySiteAccess: verifySiteAccessMock }));
vi.mock('@/lib/request-security', () => ({ isCrossOriginRequest: isCrossOriginMock }));
vi.mock('@/lib/ev-calendar/job-sync-hook', () => ({ syncEvCalendarAfterJobChange: syncHookMock }));
vi.mock('@/lib/smart-shift-jobs-repo', async () => {
    const actual = await vi.importActual<typeof import('@/lib/smart-shift-jobs-repo')>('@/lib/smart-shift-jobs-repo');
    return {
        ...actual,
        SmartShiftJobsRepo: class {
            listOrSeed = listOrSeedMock;
            create = createMock;
            duplicate = duplicateMock;
            reorder = reorderMock;
            select = selectMock;
            update = updateMock;
            delete = deleteMock;
        },
    };
});

import { GET, PATCH, POST } from './route';
import { DELETE as DELETE_JOB, PATCH as PATCH_JOB } from './[jobId]/route';

describe('site jobs API routes', () => {
    beforeEach(() => {
        vi.clearAllMocks();
        verifySiteAccessMock.mockResolvedValue(true);
        isCrossOriginMock.mockReturnValue(false);
        listOrSeedMock.mockResolvedValue([]);
        syncHookMock.mockResolvedValue(undefined);
    });

    it('returns 401 when unauthorized on GET/POST/PATCH/DELETE', async () => {
        verifySiteAccessMock.mockResolvedValue(false);
        const getRes = await GET(new NextRequest('https://example.test/api/site/s1/jobs'), {
            params: Promise.resolve({ id: 's1' }),
        });
        expect(getRes.status).toBe(401);

        const postRes = await POST(
            new NextRequest('https://example.test/api/site/s1/jobs', {
                method: 'POST',
                headers: { 'content-type': 'application/json' },
                body: JSON.stringify({ name: 'Test', kind: 'custom', energyKwh: 2, durationHours: 1 }),
            }),
            { params: Promise.resolve({ id: 's1' }) },
        );
        expect(postRes.status).toBe(401);

        const delRes = await DELETE_JOB(
            new NextRequest('https://example.test/api/site/s1/jobs/j1', { method: 'DELETE' }),
            { params: Promise.resolve({ id: 's1', jobId: 'j1' }) },
        );
        expect(delRes.status).toBe(401);
    });

    it('rejects cross-origin mutations with 403 and non-JSON POST/PATCH with 415', async () => {
        isCrossOriginMock.mockReturnValue(true);
        const csrfRes = await POST(
            new NextRequest('https://example.test/api/site/s1/jobs', {
                method: 'POST',
                headers: { 'content-type': 'application/json' },
                body: '{}',
            }),
            { params: Promise.resolve({ id: 's1' }) },
        );
        expect(csrfRes.status).toBe(403);

        isCrossOriginMock.mockReturnValue(false);
        const ctRes = await PATCH(
            new NextRequest('https://example.test/api/site/s1/jobs', {
                method: 'PATCH',
                headers: { 'content-type': 'text/plain' },
                body: 'hello',
            }),
            { params: Promise.resolve({ id: 's1' }) },
        );
        expect(ctRes.status).toBe(415);

        const ctJobRes = await PATCH_JOB(
            new NextRequest('https://example.test/api/site/s1/jobs/j1', {
                method: 'PATCH',
                headers: { 'content-type': 'text/plain' },
                body: 'hello',
            }),
            { params: Promise.resolve({ id: 's1', jobId: 'j1' }) },
        );
        expect(ctJobRes.status).toBe(415);
    });

    it('routes create, duplicate, reorder, select, update, and delete', async () => {
        createMock.mockResolvedValue({ id: 'j1' });
        duplicateMock.mockResolvedValue([{ id: 'j1' }, { id: 'j2' }]);
        reorderMock.mockResolvedValue([{ id: 'j2' }, { id: 'j1' }]);
        selectMock.mockResolvedValue([{ id: 'j2', isSelected: true }]);
        updateMock.mockResolvedValue({ id: 'j1', name: 'Updated' });
        deleteMock.mockResolvedValue([]);

        const createRes = await POST(
            new NextRequest('https://example.test/api/site/s1/jobs', {
                method: 'POST',
                headers: { 'content-type': 'application/json' },
                body: JSON.stringify({ name: 'Pool pump', kind: 'custom', energyKwh: 4, durationHours: 2 }),
            }),
            { params: Promise.resolve({ id: 's1' }) },
        );
        expect(createRes.status).toBe(201);
        expect(createMock).toHaveBeenCalledTimes(1);

        const dupRes = await POST(
            new NextRequest('https://example.test/api/site/s1/jobs', {
                method: 'POST',
                headers: { 'content-type': 'application/json' },
                body: JSON.stringify({ duplicateFromId: 'j1' }),
            }),
            { params: Promise.resolve({ id: 's1' }) },
        );
        expect(dupRes.status).toBe(201);
        expect(duplicateMock).toHaveBeenCalledWith('s1', 'j1');

        const reorderRes = await PATCH(
            new NextRequest('https://example.test/api/site/s1/jobs', {
                method: 'PATCH',
                headers: { 'content-type': 'application/json' },
                body: JSON.stringify({ orderedIds: ['j2', 'j1'] }),
            }),
            { params: Promise.resolve({ id: 's1' }) },
        );
        expect(reorderRes.status).toBe(200);
        expect(reorderMock).toHaveBeenCalledWith('s1', ['j2', 'j1']);

        const patchJobRes = await PATCH_JOB(
            new NextRequest('https://example.test/api/site/s1/jobs/j1', {
                method: 'PATCH',
                headers: { 'content-type': 'application/json' },
                body: JSON.stringify({ name: 'Updated' }),
            }),
            { params: Promise.resolve({ id: 's1', jobId: 'j1' }) },
        );
        expect(patchJobRes.status).toBe(200);
        expect(updateMock).toHaveBeenCalledWith('s1', 'j1', expect.objectContaining({ name: 'Updated' }));

        const delRes = await DELETE_JOB(
            new NextRequest('https://example.test/api/site/s1/jobs/j1', { method: 'DELETE' }),
            { params: Promise.resolve({ id: 's1', jobId: 'j1' }) },
        );
        expect(delRes.status).toBe(200);
        expect(deleteMock).toHaveBeenCalledWith('s1', 'j1');
    });

    it('invokes EV calendar sync hook when patching a car job', async () => {
        const prevCar = {
            id: 'car-1',
            name: 'Model Y',
            kind: 'car',
            energyKwh: 30,
            durationHours: 4,
            carSettings: {
                capacityKwh: 75,
                initialStateOfCharge: 30,
                targetStateOfCharge: 80,
                chargingLevel: 'level2',
            },
        };
        const nextCar = {
            ...prevCar,
            carSettings: { ...prevCar.carSettings, efficiencyMiPerKwh: 3.1 },
        };
        listOrSeedMock.mockResolvedValueOnce([prevCar]).mockResolvedValueOnce([nextCar]);
        updateMock.mockResolvedValue(nextCar);

        const res = await PATCH_JOB(
            new NextRequest('https://example.test/api/site/s1/jobs/car-1', {
                method: 'PATCH',
                headers: { 'content-type': 'application/json' },
                body: JSON.stringify({ carSettings: nextCar.carSettings }),
            }),
            { params: Promise.resolve({ id: 's1', jobId: 'car-1' }) },
        );

        expect(res.status).toBe(200);
        expect(syncHookMock).toHaveBeenCalledWith(expect.objectContaining({
            siteId: 's1',
            previousJob: prevCar,
            updatedJob: nextCar,
        }));
    });
});
