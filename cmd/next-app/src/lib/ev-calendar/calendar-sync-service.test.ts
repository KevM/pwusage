import { describe, expect, it, vi } from 'vitest';
import { Temporal } from '@js-temporal/polyfill';
import type { SiteLoadProfile } from '../smart-shift-jobs';
import { AppleMapsError } from './apple-maps-client';
import { syncCalendarSubscription, type CalendarSyncDeps } from './calendar-sync-service';
import type { CalendarFetchRecord, CalendarSubscriptionForSync, TripForecast } from './ev-calendar-repo';
import { IcsFetchError } from './ics-fetch';
import { METERS_PER_MILE, type PlannedTrip, type TripRouter } from './trip-chainer';

const NOW = Temporal.Instant.from('2026-12-07T18:00:00Z');

const ICS = [
    'BEGIN:VCALENDAR',
    'BEGIN:VEVENT', 'UID:soccer', 'SUMMARY:Soccer #ioniq5', 'LOCATION:Field',
    'DTSTART;TZID=America/Los_Angeles:20261208T160000', 'DTEND;TZID=America/Los_Angeles:20261208T173000',
    'RRULE:FREQ=WEEKLY;BYDAY=TU', 'END:VEVENT',
    'BEGIN:VEVENT', 'UID:standup', 'SUMMARY:Standup', 'LOCATION:https://zoom.us/j/1',
    'DTSTART:20261208T170000Z', 'END:VEVENT',
    'BEGIN:VEVENT', 'UID:groceries', 'SUMMARY:Groceries', 'LOCATION:Market',
    'DTSTART;TZID=America/Los_Angeles:20261209T100000', 'END:VEVENT',
    'END:VCALENDAR',
].join('\r\n');

const SUBSCRIPTION: CalendarSubscriptionForSync = {
    id: 'sub-1', siteId: 's1', label: 'Family', urlHost: 'calendar.example.com', taggedOnly: false,
    maxRoundTripMiles: 300, lastFetchedAt: null, lastParsedAt: null, lastStatus: null,
    createdAt: '2026-12-01T00:00:00.000Z', updatedAt: '2026-12-01T00:00:00.000Z',
    url: 'https://calendar.example.com/secret.ics', etag: '"old"', lastModified: null,
};

const JOBS: SiteLoadProfile[] = [{
    id: 'ioniq', name: 'Ioniq 5', kind: 'car', energyKwh: 30, durationHours: 4, sortOrder: 0, isSelected: true, isLastEv: true,
    carSettings: {
        capacityKwh: 77, initialStateOfCharge: 40, targetStateOfCharge: 80, chargingLevel: 'level2',
        efficiencyMiPerKwh: 3.5, calendarTags: ['ioniq5'], isDefaultCalendarCar: true,
    },
}];

const ROUTER: TripRouter = {
    locate: async location => ({ Field: { latitude: 0, longitude: 5 }, Market: { latitude: 0, longitude: 2 } })[location] ?? null,
    leg: async (from, to) => {
        const miles = Math.abs(to.longitude - from.longitude);
        return { distanceMeters: miles * METERS_PER_MILE, durationSeconds: miles * 120 };
    },
};

function setup(overrides: Partial<CalendarSyncDeps> = {}, subscription: Partial<CalendarSubscriptionForSync> = {}) {
    const records: CalendarFetchRecord[] = [];
    const saved: PlannedTrip[][] = [];
    const fetchIcs = vi.fn<CalendarSyncDeps['fetchIcs']>(async () => ({ status: 'ok', body: ICS, etag: '"new"', lastModified: null }));
    const deps: CalendarSyncDeps = {
        repo: {
            getSubscriptionForSync: async () => ({ ...SUBSCRIPTION, ...subscription }),
            recordFetch: async (_id, record) => { records.push(record); },
            getSiteContext: async () => ({ timeZone: 'America/Los_Angeles', home: { latitude: 0, longitude: 0 } }),
            replaceTripForecasts: async (_site, _sub, trips) => {
                saved.push([...trips]);
                return trips.map((t, id) => ({ id, displayTitle: t.displayTitle, distanceMiles: t.distanceMiles }) as TripForecast);
            },
            excludedTripKeys: async () => new Set(),
            ignoredLocationHashes: async () => new Set(),
        },
        listJobs: async () => JOBS,
        fetchIcs,
        createRouter: () => ROUTER,
        now: () => NOW,
        ...overrides,
    };
    return { deps, records, saved, fetchIcs };
}

