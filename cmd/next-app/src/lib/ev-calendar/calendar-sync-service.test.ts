import { describe, expect, it, vi } from 'vitest';
import { Temporal } from '@js-temporal/polyfill';
import type { SiteLoadProfile } from '../smart-shift-jobs';
import { AppleMapsError } from './apple-maps-client';
import { syncSiteCalendars, type CalendarSyncDeps } from './calendar-sync-service';
import {
    computeFinishedDriveDeductions,
    mergeFinishedTripsForDeduction,
    type CalendarFetchRecord,
    type CalendarSubscriptionForSync,
    type TripForecast,
} from './ev-calendar-repo';
import { IcsFetchError, type IcsFetchResult } from './ics-fetch';
import { METERS_PER_MILE, type PlannedTrip, type TripRouter } from './trip-chainer';

const NOW = Temporal.Instant.from('2026-12-07T18:00:00Z');

const FAMILY_ICS = [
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

// Dec 8, an hour after soccer ends, one mile further out.
const WORK_ICS = [
    'BEGIN:VCALENDAR',
    'BEGIN:VEVENT', 'UID:dinner', 'SUMMARY:Team dinner', 'LOCATION:Diner',
    'DTSTART;TZID=America/Los_Angeles:20261208T183000', 'DTEND;TZID=America/Los_Angeles:20261208T200000', 'END:VEVENT',
    'END:VCALENDAR',
].join('\r\n');

function subscription(id: string, overrides: Partial<CalendarSubscriptionForSync> = {}): CalendarSubscriptionForSync {
    return {
        id, siteId: 's1', label: id, urlHost: 'calendar.example.com', taggedOnly: false,
        maxRoundTripMiles: 300, lastFetchedAt: null, lastParsedAt: null, lastStatus: null,
        createdAt: '2026-12-01T00:00:00.000Z', updatedAt: '2026-12-01T00:00:00.000Z',
        url: `https://calendar.example.com/${id}.ics`, etag: '"old"', lastModified: null, createdByEmail: null,
        ...overrides,
    };
}

const JOBS: SiteLoadProfile[] = [{
    id: 'ioniq', name: 'Ioniq 5', kind: 'car', energyKwh: 30, durationHours: 4, sortOrder: 0, isSelected: true, isLastEv: true,
    carSettings: {
        capacityKwh: 77, initialStateOfCharge: 40, targetStateOfCharge: 80, chargingLevel: 'level2',
        efficiencyMiPerKwh: 3.5, calendarTags: ['ioniq5'], isDefaultCalendarCar: true,
    },
}];

// Places on one road east of home, `longitude` miles out.
const PLACES: Record<string, { latitude: number; longitude: number }> = {
    Field: { latitude: 0, longitude: 10 }, Diner: { latitude: 0, longitude: 11 }, Market: { latitude: 0, longitude: 2 },
};
const ROUTER: TripRouter = {
    locate: async location => PLACES[location] ?? null,
    leg: async (from, to) => {
        const miles = Math.abs(to.longitude - from.longitude);
        return { distanceMeters: miles * METERS_PER_MILE, durationSeconds: miles * 120 };
    },
};

const ok = (body: string): IcsFetchResult => ({ status: 'ok', body, etag: '"new"', lastModified: null });
const notModified: IcsFetchResult = { status: 'not_modified', etag: '"old"', lastModified: null };

function setup(
    subscriptions: CalendarSubscriptionForSync[],
    respond: (url: string, validators: boolean) => IcsFetchResult | Promise<IcsFetchResult>,
    overrides: Partial<CalendarSyncDeps> = {},
) {
    const records: Array<{ id: string } & CalendarFetchRecord> = [];
    const saved = new Map<string, PlannedTrip[] | null>();
    const fetchIcs = vi.fn<CalendarSyncDeps['fetchIcs']>(async (url, options) =>
        respond(String(url), options?.etag !== undefined || options?.lastModified !== undefined));
    const deps: CalendarSyncDeps = {
        repo: {
            listSubscriptionsForSync: async () => subscriptions,
            recordFetch: async (id, record) => { records.push({ id, ...record }); },
            getSiteContext: async () => ({ timeZone: 'America/Los_Angeles', home: { latitude: 0, longitude: 0 }, memberEmails: [] }),
            forecastBasis: async () => ({ excludedKeys: new Set(), ignoredLocationHashes: new Set(), calendars: '' }),
            replaceSiteTripForecasts: async (_site, _basis, forecasts) => {
                const stored = new Map<string, TripForecast[]>();
                for (const { subscriptionId, trips, fetch } of forecasts) {
                    if (fetch) records.push({ id: subscriptionId, ...fetch });
                    saved.set(subscriptionId, trips === null ? null : [...trips]);
                    stored.set(subscriptionId, (trips ?? []).map((t, id) => ({ id, displayTitle: t.displayTitle, distanceMiles: t.distanceMiles }) as TripForecast));
                }
                return stored;
            },
        },
        listJobs: async () => JOBS,
        fetchIcs,
        createRouter: () => ROUTER,
        now: () => NOW,
        ...overrides,
    };
    return { deps, records, saved, fetchIcs };
}

const tripsOf = (trips: PlannedTrip[] | null | undefined) => (trips ?? []).map(t => [t.localDate, t.displayTitle, t.distanceMiles, t.chainedFromPrevious]);

describe('syncSiteCalendars', () => {
    it('turns a calendar into stored trips and records the new validators', async () => {
        const { deps, records, saved, fetchIcs } = setup([subscription('family')], () => ok(FAMILY_ICS));
        const result = await syncSiteCalendars('s1', deps);
        expect(result.status).toBe('ok');
        // Weekly soccer on Dec 8 and 15 (20 mi round trip each), groceries Dec 9 via the default car.
        expect(tripsOf(saved.get('family'))).toEqual([
            ['2026-12-08', 'Soccer', 20, false],
            ['2026-12-09', 'Groceries', 4, false],
            ['2026-12-15', 'Soccer', 20, false],
        ]);
        expect(result.subscriptions[0].stats?.excluded.virtual).toBe(1);
        // First parse of the day: fetched without validators.
        expect(fetchIcs.mock.calls[0][1]).toEqual({});
        expect(records).toEqual([{
            id: 'family', status: 'ok', fetchedAt: new Date(NOW.epochMilliseconds), parsedAt: new Date(NOW.epochMilliseconds),
            etag: '"new"', lastModified: null,
        }]);
    });

    it("chains one car's day across calendars instead of driving home between them", async () => {
        const { deps, saved } = setup(
            [subscription('family'), subscription('work', { maxRoundTripMiles: 100 })],
            url => ok(url.includes('work') ? WORK_ICS : FAMILY_ICS),
        );
        expect((await syncSiteCalendars('s1', deps)).status).toBe('ok');
        // Home→Field 10; Field→Diner 1 and home 11: 22 miles, not 20 + 22.
        expect(tripsOf(saved.get('family'))?.[0]).toEqual(['2026-12-08', 'Soccer', 10, false]);
        expect(tripsOf(saved.get('work'))).toEqual([['2026-12-08', 'Team dinner', 12, true]]);
    });

    it('re-reads an unchanged calendar when another one changed, so the day is chained with both', async () => {
        const parsedToday = '2026-12-07T16:00:00.000Z';
        const { deps, saved, fetchIcs, records } = setup(
            [subscription('family', { lastParsedAt: parsedToday }), subscription('work', { lastParsedAt: parsedToday })],
            (url, validators) => (url.includes('work') ? ok(WORK_ICS) : validators ? notModified : ok(FAMILY_ICS)),
        );
        expect((await syncSiteCalendars('s1', deps)).status).toBe('ok');
        const familyCalls = fetchIcs.mock.calls.filter(([url]) => String(url).includes('family')).map(([, options]) => options);
        expect(familyCalls).toEqual([{ etag: '"old"', lastModified: null }, {}]);
        expect(tripsOf(saved.get('work'))).toEqual([['2026-12-08', 'Team dinner', 12, true]]);
        expect(records.map(r => [r.id, r.status])).toEqual([['family', 'ok'], ['work', 'ok']]);
    });

    it('uses validators later the same day and stops when every calendar is unchanged', async () => {
        const createRouter = vi.fn(() => ROUTER);
        const parsedToday = '2026-12-07T16:00:00.000Z';
        const { deps, records, saved } = setup(
            [subscription('family', { lastParsedAt: parsedToday })],
            () => notModified,
            { createRouter },
        );
        expect((await syncSiteCalendars('s1', deps)).status).toBe('not_modified');
        expect(vi.mocked(deps.fetchIcs).mock.calls[0][1]).toEqual({ etag: '"old"', lastModified: null });
        expect(saved.size).toBe(0);
        expect(records[0].status).toBe('not_modified');
        expect(records[0].etag).toBeUndefined();
    });

    it('re-reads an unchanged calendar on a new site-local day', async () => {
        const { deps, fetchIcs } = setup([subscription('family', { lastParsedAt: '2026-12-07T07:00:00.000Z' })], () => ok(FAMILY_ICS)); // Dec 6, 11 PM PST
        await syncSiteCalendars('s1', deps);
        expect(fetchIcs.mock.calls[0][1]).toEqual({});
    });

    it('reports a site with no calendars', async () => {
        const { deps, fetchIcs } = setup([], () => ok(FAMILY_ICS));
        expect(await syncSiteCalendars('s1', deps)).toEqual({ status: 'no_subscriptions', subscriptions: [] });
        expect(fetchIcs).not.toHaveBeenCalled();
    });

    it.each([
        ['no_home_location', (deps: CalendarSyncDeps) => {
            deps.repo.getSiteContext = async () => ({ timeZone: 'America/Los_Angeles', home: null, memberEmails: [] });
        }],
        ['no_cars', (deps: CalendarSyncDeps) => { deps.listJobs = async () => []; }],
        ['maps_unavailable', (deps: CalendarSyncDeps) => { deps.createRouter = () => null; }],
    ] as const)('records %s on every calendar without fetching', async (status, adjust) => {
        const { deps, records, fetchIcs } = setup([subscription('family'), subscription('work')], () => ok(FAMILY_ICS));
        adjust(deps);
        expect((await syncSiteCalendars('s1', deps)).status).toBe(status);
        expect(records.map(r => [r.id, r.status])).toEqual([['family', status], ['work', status]]);
        expect(fetchIcs).not.toHaveBeenCalled();
    });

    it('plans the calendars that loaded and records the failures on the rest', async () => {
        const { deps, records, saved } = setup(
            [subscription('family'), subscription('work'), subscription('broken')],
            url => {
                if (url.includes('work')) throw new IcsFetchError('blocked_address', 'x');
                if (url.includes('broken')) return ok('<html>');
                return ok(FAMILY_ICS);
            },
        );
        const result = await syncSiteCalendars('s1', deps);
        expect(result.status).toBe('ok');
        expect(result.subscriptions.map(s => [s.subscriptionId, s.status])).toEqual([
            ['family', 'ok'], ['work', 'blocked_address'], ['broken', 'not_calendar'],
        ]);
        // Not read today, so their planned trips are from an older window: cleared (exclusions kept), not mixed in.
        expect([...saved.keys()]).toEqual(['family', 'work', 'broken']);
        expect(saved.get('work')).toBeNull();
        expect(saved.get('broken')).toBeNull();
        expect(records.map(r => [r.id, r.status])).toEqual([['family', 'ok'], ['work', 'blocked_address'], ['broken', 'not_calendar']]);
    });

    it('keeps the whole previous forecast when a calendar read today fails while another changed', async () => {
        const parsedToday = '2026-12-07T16:00:00.000Z';
        const { deps, records, saved } = setup(
            [subscription('family', { lastParsedAt: parsedToday }), subscription('work', { lastParsedAt: parsedToday })],
            url => {
                if (url.includes('work')) throw new IcsFetchError('timeout', 'x');
                return ok(FAMILY_ICS);
            },
        );
        const result = await syncSiteCalendars('s1', deps);
        expect(result.status).toBe('fetch_failed');
        expect(result.subscriptions.map(s => [s.subscriptionId, s.status])).toEqual([
            ['family', 'waiting_for_other_calendar'], ['work', 'timeout'],
        ]);
        // Nothing replaced, and no validators advanced, so the next run re-reads and re-plans both.
        expect(saved.size).toBe(0);
        expect(records.every(r => r.etag === undefined && r.parsedAt === undefined)).toBe(true);
    });

    it('reports fetch_failed when no calendar loaded', async () => {
        const { deps } = setup([subscription('work')], () => { throw new IcsFetchError('timeout', 'x'); });
        expect((await syncSiteCalendars('s1', deps)).status).toBe('fetch_failed');
    });

    it('keeps validators on a routing failure so the next run retries', async () => {
        const { deps, records, saved } = setup([subscription('family')], () => ok(FAMILY_ICS), {
            createRouter: () => ({ ...ROUTER, locate: async () => { throw new AppleMapsError('rate_limited', 'x', 429); } }),
        });
        expect((await syncSiteCalendars('s1', deps)).status).toBe('maps_rate_limited');
        expect(records[0]).toMatchObject({ id: 'family', status: 'maps_rate_limited' });
        expect(records[0].etag).toBeUndefined();
        expect(saved.size).toBe(0);
    });

    it('re-plans when the user excludes a trip mid-sync, so no trip is routed through it', async () => {
        const { deps, saved } = setup(
            [subscription('family'), subscription('work')],
            url => ok(url.includes('work') ? WORK_ICS : FAMILY_ICS),
        );
        const createRouter = vi.fn(() => ROUTER);
        deps.createRouter = createRouter;
        let soccerKey = '';
        let attempts = 0;
        deps.repo.forecastBasis = async () => ({ excludedKeys: new Set(attempts > 0 ? [soccerKey] : []), ignoredLocationHashes: new Set(), calendars: '' });
        const replace = deps.repo.replaceSiteTripForecasts;
        deps.repo.replaceSiteTripForecasts = async (site, basis, forecasts) => {
            attempts += 1;
            if (attempts === 1) {
                // The user excluded Dec 8 soccer after the plan read its basis: refuse the stale plan.
                soccerKey = forecasts.flatMap(f => f.trips ?? []).filter(t => t.displayTitle === 'Soccer')
                    .map(t => `${t.eventUidHash}:${t.vehicleJobId}`)[0];
                return null;
            }
            return replace(site, basis, forecasts);
        };
        expect((await syncSiteCalendars('s1', deps)).status).toBe('ok');
        expect(attempts).toBe(2);
        // Soccer excluded, so dinner is a plain round trip: 11 out and 11 back.
        expect(tripsOf(saved.get('family'))?.[0]).toEqual(['2026-12-08', 'Soccer', null, false]);
        expect(tripsOf(saved.get('work'))).toEqual([['2026-12-08', 'Team dinner', 22, false]]);
        // One router (and its in-memory Maps cache) serves every attempt.
        expect(createRouter).toHaveBeenCalledTimes(1);
    });

    it('gives up after repeated mid-sync edits without storing or advancing validators', async () => {
        const { deps, records, saved } = setup([subscription('family')], () => ok(FAMILY_ICS));
        deps.repo.replaceSiteTripForecasts = async () => null;
        expect((await syncSiteCalendars('s1', deps)).status).toBe('conflict');
        expect(saved.size).toBe(0);
        expect(records).toEqual([{ id: 'family', status: 'conflict', fetchedAt: new Date(NOW.epochMilliseconds) }]);
    });

    it('plans with the calendar settings it read, and stops if they change mid-sync', async () => {
        const { deps, records, saved } = setup([subscription('family')], () => ok(FAMILY_ICS));
        const calls: string[] = [];
        let revision = 'family:v1';
        deps.repo.forecastBasis = async () => {
            calls.push('basis');
            return { excludedKeys: new Set(), ignoredLocationHashes: new Set(), calendars: revision };
        };
        const list = deps.repo.listSubscriptionsForSync;
        deps.repo.listSubscriptionsForSync = async site => { calls.push('list'); return list(site); };
        const replace = vi.fn(deps.repo.replaceSiteTripForecasts);
        deps.repo.replaceSiteTripForecasts = replace;
        // The calendar's driving limit changes while its feed is being fetched.
        deps.fetchIcs = async () => { revision = 'family:v2'; return ok(FAMILY_ICS); };

        expect((await syncSiteCalendars('s1', deps)).status).toBe('conflict');
        // The revision is read before the settings, so it can only be older than them, never newer.
        expect(calls.slice(0, 2)).toEqual(['basis', 'list']);
        expect(replace).not.toHaveBeenCalled();
        expect(saved.size).toBe(0);
        expect(records.map(r => [r.id, r.status, r.parsedAt])).toEqual([['family', 'conflict', undefined]]);
    });

    it('checks the stored plan against the settings snapshot it planned with', async () => {
        const { deps } = setup([subscription('family')], () => ok(FAMILY_ICS));
        let revision = 'family:v1';
        deps.repo.forecastBasis = async () => ({ excludedKeys: new Set(), ignoredLocationHashes: new Set(), calendars: revision });
        const replace = deps.repo.replaceSiteTripForecasts;
        const bases: string[] = [];
        deps.repo.replaceSiteTripForecasts = async (site, basis, forecasts) => {
            bases.push(basis.calendars);
            revision = 'family:v2'; // edited after planning; the repo compares against what we pass
            return replace(site, basis, forecasts);
        };
        expect((await syncSiteCalendars('s1', deps)).status).toBe('ok');
        expect(bases).toEqual(['family:v1']);
    });

    it('drops events the calendar owner declined even when other attendees accepted', async () => {
        const DECLINED_ICS = [
            'BEGIN:VCALENDAR',
            'BEGIN:VEVENT', 'UID:shared-mtg', 'SUMMARY:Offsite', 'LOCATION:Field',
            'DTSTART;TZID=America/Los_Angeles:20261208T100000', 'DTEND;TZID=America/Los_Angeles:20261208T110000',
            'ATTENDEE;PARTSTAT=DECLINED:mailto:owner@example.com',
            'ATTENDEE;PARTSTAT=ACCEPTED:mailto:coworker@example.com',
            'END:VEVENT',
            'END:VCALENDAR',
        ].join('\r\n');

        const { deps, saved } = setup(
            [subscription('family', { createdByEmail: 'owner@example.com' })],
            () => ok(DECLINED_ICS),
        );
        const result = await syncSiteCalendars('s1', deps);
        expect(result.status).toBe('ok');
        expect(result.subscriptions[0].stats?.excluded.declined).toBe(1);
        expect(saved.get('family')).toEqual([]);
    });

    it('prunes finished trips even when every calendar returns 304 Not Modified', async () => {
        const parsedToday = '2026-12-07T16:00:00.000Z';
        const pruneFinishedTrips = vi.fn().mockResolvedValue(1);
        const { deps } = setup(
            [subscription('family', { lastParsedAt: parsedToday })],
            () => notModified,
        );
        deps.repo.pruneFinishedTrips = pruneFinishedTrips;

        const result = await syncSiteCalendars('s1', deps);
        expect(result.status).toBe('not_modified');
        expect(pruneFinishedTrips).toHaveBeenCalledTimes(1);
    });

    it('prunes finished cached trips even when calendar fetching fails', async () => {
        const pruneFinishedTrips = vi.fn().mockResolvedValue(1);
        const { deps } = setup(
            [subscription('family')],
            () => {
                throw new IcsFetchError('network', 'upstream timeout');
            },
        );
        deps.repo.pruneFinishedTrips = pruneFinishedTrips;

        const result = await syncSiteCalendars('s1', deps);
        expect(result.status).toBe('fetch_failed');
        expect(pruneFinishedTrips).toHaveBeenCalledTimes(1);
    });

    it('advances the SoC watermark when pruning an excluded finished trip with zero baseline mileage', () => {
        const now = new Date('2026-12-07T18:00:00Z');
        const deductions = computeFinishedDriveDeductions({
            cars: [{
                jobId: 'car-1',
                capacityKwh: 60,
                initialStateOfCharge: 80,
                driving: {
                    efficiencyMiPerKwh: 3,
                    chargingEfficiency: 0.9,
                    comfortFloorPct: 20,
                    dailyBaselineMiles: 0,
                    calendarTags: [],
                    isDefaultCalendarCar: true,
                },
            }],
            latestSnapshots: new Map([
                ['car-1', {
                    id: 1,
                    vehicleJobId: 'car-1',
                    socPct: 80,
                    source: 'manual',
                    confidence: 'anchored',
                    recordedAt: '2026-12-07T08:00:00Z',
                }],
            ]),
            finishedTrips: [{
                eventUidHash: 'excluded-trip',
                vehicleJobId: 'car-1',
                endAt: new Date('2026-12-07T12:00:00Z'),
                estimatedWallKwh: 20,
                excluded: true,
                skipReason: null,
            }],
            earliestSubscriptionCreatedAt: new Date('2026-12-01T00:00:00Z'),
            now,
        });

        expect(deductions).toEqual([{
            vehicleJobId: 'car-1',
            socPct: 80,
            unclampedSocPct: 80,
            recordedAt: now,
        }]);
    });

    it('deducts only the return leg when the car was anchored mid-trip', () => {
        const now = new Date('2026-12-07T18:00:00Z');
        const deductions = computeFinishedDriveDeductions({
            cars: [{
                jobId: 'car-1',
                capacityKwh: 60,
                initialStateOfCharge: 50,
                driving: {
                    efficiencyMiPerKwh: 3,
                    chargingEfficiency: 0.9,
                    comfortFloorPct: 20,
                    dailyBaselineMiles: 0,
                    calendarTags: [],
                    isDefaultCalendarCar: true,
                },
            }],
            latestSnapshots: new Map([
                ['car-1', {
                    id: 1,
                    vehicleJobId: 'car-1',
                    socPct: 50,
                    source: 'manual',
                    confidence: 'anchored',
                    recordedAt: '2026-12-07T12:00:00Z', // anchored at destination mid-event
                }],
            ]),
            finishedTrips: [{
                eventUidHash: 'round-trip',
                vehicleJobId: 'car-1',
                startAt: new Date('2026-12-07T10:00:00Z'),
                endAt: new Date('2026-12-07T14:00:00Z'),
                estimatedWallKwh: 20,
                excluded: false,
                skipReason: null,
            }],
            earliestSubscriptionCreatedAt: new Date('2026-12-01T00:00:00Z'),
            now,
        });

        // 50% - (10 wall kWh * 0.9 / 60 kWh * 100 = 15%) = 35%
        expect(deductions).toEqual([{
            vehicleJobId: 'car-1',
            socPct: 35,
            unclampedSocPct: 35,
            recordedAt: now,
        }]);
    });

    it('keeps full trip deduction when only an automatic estimated_drift snapshot was written mid-trip', () => {
        const now = new Date('2026-12-07T18:00:00Z');
        const deductions = computeFinishedDriveDeductions({
            cars: [{
                jobId: 'car-1',
                capacityKwh: 60,
                initialStateOfCharge: 80,
                driving: {
                    efficiencyMiPerKwh: 3,
                    chargingEfficiency: 0.9,
                    comfortFloorPct: 20,
                    dailyBaselineMiles: 0,
                    calendarTags: [],
                    isDefaultCalendarCar: true,
                },
            }],
            latestSnapshots: new Map([
                ['car-1', {
                    id: 2,
                    vehicleJobId: 'car-1',
                    socPct: 75,
                    source: 'estimated_drift',
                    confidence: 'estimated',
                    recordedAt: '2026-12-07T12:00:00Z', // automatic mid-trip drift snapshot
                }],
            ]),
            finishedTrips: [{
                eventUidHash: 'round-trip',
                vehicleJobId: 'car-1',
                startAt: new Date('2026-12-07T08:00:00Z'),
                endAt: new Date('2026-12-07T17:00:00Z'),
                estimatedWallKwh: 20,
                excluded: false,
                skipReason: null,
            }],
            earliestSubscriptionCreatedAt: new Date('2026-12-01T00:00:00Z'),
            now,
        });

        // Full 20 wall kWh * 0.9 = 18 kWh = 30% drop -> 75% - 30% = 45%
        expect(deductions).toEqual([{
            vehicleJobId: 'car-1',
            socPct: 45,
            unclampedSocPct: 45,
            recordedAt: now,
        }]);
    });

    it('preserves a mid-trip manual correction across an intervening baseline-drift snapshot', () => {
        const now = new Date('2026-12-07T18:00:00Z');
        const deductions = computeFinishedDriveDeductions({
            cars: [{
                jobId: 'car-1',
                capacityKwh: 60,
                initialStateOfCharge: 50,
                driving: {
                    efficiencyMiPerKwh: 3,
                    chargingEfficiency: 0.9,
                    comfortFloorPct: 20,
                    dailyBaselineMiles: 30, // 10 kWh/day = 16.67%/day
                    calendarTags: [],
                    isDefaultCalendarCar: true,
                },
            }],
            latestSnapshots: new Map([
                ['car-1', {
                    id: 3,
                    vehicleJobId: 'car-1',
                    socPct: 49.31, // after 1h baseline drift from noon 50%
                    source: 'estimated_drift',
                    confidence: 'estimated',
                    recordedAt: '2026-12-07T13:00:00Z',
                }],
            ]),
            latestConfirmedAnchors: new Map([
                ['car-1', {
                    id: 2,
                    vehicleJobId: 'car-1',
                    socPct: 50,
                    source: 'manual',
                    confidence: 'anchored',
                    recordedAt: '2026-12-07T12:00:00Z', // mid-trip manual correction
                }],
            ]),
            finishedTrips: [{
                eventUidHash: 'round-trip',
                vehicleJobId: 'car-1',
                startAt: new Date('2026-12-07T08:00:00Z'),
                endAt: new Date('2026-12-07T17:00:00Z'),
                estimatedWallKwh: 20,
                excluded: false,
                skipReason: null,
            }],
            earliestSubscriptionCreatedAt: new Date('2026-12-01T00:00:00Z'),
            now,
        });

        // 49.31% - 15% (half trip) - 3.47% (5h baseline drift) = 30.84% (not 15.84%)
        expect(deductions[0].socPct).toBeCloseTo(30.84, 1);
    });

    it('keeps full trip deduction when a detected_charge confirmation is recorded mid-trip', () => {
        // 60 kWh car at 50%, 10 wall-kWh home charge confirmed at noon (+15% -> 65%) during an
        // 08:00-17:00 trip consuming 20 wall-kWh: detected_charge does not include outbound driving,
        // so full 30% trip deduction applies -> 65% - 30% = 35% (not 50%).
        const now = new Date('2026-12-07T18:00:00Z');
        const detectedConfirm = {
            id: 2,
            vehicleJobId: 'car-1',
            socPct: 65,
            source: 'detected_charge' as const,
            confidence: 'anchored' as const,
            recordedAt: '2026-12-07T12:00:00Z',
        };
        const deductions = computeFinishedDriveDeductions({
            cars: [{
                jobId: 'car-1',
                capacityKwh: 60,
                initialStateOfCharge: 50,
                driving: {
                    efficiencyMiPerKwh: 3,
                    chargingEfficiency: 0.9,
                    calendarTags: [],
                    isDefaultCalendarCar: true,
                    comfortFloorPct: 20,
                    dailyBaselineMiles: 0,
                },
            }],
            latestSnapshots: new Map([['car-1', detectedConfirm]]),
            latestConfirmedAnchors: new Map([['car-1', detectedConfirm]]),
            finishedTrips: [{
                eventUidHash: 'trip-1',
                vehicleJobId: 'car-1',
                startAt: new Date('2026-12-07T08:00:00Z'),
                endAt: new Date('2026-12-07T17:00:00Z'),
                estimatedWallKwh: 20,
                excluded: false,
                skipReason: null,
            }],
            earliestSubscriptionCreatedAt: new Date('2026-12-06T00:00:00Z'),
            now,
        });

        expect(deductions).toEqual([{
            vehicleJobId: 'car-1',
            socPct: 35,
            unclampedSocPct: 35,
            recordedAt: now,
        }]);
    });

    it('deducts zero remaining energy for a non-final chained stop anchored mid-stop', () => {
        // 60 kWh car manually anchored at 50% at 09:30 during a 09:00-10:00 non-final chained stop
        // with 10 wall-kWh inbound driving and returnWallKwh = 0: no further driving occurs for this stop.
        const now = new Date('2026-12-07T10:01:00Z');
        const manualAnchor = {
            id: 3,
            vehicleJobId: 'car-1',
            socPct: 50,
            source: 'manual' as const,
            confidence: 'anchored' as const,
            recordedAt: '2026-12-07T09:30:00Z',
        };
        const deductions = computeFinishedDriveDeductions({
            cars: [{
                jobId: 'car-1',
                capacityKwh: 60,
                initialStateOfCharge: 50,
                driving: {
                    efficiencyMiPerKwh: 3,
                    chargingEfficiency: 0.9,
                    calendarTags: [],
                    isDefaultCalendarCar: true,
                    comfortFloorPct: 20,
                    dailyBaselineMiles: 0,
                },
            }],
            latestSnapshots: new Map([['car-1', manualAnchor]]),
            latestConfirmedAnchors: new Map([['car-1', manualAnchor]]),
            finishedTrips: [{
                eventUidHash: 'trip-chain-1',
                vehicleJobId: 'car-1',
                startAt: new Date('2026-12-07T09:00:00Z'),
                endAt: new Date('2026-12-07T10:00:00Z'),
                estimatedWallKwh: 10,
                returnWallKwh: 0,
                excluded: false,
                skipReason: null,
            }],
            earliestSubscriptionCreatedAt: new Date('2026-12-06T00:00:00Z'),
            now,
        });

        expect(deductions).toEqual([{
            vehicleJobId: 'car-1',
            socPct: 50,
            unclampedSocPct: 50,
            recordedAt: now,
        }]);
    });

    it('preserves cached vehicle attribution for completed trips when default car or tags change', () => {
        // Two 60 kWh cars at 80%; a 20 wall-kWh trip was cached under car-a, then default switched to car-b.
        // Only car-a should be deducted (to 50%); car-b must not also be deducted for the same completed event.
        const now = new Date('2026-12-07T18:00:00Z');
        const finishedTrips = mergeFinishedTripsForDeduction(
            [{
                eventUidHash: 'event-1',
                vehicleJobId: 'car-a',
                startAt: new Date('2026-12-07T09:00:00Z'),
                endAt: new Date('2026-12-07T10:00:00Z'),
                estimatedWallKwh: 20,
                excluded: false,
                skipReason: null,
            }],
            [{
                eventUidHash: 'event-1',
                vehicleJobId: 'car-b',
                startAt: new Date('2026-12-07T09:00:00Z'),
                endAt: new Date('2026-12-07T10:00:00Z'),
                estimatedWallKwh: 20,
                excluded: false,
                skipReason: null,
            }],
        );
        const driving = {
            efficiencyMiPerKwh: 3,
            chargingEfficiency: 0.9,
            calendarTags: [],
            isDefaultCalendarCar: false,
            comfortFloorPct: 20,
            dailyBaselineMiles: 0,
        };
        const deductions = computeFinishedDriveDeductions({
            cars: [
                { jobId: 'car-a', capacityKwh: 60, initialStateOfCharge: 80, driving },
                { jobId: 'car-b', capacityKwh: 60, initialStateOfCharge: 80, driving },
            ],
            latestSnapshots: new Map([
                ['car-a', { id: 1, vehicleJobId: 'car-a', socPct: 80, source: 'manual', confidence: 'anchored', recordedAt: '2026-12-07T00:00:00Z' }],
                ['car-b', { id: 2, vehicleJobId: 'car-b', socPct: 80, source: 'manual', confidence: 'anchored', recordedAt: '2026-12-07T00:00:00Z' }],
            ]),
            finishedTrips,
            earliestSubscriptionCreatedAt: new Date('2026-12-06T00:00:00Z'),
            now,
        });

        expect(deductions).toEqual([{
            vehicleJobId: 'car-a',
            socPct: 50,
            unclampedSocPct: 50,
            recordedAt: now,
        }]);

        // Stage 2: after event-1 is pruned and recorded as processed for car-a, re-planning with an empty cache
        // under car-b must not deduct event-1 from car-b either.
        const stage2Trips = mergeFinishedTripsForDeduction(
            [],
            [{
                eventUidHash: 'event-1',
                vehicleJobId: 'car-b',
                startAt: new Date('2026-12-07T09:00:00Z'),
                endAt: new Date('2026-12-07T10:00:00Z'),
                estimatedWallKwh: 20,
                excluded: false,
                skipReason: null,
            }],
            [{ eventUidHash: 'event-1', vehicleJobId: 'car-a' }],
        );
        expect(stage2Trips).toEqual([]);
    });

    it('preserves cached deductions for a second car sharing an event that finishes later', () => {
        // Event tags both car-a (chained, finished at 10:00 and pruned at 10:05) and car-b (returns home at 10:30).
        // When pruning at 10:35, car-a is already processed, car-b is still in the cache, and a newly reassigned
        // car-c in planned must still be blocked.
        const carBCached = {
            eventUidHash: 'shared-event',
            vehicleJobId: 'car-b',
            startAt: new Date('2026-12-07T09:00:00Z'),
            endAt: new Date('2026-12-07T10:30:00Z'),
            estimatedWallKwh: 18,
            excluded: false,
            skipReason: null,
        };
        const merged = mergeFinishedTripsForDeduction(
            [carBCached],
            [
                {
                    eventUidHash: 'shared-event',
                    vehicleJobId: 'car-a',
                    startAt: new Date('2026-12-07T09:00:00Z'),
                    endAt: new Date('2026-12-07T10:00:00Z'),
                    estimatedWallKwh: 12,
                    excluded: false,
                    skipReason: null,
                },
                {
                    ...carBCached,
                    estimatedWallKwh: 19,
                },
                {
                    eventUidHash: 'shared-event',
                    vehicleJobId: 'car-c',
                    startAt: new Date('2026-12-07T09:00:00Z'),
                    endAt: new Date('2026-12-07T10:30:00Z'),
                    estimatedWallKwh: 19,
                    excluded: false,
                    skipReason: null,
                },
            ],
            [{ eventUidHash: 'shared-event', vehicleJobId: 'car-a' }],
        );

        expect(merged).toHaveLength(1);
        expect(merged[0]?.vehicleJobId).toBe('car-b');
        expect(merged[0]?.estimatedWallKwh).toBe(19);
    });
});
