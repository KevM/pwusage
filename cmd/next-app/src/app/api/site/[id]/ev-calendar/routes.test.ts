import { NextRequest } from 'next/server';
import { beforeEach, describe, expect, it, vi } from 'vitest';

const {
    verifySiteAccessMock,
    getCurrentUserMock,
    isCrossOriginMock,
    createSubscriptionMock,
    listSubscriptionsMock,
    updateSubscriptionMock,
    deleteSubscriptionMock,
    hasSubscriptionsMock,
    listIgnoredLocationsMock,
    listTripForecastsMock,
    getSiteContextMock,
    setTripExcludedMock,
    ignoreTripLocationMock,
    removeIgnoredLocationMock,
    pruneFinishedTripsMock,
    syncSiteCalendarsMock,
    getTransientMapStopsMock,
    getForecastMock,
    socRecordMock,
    socDismissMock,
    socSupersedeDriftMock,
    jobsUpdateMock,
    jobsListOrSeedMock,
} = vi.hoisted(() => ({
    verifySiteAccessMock: vi.fn(),
    getCurrentUserMock: vi.fn(),
    isCrossOriginMock: vi.fn(),
    createSubscriptionMock: vi.fn(),
    listSubscriptionsMock: vi.fn(),
    updateSubscriptionMock: vi.fn(),
    deleteSubscriptionMock: vi.fn(),
    hasSubscriptionsMock: vi.fn(),
    listIgnoredLocationsMock: vi.fn(),
    listTripForecastsMock: vi.fn(),
    getSiteContextMock: vi.fn(),
    setTripExcludedMock: vi.fn(),
    ignoreTripLocationMock: vi.fn(),
    removeIgnoredLocationMock: vi.fn(),
    pruneFinishedTripsMock: vi.fn(),
    syncSiteCalendarsMock: vi.fn(),
    getTransientMapStopsMock: vi.fn(),
    getForecastMock: vi.fn(),
    socRecordMock: vi.fn(),
    socDismissMock: vi.fn(),
    socSupersedeDriftMock: vi.fn(),
    jobsUpdateMock: vi.fn(),
    jobsListOrSeedMock: vi.fn(),
}));

vi.mock('@/lib/auth-checks', () => ({
    verifySiteAccess: verifySiteAccessMock,
    getCurrentUser: getCurrentUserMock,
}));
vi.mock('@/lib/request-security', () => ({ isCrossOriginRequest: isCrossOriginMock }));
vi.mock('@/lib/ev-calendar/ev-calendar-repo', async () => {
    const actual = await vi.importActual<typeof import('@/lib/ev-calendar/ev-calendar-repo')>('@/lib/ev-calendar/ev-calendar-repo');
    return {
        ...actual,
        EvCalendarRepo: class {
            createSubscription = createSubscriptionMock;
            listSubscriptions = listSubscriptionsMock;
            updateSubscription = updateSubscriptionMock;
            deleteSubscription = deleteSubscriptionMock;
            pruneFinishedTrips = pruneFinishedTripsMock;
            hasSubscriptions = hasSubscriptionsMock;
            listIgnoredLocations = listIgnoredLocationsMock;
            listTripForecasts = listTripForecastsMock;
            getSiteContext = getSiteContextMock;
            setTripExcluded = setTripExcludedMock;
            ignoreTripLocation = ignoreTripLocationMock;
            removeIgnoredLocation = removeIgnoredLocationMock;
        },
    };
});
vi.mock('@/lib/ev-calendar/calendar-sync-service', async () => {
    const actual = await vi.importActual<typeof import('@/lib/ev-calendar/calendar-sync-service')>('@/lib/ev-calendar/calendar-sync-service');
    return {
        ...actual,
        syncSiteCalendars: syncSiteCalendarsMock,
        getTransientMapStops: getTransientMapStopsMock,
    };
});
vi.mock('@/lib/ev-calendar/ev-calendar-forecast-service', () => ({
    getEvCalendarForecastForSite: getForecastMock,
}));
vi.mock('@/lib/ev-calendar/vehicle-soc-repo', async () => {
    const actual = await vi.importActual<typeof import('@/lib/ev-calendar/vehicle-soc-repo')>('@/lib/ev-calendar/vehicle-soc-repo');
    return {
        ...actual,
        VehicleSocRepo: class {
            record = socRecordMock;
            dismissDetectedCharge = socDismissMock;
            supersedeDriftSnapshotsAfter = socSupersedeDriftMock;
            confirmDetectedChargeAtomically = async (
                siteId: string,
                vehicleJobId: string,
                input: {
                    requestedChargeEndedAt: Date | null;
                    recordedAt: Date;
                    resolveProposal: () => Promise<{ socPct: number; chargeEndedAt: Date } | null>;
                },
            ) => {
                const proposal = await input.resolveProposal();
                if (!proposal) return { claimed: false, snapshot: null, socPct: null };
                const snapshot = await socRecordMock(siteId, vehicleJobId, {
                    socPct: proposal.socPct,
                    source: 'detected_charge',
                    confidence: 'anchored',
                    recordedAt: input.recordedAt,
                });
                if (!snapshot) return { claimed: false, snapshot: null, socPct: null, notFound: true };
                await socSupersedeDriftMock(siteId, vehicleJobId, proposal.chargeEndedAt);
                await socDismissMock(siteId, proposal.chargeEndedAt);
                return { claimed: true, snapshot, socPct: proposal.socPct };
            };
        },
    };
});
vi.mock('@/lib/smart-shift-jobs-repo', async () => {
    const actual = await vi.importActual<typeof import('@/lib/smart-shift-jobs-repo')>('@/lib/smart-shift-jobs-repo');
    return {
        ...actual,
        SmartShiftJobsRepo: class {
            update = jobsUpdateMock;
            listOrSeed = jobsListOrSeedMock;
        },
    };
});