describe('syncCalendarSubscription', () => {
    it('turns a calendar into stored trips and records the new validators', async () => {
        const { deps, records, saved, fetchIcs } = setup();
        const result = await syncCalendarSubscription('s1', 'sub-1', deps);
        expect(result.status).toBe('ok');
        // Weekly soccer on Dec 8 and 15 (10 mi round trip each), groceries Dec 9 via the default car.
        expect(saved[0].map(t => [t.localDate, t.displayTitle, t.distanceMiles])).toEqual([
            ['2026-12-08', 'Soccer', 10],
            ['2026-12-09', 'Groceries', 4],
            ['2026-12-15', 'Soccer', 10],
        ]);
        expect(result.stats?.excluded.virtual).toBe(1);
        // First parse of the day: fetched without validators.
        expect(fetchIcs.mock.calls[0][1]).toEqual({});
        expect(records).toEqual([{ status: 'ok', fetchedAt: new Date(NOW.epochMilliseconds), parsedAt: new Date(NOW.epochMilliseconds), etag: '"new"', lastModified: null }]);
    });

    it('uses validators later the same day and stops at 304 without routing', async () => {
        const createRouter = vi.fn(() => ROUTER);
        const { deps, records, saved } = setup(
            { fetchIcs: vi.fn(async () => ({ status: 'not_modified' as const, etag: '"old"', lastModified: null })), createRouter },
            { lastParsedAt: '2026-12-07T16:00:00.000Z' },
        );
        expect((await syncCalendarSubscription('s1', 'sub-1', deps)).status).toBe('not_modified');
        expect(vi.mocked(deps.fetchIcs).mock.calls[0][1]).toEqual({ etag: '"old"', lastModified: null });
        expect(saved).toEqual([]);
        expect(records[0].status).toBe('not_modified');
        expect(records[0].etag).toBeUndefined();
    });

    it('re-reads an unchanged calendar on a new site-local day', async () => {
        const { deps, fetchIcs } = setup({}, { lastParsedAt: '2026-12-07T07:00:00.000Z' }); // Dec 6, 11 PM PST
        await syncCalendarSubscription('s1', 'sub-1', deps);
        expect(fetchIcs.mock.calls[0][1]).toEqual({});
    });

    it.each([
        ['no_home_location', (deps: CalendarSyncDeps) => {
            deps.repo.getSiteContext = async () => ({ timeZone: 'America/Los_Angeles', home: null });
        }],
        ['no_cars', (deps: CalendarSyncDeps) => { deps.listJobs = async () => []; }],
        ['maps_unavailable', (deps: CalendarSyncDeps) => { deps.createRouter = () => null; }],
    ] as const)('records %s without fetching', async (status, adjust) => {
        const { deps, records, fetchIcs } = setup();
        adjust(deps);
        expect((await syncCalendarSubscription('s1', 'sub-1', deps)).status).toBe(status);
        expect(records.map(r => r.status)).toEqual([status]);
        expect(fetchIcs).not.toHaveBeenCalled();
    });

    it('records fetch, content and routing failures as statuses', async () => {
        const blocked = setup({ fetchIcs: async () => { throw new IcsFetchError('blocked_address', 'x'); } });
        expect((await syncCalendarSubscription('s1', 'sub-1', blocked.deps)).status).toBe('blocked_address');

        const html = setup({ fetchIcs: async () => ({ status: 'ok', body: '<html>', etag: null, lastModified: null }) });
        expect((await syncCalendarSubscription('s1', 'sub-1', html.deps)).status).toBe('not_calendar');

        const limited = setup({
            createRouter: () => ({ ...ROUTER, locate: async () => { throw new AppleMapsError('rate_limited', 'x', 429); } }),
        });
        expect((await syncCalendarSubscription('s1', 'sub-1', limited.deps)).status).toBe('maps_rate_limited');
        // Validators are not advanced, so the next run re-reads and retries.
        expect(limited.records[0].etag).toBeUndefined();
        expect(limited.saved).toEqual([]);
    });

    it('reports a missing subscription', async () => {
        const { deps } = setup();
        deps.repo.getSubscriptionForSync = async () => null;
        expect(await syncCalendarSubscription('s1', 'nope', deps)).toEqual({ status: 'not_found' });
    });
});