import { GET as GET_SUBS, POST as POST_SUBS } from './subscriptions/route';
import { DELETE as DELETE_SUB, PATCH as PATCH_SUB } from './subscriptions/[subscriptionId]/route';
import { GET as GET_FORECAST } from './forecast/route';
import { GET as GET_TRIPS } from './trips/route';
import { PATCH as PATCH_TRIP } from './trips/[tripId]/route';
import { POST as POST_IGNORED } from './ignored-locations/route';
import { DELETE as DELETE_IGNORED } from './ignored-locations/[ignoredId]/route';
import { POST as POST_SOC } from './soc/route';
import { GET as GET_MAP_STOPS } from './map-stops/route';

describe('ev-calendar site API routes', () => {
    beforeEach(() => {
        vi.clearAllMocks();
        verifySiteAccessMock.mockResolvedValue(true);
        getCurrentUserMock.mockResolvedValue({ id: 'u1' });
        isCrossOriginMock.mockReturnValue(false);
        getSiteContextMock.mockResolvedValue({ timeZone: 'America/Los_Angeles', home: { latitude: 37.77, longitude: -122.41 }, memberEmails: [] });
        listSubscriptionsMock.mockResolvedValue([{
            id: 'sub1', siteId: 's1', label: 'Family', urlHost: 'calendar.example.com',
            taggedOnly: false, maxRoundTripMiles: 300, lastFetchedAt: null, lastParsedAt: null, lastStatus: null,
            createdAt: '2026-12-07T00:00:00Z', updatedAt: '2026-12-07T00:00:00Z',
        }]);
        listIgnoredLocationsMock.mockResolvedValue([]);
        listTripForecastsMock.mockResolvedValue([]);
        hasSubscriptionsMock.mockResolvedValue(true);
        syncSiteCalendarsMock.mockResolvedValue({ status: 'ok', subscriptions: [] });
        getForecastMock.mockResolvedValue({ siteId: 's1', hasCalendars: true, vehicles: [], billSummary: { hasPlannedCharges: false } });
    });

    it('enforces auth and cross-origin protections', async () => {
        verifySiteAccessMock.mockResolvedValue(false);
        const unauth = await GET_SUBS(new NextRequest('https://example.test/api/site/s1/ev-calendar/subscriptions'), {
            params: Promise.resolve({ id: 's1' }),
        });
        expect(unauth.status).toBe(401);

        verifySiteAccessMock.mockResolvedValue(true);
        isCrossOriginMock.mockReturnValue(true);
        const csrf = await POST_SUBS(new NextRequest('https://example.test/api/site/s1/ev-calendar/subscriptions', {
            method: 'POST',
            headers: { 'content-type': 'application/json' },
            body: JSON.stringify({ url: 'https://calendar.example.com/a.ics', label: 'Family' }),
        }), { params: Promise.resolve({ id: 's1' }) });
        expect(csrf.status).toBe(403);
    });

    it('creates, updates, and deletes subscriptions returning masked host only', async () => {
        createSubscriptionMock.mockResolvedValue({
            id: 'sub1', siteId: 's1', label: 'Family', urlHost: 'calendar.example.com',
            taggedOnly: false, maxRoundTripMiles: 300, lastFetchedAt: null, lastParsedAt: null, lastStatus: null,
            createdAt: '2026-12-07T00:00:00Z', updatedAt: '2026-12-07T00:00:00Z',
        });

        const postRes = await POST_SUBS(new NextRequest('https://example.test/api/site/s1/ev-calendar/subscriptions', {
            method: 'POST',
            headers: { 'content-type': 'application/json' },
            body: JSON.stringify({ url: 'https://calendar.example.com/secret-token.ics', label: 'Family' }),
        }), { params: Promise.resolve({ id: 's1' }) });
        expect(postRes.status).toBe(201);
        const postBody = await postRes.json();
        expect(postBody.subscription.urlHost).toBe('calendar.example.com');
        expect(JSON.stringify(postBody)).not.toContain('secret-token');
        expect(syncSiteCalendarsMock).toHaveBeenCalledWith('s1', undefined, { force: true });

        updateSubscriptionMock.mockResolvedValue({
            id: 'sub1', siteId: 's1', label: 'Work', urlHost: 'calendar.example.com',
            taggedOnly: true, maxRoundTripMiles: 200, lastFetchedAt: null, lastParsedAt: null, lastStatus: null,
            createdAt: '2026-12-07T00:00:00Z', updatedAt: '2026-12-07T00:00:00Z',
        });
        const patchRes = await PATCH_SUB(new NextRequest('https://example.test/api/site/s1/ev-calendar/subscriptions/sub1', {
            method: 'PATCH',
            headers: { 'content-type': 'application/json' },
            body: JSON.stringify({ label: 'Work', taggedOnly: true, maxRoundTripMiles: 200 }),
        }), { params: Promise.resolve({ id: 's1', subscriptionId: 'sub1' }) });
        expect(patchRes.status).toBe(200);

        jobsListOrSeedMock.mockResolvedValue([{
            id: 'car1',
            kind: 'car',
            carSettings: { capacityKwh: 60, initialStateOfCharge: 50, targetStateOfCharge: 80, chargingLevel: 'level2' },
        }]);
        deleteSubscriptionMock.mockResolvedValue(true);
        const delRes = await DELETE_SUB(new NextRequest('https://example.test/api/site/s1/ev-calendar/subscriptions/sub1', {
            method: 'DELETE',
        }), { params: Promise.resolve({ id: 's1', subscriptionId: 'sub1' }) });
        expect(delRes.status).toBe(200);
        expect(deleteSubscriptionMock).toHaveBeenCalledWith(
            's1',
            'sub1',
            expect.objectContaining({
                now: expect.any(Date),
                cars: [expect.objectContaining({ jobId: 'car1', capacityKwh: 60 })],
            }),
        );
    });

    it('handles trip exclusion, ignored locations, map stops, forecast, and SoC confirmation', async () => {
        const forecastRes = await GET_FORECAST(new NextRequest('https://example.test/api/site/s1/ev-calendar/forecast'), {
            params: Promise.resolve({ id: 's1' }),
        });
        expect(forecastRes.status).toBe(200);

        const tripsRes = await GET_TRIPS(new NextRequest('https://example.test/api/site/s1/ev-calendar/trips'), {
            params: Promise.resolve({ id: 's1' }),
        });
        expect(tripsRes.status).toBe(200);

        setTripExcludedMock.mockResolvedValue(true);
        const patchTrip = await PATCH_TRIP(new NextRequest('https://example.test/api/site/s1/ev-calendar/trips/12', {
            method: 'PATCH',
            headers: { 'content-type': 'application/json' },
            body: JSON.stringify({ excluded: true }),
        }), { params: Promise.resolve({ id: 's1', tripId: '12' }) });
        expect(patchTrip.status).toBe(200);
        expect(setTripExcludedMock).toHaveBeenCalledWith('s1', 12, true);

        ignoreTripLocationMock.mockResolvedValue({ id: 5, label: 'Office', createdAt: '2026-12-07T00:00:00Z' });
        const ignoreRes = await POST_IGNORED(new NextRequest('https://example.test/api/site/s1/ev-calendar/ignored-locations', {
            method: 'POST',
            headers: { 'content-type': 'application/json' },
            body: JSON.stringify({ tripId: 12, label: 'Office' }),
        }), { params: Promise.resolve({ id: 's1' }) });
        expect(ignoreRes.status).toBe(201);

        removeIgnoredLocationMock.mockResolvedValue(true);
        const unignoreRes = await DELETE_IGNORED(new NextRequest('https://example.test/api/site/s1/ev-calendar/ignored-locations/5', {
            method: 'DELETE',
        }), { params: Promise.resolve({ id: 's1', ignoredId: '5' }) });
        expect(unignoreRes.status).toBe(200);

        socRecordMock.mockResolvedValue({
            id: 1, vehicleJobId: 'car1', socPct: 80, source: 'detected_charge', confidence: 'anchored', recordedAt: '2026-12-07T10:00:00Z',
        });
        jobsUpdateMock.mockResolvedValue({ id: 'car1' });
        jobsListOrSeedMock.mockResolvedValue([{
            id: 'car1',
            kind: 'car',
            carSettings: { capacityKwh: 60, initialStateOfCharge: 50, targetStateOfCharge: 80, chargingLevel: 'level2' },
        }]);
        getForecastMock.mockResolvedValueOnce({
            siteId: 's1',
            hasCalendars: true,
            detectedCharge: {
                vehicleJobId: 'car1',
                vehicleName: 'Car 1',
                addedWallKwh: 20,
                estimatedSocPct: 80,
                chargeEndedAt: '2026-12-07T10:00:00Z',
                candidates: [{ vehicleJobId: 'car1', vehicleName: 'Car 1', estimatedSocPct: 80 }],
            },
        });
        const socRes = await POST_SOC(new NextRequest('https://example.test/api/site/s1/ev-calendar/soc', {
            method: 'POST',
            headers: { 'content-type': 'application/json' },
            body: JSON.stringify({ action: 'confirm_charge', vehicleJobId: 'car1', socPct: 80, chargeEndedAt: '2026-12-07T10:00:00Z' }),
        }), { params: Promise.resolve({ id: 's1' }) });
        expect(socRes.status).toBe(200);
        expect(pruneFinishedTripsMock).toHaveBeenCalledTimes(1);
        expect(socRecordMock).toHaveBeenCalledWith('s1', 'car1', expect.objectContaining({
            socPct: 80, source: 'detected_charge', confidence: 'anchored',
        }));
        expect(socSupersedeDriftMock).toHaveBeenCalledWith('s1', 'car1', new Date('2026-12-07T10:00:00Z'));
        expect(socDismissMock).toHaveBeenCalledWith('s1', new Date('2026-12-07T10:00:00Z'));

        const dismissRes = await POST_SOC(new NextRequest('https://example.test/api/site/s1/ev-calendar/soc', {
            method: 'POST',
            headers: { 'content-type': 'application/json' },
            body: JSON.stringify({ action: 'dismiss_charge', chargeEndedAt: '2026-12-07T10:00:00Z' }),
        }), { params: Promise.resolve({ id: 's1' }) });
        expect(dismissRes.status).toBe(200);
        expect(socDismissMock).toHaveBeenCalledTimes(2);

        getTransientMapStopsMock.mockResolvedValue({ home: { latitude: 37.77, longitude: -122.41 }, stops: [] });
        const stopsRes = await GET_MAP_STOPS(new NextRequest('https://example.test/api/site/s1/ev-calendar/map-stops?date=2026-12-08'), {
            params: Promise.resolve({ id: 's1' }),
        });
        expect(stopsRes.status).toBe(200);
        expect(getTransientMapStopsMock).toHaveBeenCalledWith('s1', '2026-12-08');
    });

    it('revalidates detected-charge confirmations server-side so stale client estimates cannot overwrite driving', async () => {
        jobsListOrSeedMock.mockResolvedValue([{
            id: 'car1',
            kind: 'car',
            carSettings: { capacityKwh: 60, initialStateOfCharge: 50, targetStateOfCharge: 80, chargingLevel: 'level2' },
        }]);
        jobsUpdateMock.mockResolvedValue({ id: 'car1' });
        socRecordMock.mockResolvedValue({
            id: 2, vehicleJobId: 'car1', socPct: 35, source: 'detected_charge', confidence: 'anchored', recordedAt: '2026-12-07T18:00:00Z',
        });
        // Client submits stale 65% from before a trip finished; server recomputes 35% after pruning.
        getForecastMock.mockResolvedValueOnce({
            siteId: 's1',
            hasCalendars: true,
            detectedCharge: {
                vehicleJobId: 'car1',
                vehicleName: 'Car 1',
                addedWallKwh: 10,
                estimatedSocPct: 35,
                chargeEndedAt: '2026-12-07T10:00:00Z',
                candidates: [{ vehicleJobId: 'car1', vehicleName: 'Car 1', estimatedSocPct: 35 }],
            },
        });
        const res = await POST_SOC(new NextRequest('https://example.test/api/site/s1/ev-calendar/soc', {
            method: 'POST',
            headers: { 'content-type': 'application/json' },
            body: JSON.stringify({ action: 'confirm_charge', vehicleJobId: 'car1', socPct: 65, chargeEndedAt: '2026-12-07T10:00:00Z' }),
        }), { params: Promise.resolve({ id: 's1' }) });
        expect(res.status).toBe(200);
        expect(socRecordMock).toHaveBeenCalledWith('s1', 'car1', expect.objectContaining({ socPct: 35 }));
        expect(jobsUpdateMock).toHaveBeenCalledWith('s1', 'car1', { quickEditCarCharge: { current: 35 } });

        // If the prompt is already gone (stale tab), no snapshot is written.
        socRecordMock.mockClear();
        getForecastMock.mockResolvedValueOnce({ siteId: 's1', hasCalendars: true, detectedCharge: null });
        const staleRes = await POST_SOC(new NextRequest('https://example.test/api/site/s1/ev-calendar/soc', {
            method: 'POST',
            headers: { 'content-type': 'application/json' },
            body: JSON.stringify({ action: 'confirm_charge', vehicleJobId: 'car1', socPct: 65, chargeEndedAt: '2026-12-07T10:00:00Z' }),
        }), { params: Promise.resolve({ id: 's1' }) });
        expect(staleRes.status).toBe(200);
        expect(socRecordMock).not.toHaveBeenCalled();
    });

    it('skips full calendar resync when excluding a standalone trip, but resyncs for chained trips', async () => {
        const standaloneTrip = {
            id: 42,
            subscriptionId: 'sub1',
            vehicleJobId: 'car1',
            eventUidHash: 'hash-42',
            date: '2026-12-10',
            startAt: '2026-12-10T15:00:00Z',
            endAt: '2026-12-10T16:00:00Z',
            departAt: '2026-12-10T14:30:00Z',
            returnAt: '2026-12-10T16:30:00Z',
            displayTitle: 'Dinner',
            distanceMiles: 24,
            estimatedWallKwh: 8,
            returnWallKwh: 4,
            chainedFromPrevious: false,
            chainOverride: null,
            excluded: false,
            skipReason: null,
        };
        listTripForecastsMock.mockResolvedValue([standaloneTrip]);
        setTripExcludedMock.mockResolvedValue(true);
        getSiteContextMock.mockResolvedValue({ timeZone: 'America/Chicago', home: null, memberEmails: [] });
        getForecastMock.mockResolvedValue({ siteId: 's1', hasCalendars: true });

        const fastRes = await PATCH_TRIP(new NextRequest('https://example.test/api/site/s1/ev-calendar/trips/42', {
            method: 'PATCH',
            headers: { 'content-type': 'application/json' },
            body: JSON.stringify({ excluded: true }),
        }), { params: Promise.resolve({ id: 's1', tripId: '42' }) });
        expect(fastRes.status).toBe(200);
        expect(syncSiteCalendarsMock).not.toHaveBeenCalled();

        listTripForecastsMock.mockResolvedValue([{ ...standaloneTrip, chainedFromPrevious: true }]);
        const chainedRes = await PATCH_TRIP(new NextRequest('https://example.test/api/site/s1/ev-calendar/trips/42', {
            method: 'PATCH',
            headers: { 'content-type': 'application/json' },
            body: JSON.stringify({ excluded: true }),
        }), { params: Promise.resolve({ id: 's1', tripId: '42' }) });
        expect(chainedRes.status).toBe(200);
        expect(syncSiteCalendarsMock).toHaveBeenCalledWith('s1', undefined, { force: true });
    });
});
