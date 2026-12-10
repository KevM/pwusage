import { Temporal } from '@js-temporal/polyfill';
import { resolveCarDrivingSettings, type ResolvedCarDrivingSettings, type SiteLoadProfile } from '../smart-shift-jobs';
import { SmartShiftJobsRepo } from '../smart-shift-jobs-repo';
import { AppleMapsError, appleMapsCredentialsFromEnv, createAppleMapsClient, createAppleMapsTripRouter } from './apple-maps-client';
import { attributeTrips, type CalendarCar, type CalendarTrip, type TripExclusionReason } from './calendar-trips';
import {
    EvCalendarRepo,
    type CalendarSubscriptionForSync,
    type TripForecast,
    type VehiclePruneCar,
} from './ev-calendar-repo';
import { fetchIcs, IcsFetchError, type IcsFetchErrorCode } from './ics-fetch';
import { parseIcs } from './ics-parse';
import { expandEvents, forecastWindow, type ExpansionStats } from './ics-recurrence';
import { chainDailyTrips, tripKey, type LatLng, type PlannedTrip, type TripRouter } from './trip-chainer';

// One site's calendar sync: fetch every subscription (conditional) → parse → expand the 10-day
// window → filter and attribute to cars → chain each car's day across all calendars → replace each
// calendar's stored forecast. Chaining needs every calendar's events, so when any calendar changed,
// unchanged ones are re-read too. Every dependency is injected so Phase 2 (planner, scheduled
// refresh) can call this and tests can run it offline.

export type CalendarSyncStatus =
    | 'ok'
    | 'not_modified'
    | 'not_found'
    | 'no_home_location'
    | 'maps_unavailable'
    | 'maps_error'
    | 'maps_rate_limited'
    | 'no_cars'
    | 'not_calendar'
    /** This calendar loaded, but another one read today failed, so the site's forecast was kept. */
    | 'waiting_for_other_calendar'
    /** Exclusions or ignored places kept changing during the sync; nothing was stored. */
    | 'conflict'
    | IcsFetchErrorCode;

export interface CalendarSyncStats {
    events: number;
    instances: number;
    trips: number;
    expansion: ExpansionStats;
    excluded: Record<TripExclusionReason, number>;
}

export interface SubscriptionSyncOutcome {
    subscriptionId: string;
    status: CalendarSyncStatus;
    trips?: TripForecast[];
    stats?: CalendarSyncStats;
}

export type SiteCalendarSyncStatus =
    | 'ok'
    | 'not_modified'
    | 'fetch_failed'
    | 'no_subscriptions'
    | 'no_home_location'
    | 'no_cars'
    | 'maps_unavailable'
    | 'maps_error'
    | 'maps_rate_limited'
    | 'conflict';

export interface SiteCalendarSyncResult {
    status: SiteCalendarSyncStatus;
    subscriptions: SubscriptionSyncOutcome[];
}

export interface CalendarSyncDeps {
    repo: Pick<EvCalendarRepo,
        'listSubscriptionsForSync' | 'recordFetch' | 'getSiteContext' | 'forecastBasis' | 'replaceSiteTripForecasts'>
        & Partial<Pick<EvCalendarRepo, 'pruneFinishedTrips' | 'listTripForecasts'>>;
    listJobs(siteId: string): Promise<SiteLoadProfile[]>;
    fetchIcs: typeof fetchIcs;
    /** A router for one sync, or null when Apple Maps is not configured. */
    createRouter(home: LatLng): TripRouter | null;
    now(): Temporal.Instant;
}

export interface TransientMapStop {
    eventUidHash: string;
    vehicleJobId: string;
    date: string;
    title: string;
    latitude: number;
    longitude: number;
}

interface TransientSiteStopsEntry {
    home: LatLng;
    expiresAtMs: number;
    stops: TransientMapStop[];
}

// DPLA Attachment 6 §2.2/§2.5: coordinates live strictly in process memory for active map display
// and are never persisted to Postgres or disk.
const TRANSIENT_MAP_STOPS_TTL_MS = 60 * 60 * 1000;
const MAXIMUM_TRANSIENT_SITES = 200;
const transientMapStopsBySite = new Map<string, TransientSiteStopsEntry>();

export function clearTransientMapStops(siteId: string): void {
    transientMapStopsBySite.delete(siteId);
}

function storeTransientMapStops(siteId: string, home: LatLng, stops: TransientMapStop[], nowMs: number): void {
    if (transientMapStopsBySite.size >= MAXIMUM_TRANSIENT_SITES) {
        const oldestKey = transientMapStopsBySite.keys().next().value;
        if (oldestKey) transientMapStopsBySite.delete(oldestKey);
    }
    transientMapStopsBySite.set(siteId, {
        home,
        expiresAtMs: nowMs + TRANSIENT_MAP_STOPS_TTL_MS,
        stops,
    });
}

export interface CalendarSyncOptions {
    /** Ignore the conditional-GET validators (for example after a car's tags change). */
    force?: boolean;
}

/** Plan-and-store attempts before giving up when the user keeps editing exclusions mid-sync. */
const MAX_PLAN_ATTEMPTS = 3;

export function defaultCalendarSyncDeps(): CalendarSyncDeps {
    const jobsRepo = new SmartShiftJobsRepo();
    return {
        repo: new EvCalendarRepo(),
        listJobs: siteId => jobsRepo.list(siteId),
        fetchIcs,
        createRouter: home => {
            const credentials = appleMapsCredentialsFromEnv();
            return credentials ? createAppleMapsTripRouter(createAppleMapsClient({ credentials }), home) : null;
        },
        now: () => Temporal.Now.instant(),
    };
}

/** The site's EV jobs with resolved driving settings and battery metadata. */
export function calendarCars(jobs: readonly SiteLoadProfile[]): {
    cars: CalendarCar[];
    drivingByJob: Map<string, ResolvedCarDrivingSettings>;
    pruneCars: VehiclePruneCar[];
} {
    const carJobs = jobs.filter(job => job.kind === 'car' && job.carSettings);
    const cars = carJobs.map(job => ({ jobId: job.id, driving: resolveCarDrivingSettings(job.carSettings!) }));
    const pruneCars = carJobs.map(job => ({
        jobId: job.id,
        capacityKwh: job.carSettings!.capacityKwh,
        initialStateOfCharge: job.carSettings!.initialStateOfCharge,
        driving: resolveCarDrivingSettings(job.carSettings!),
        createdAt: job.createdAt ?? job.updatedAt ?? null,
    }));
    return { cars, drivingByJob: new Map(cars.map(car => [car.jobId, car.driving])), pruneCars };
}

type Fetched =
    | { kind: 'body'; body: string; etag: string | null; lastModified: string | null }
    | { kind: 'not_modified' }
    | { kind: 'failed'; status: CalendarSyncStatus };

async function fetchCalendar(
    deps: CalendarSyncDeps,
    subscription: CalendarSubscriptionForSync,
    useValidators: boolean,
): Promise<Fetched> {
    try {
        const fetched = await deps.fetchIcs(subscription.url, useValidators
            ? { etag: subscription.etag, lastModified: subscription.lastModified }
            : {});
        if (fetched.status === 'not_modified') return { kind: 'not_modified' };
        if (!/BEGIN:VCALENDAR/i.test(fetched.body)) return { kind: 'failed', status: 'not_calendar' };
        return { kind: 'body', body: fetched.body, etag: fetched.etag, lastModified: fetched.lastModified };
    } catch (error) {
        if (error instanceof IcsFetchError) return { kind: 'failed', status: error.code };
        throw error;
    }
}

/**
 * Syncs every calendar on a site. Every stored trip comes from one route calculation: when a
 * calendar read earlier today fails, the previous forecast is kept and retried; when one not read
 * today fails, the rest are planned without it and its stale trips are cleared.
 */
export async function syncSiteCalendars(
    siteId: string,
    deps: CalendarSyncDeps = defaultCalendarSyncDeps(),
    options: CalendarSyncOptions = {},
): Promise<SiteCalendarSyncResult> {
    // The calendars' settings revision is read before the settings themselves, so it can only be older
    // than the snapshot planned with: an edit in between makes the plan look stale, never current.
    const calendarsRevision = (await deps.repo.forecastBasis(siteId)).calendars;
    const subscriptions = await deps.repo.listSubscriptionsForSync(siteId);
    if (subscriptions.length === 0) return { status: 'no_subscriptions', subscriptions: [] };
    const now = deps.now();
    const fetchedAt = new Date(now.epochMilliseconds);
    const recordAll = async (status: 'no_home_location' | 'no_cars' | 'maps_unavailable'): Promise<SiteCalendarSyncResult> => {
        for (const subscription of subscriptions) await deps.repo.recordFetch(subscription.id, { status, fetchedAt });
        return { status, subscriptions: subscriptions.map(s => ({ subscriptionId: s.id, status })) };
    };

    const context = await deps.repo.getSiteContext(siteId);
    if (!context?.home) return recordAll('no_home_location');
    const { cars, drivingByJob, pruneCars } = calendarCars(await deps.listJobs(siteId));
    if (cars.length === 0) return recordAll('no_cars');
    const pruneCachedFinished = () => deps.repo.pruneFinishedTrips?.(siteId, fetchedAt, pruneCars);
    const router = deps.createRouter(context.home);
    if (!router) {
        await pruneCachedFinished();
        return recordAll('maps_unavailable');
    }

    // Capture resolved coordinates transiently in memory for active MapKit / MapKit JS views.
    const locatedByKey = new Map<string, LatLng>();
    const trackingRouter: TripRouter = {
        async locate(location) {
            const point = await router.locate(location);
            if (point) locatedByKey.set(location.trim().toLowerCase(), point);
            return point;
        },
        leg: (from, to) => router.leg(from, to),
    };

    // The window moves every site-local day, so the first sync of a day re-reads each calendar even
    // when it has not changed. Within a day, unchanged calendars cost no parsing or Maps calls.
    const today = now.toZonedDateTimeISO(context.timeZone).toPlainDate();
    const parsedToday = (subscription: CalendarSubscriptionForSync) => subscription.lastParsedAt !== null
        && Temporal.Instant.from(subscription.lastParsedAt).toZonedDateTimeISO(context.timeZone).toPlainDate().equals(today);
    const fetched = new Map<string, Fetched>(
        await Promise.all(
            subscriptions.map(async subscription => [
                subscription.id,
                await fetchCalendar(deps, subscription, parsedToday(subscription) && !options.force),
            ] as const),
        ),
    );

    const loaded = () => subscriptions.filter(s => fetched.get(s.id)!.kind === 'body');
    if (loaded().length === 0) {
        const outcomes: SubscriptionSyncOutcome[] = [];
        for (const subscription of subscriptions) {
            const result = fetched.get(subscription.id)!;
            const status: CalendarSyncStatus = result.kind === 'failed' ? result.status : 'not_modified';
            await deps.repo.recordFetch(subscription.id, { status, fetchedAt });
            outcomes.push({ subscriptionId: subscription.id, status });
        }
        const allUnchanged = outcomes.every(o => o.status === 'not_modified');
        await pruneCachedFinished();
        return { status: allUnchanged ? 'not_modified' : 'fetch_failed', subscriptions: outcomes };
    }
    // Something changed: chaining needs every calendar's events, so re-read the unchanged ones in parallel.
    const unchangedSubs = subscriptions.filter(s => fetched.get(s.id)!.kind === 'not_modified');
    if (unchangedSubs.length > 0) {
        const reread = await Promise.all(
            unchangedSubs.map(async subscription => [
                subscription.id,
                await fetchCalendar(deps, subscription, false),
            ] as const),
        );
        for (const [id, result] of reread) {
            fetched.set(id, result);
        }
    }

    // Stored trips must all come from one route calculation. A calendar that was read today but failed
    // now is likely a passing failure, and its stored trips were chained with the others: keep the
    // whole forecast and retry next run (no validators advance). One not read today holds trips from
    // an older window; plan without it and clear them, so a dead link cannot freeze the forecast.
    if (subscriptions.some(s => fetched.get(s.id)!.kind === 'failed' && parsedToday(s))) {
        const outcomes: SubscriptionSyncOutcome[] = [];
        for (const subscription of subscriptions) {
            const result = fetched.get(subscription.id)!;
            const status: CalendarSyncStatus = result.kind === 'failed' ? result.status : 'waiting_for_other_calendar';
            await deps.repo.recordFetch(subscription.id, { status, fetchedAt });
            outcomes.push({ subscriptionId: subscription.id, status });
        }
        await pruneCachedFinished();
        return { status: 'fetch_failed', subscriptions: outcomes };
    }

    const window = forecastWindow(now, context.timeZone);
    const expanded = loaded().flatMap(subscription => {
        const result = fetched.get(subscription.id)!;
        if (result.kind !== 'body') return [];
        const parsed = parseIcs(result.body, { windowStart: window.start });
        return [{ subscription, parsed, expansion: expandEvents(parsed.events, window) }];
    });
    const limits = new Map(subscriptions.map(s => [s.id, s.maxRoundTripMiles]));
    // Calendars that failed (not read today): their planned trips are dropped, exclusions kept.
    const cleared = subscriptions.filter(s => fetched.get(s.id)!.kind === 'failed');

    // Plan against the user's current exclusions and ignored places, and store only if they are
    // unchanged at commit; otherwise re-plan. The router memoizes, so a retry costs no Maps calls.
    let stored: Map<string, TripForecast[]> | null = null;
    let lastTrips: CalendarTrip[] = [];
    let lastPlanned: PlannedTrip[] = [];
    const stats = new Map<string, CalendarSyncStats>();
    for (let attempt = 0; attempt < MAX_PLAN_ATTEMPTS && stored === null; attempt += 1) {
        const current = await deps.repo.forecastBasis(siteId);
        // Calendar settings changed since they were read: re-planning with the old snapshot cannot
        // help. The edit cleared "parsed today", so the next sync starts over with the new settings.
        if (current.calendars !== calendarsRevision) return recordEach('conflict');
        const basis = { ...current, calendars: calendarsRevision };
        const trips: CalendarTrip[] = [];
        for (const { subscription, parsed, expansion } of expanded) {
            const ownerEmails = subscription.createdByEmail
                ? [subscription.createdByEmail]
                : (context.memberEmails ?? []);
            const attribution = attributeTrips(expansion.instances, {
                siteId,
                subscriptionId: subscription.id,
                cars,
                taggedOnly: subscription.taggedOnly,
                ignoredLocationHashes: basis.ignoredLocationHashes,
                ownerEmails,
            });
            trips.push(...attribution.trips);
            stats.set(subscription.id, {
                events: parsed.events.length,
                instances: expansion.instances.length,
                trips: attribution.trips.length,
                expansion: expansion.stats,
                excluded: attribution.excluded,
            });
        }

        let planned: PlannedTrip[];
        try {
            planned = await chainDailyTrips(trips, {
                home: context.home,
                router: trackingRouter,
                maxRoundTripMiles: trip => limits.get(trip.subscriptionId)!,
                drivingByJob,
                excludedKeys: basis.excludedKeys,
                chainOverrides: basis.chainOverrides,
            });
        } catch (error) {
            if (!(error instanceof AppleMapsError)) throw error;
            // Keep the old validators so the next run re-reads the calendars and retries routing.
            return recordEach(error.code === 'rate_limited' ? 'maps_rate_limited' : 'maps_error');
        }

        lastTrips = trips;
        lastPlanned = planned;
        stored = await deps.repo.replaceSiteTripForecasts(siteId, basis, [
            ...expanded.map(({ subscription }) => {
                const result = fetched.get(subscription.id)!;
                return {
                    subscriptionId: subscription.id,
                    trips: planned.filter(trip => trip.subscriptionId === subscription.id),
                    // Stored with the trips, so a later edit's invalidation is never overwritten.
                    fetch: result.kind === 'body'
                        ? { status: 'ok' as const, fetchedAt, parsedAt: fetchedAt, etag: result.etag, lastModified: result.lastModified }
                        : undefined,
                };
            }),
            ...cleared.map(subscription => ({ subscriptionId: subscription.id, trips: null })),
        ], { now: fetchedAt, cars: pruneCars });
    }
    // Exclusions kept changing under the sync; leave validators so the next run re-plans.
    if (stored === null) return recordEach('conflict');

    const activeKeys = new Set(
        lastPlanned
            .filter(t => t.end.epochMilliseconds > fetchedAt.getTime() && !t.excluded && t.skipReason === null)
            .map(tripKey),
    );
    const transientStops: TransientMapStop[] = [];
    for (const trip of lastTrips) {
        if (!activeKeys.has(tripKey(trip))) continue;
        const coords = locatedByKey.get(trip.location.trim().toLowerCase());
        if (!coords) continue;
        transientStops.push({
            eventUidHash: trip.eventUidHash,
            vehicleJobId: trip.vehicleJobId,
            date: trip.localDate,
            title: trip.displayTitle,
            latitude: coords.latitude,
            longitude: coords.longitude,
        });
    }
    storeTransientMapStops(siteId, context.home, transientStops, now.epochMilliseconds);

    const outcomes: SubscriptionSyncOutcome[] = [];
    for (const subscription of subscriptions) {
        const result = fetched.get(subscription.id)!;
        if (result.kind !== 'body') {
            const status: CalendarSyncStatus = result.kind === 'failed' ? result.status : 'not_modified';
            await deps.repo.recordFetch(subscription.id, { status, fetchedAt });
            outcomes.push({ subscriptionId: subscription.id, status });
            continue;
        }
        outcomes.push({ subscriptionId: subscription.id, status: 'ok', trips: stored.get(subscription.id) ?? [], stats: stats.get(subscription.id) });
    }
    return { status: 'ok', subscriptions: outcomes };

    /** Records `status` on every loaded calendar (failures keep their own) without storing trips. */
    async function recordEach(status: 'maps_rate_limited' | 'maps_error' | 'conflict'): Promise<SiteCalendarSyncResult> {
        const outcomes: SubscriptionSyncOutcome[] = [];
        for (const subscription of subscriptions) {
            const result = fetched.get(subscription.id)!;
            const subscriptionStatus: CalendarSyncStatus = result.kind === 'failed' ? result.status : status;
            await deps.repo.recordFetch(subscription.id, { status: subscriptionStatus, fetchedAt });
            outcomes.push({ subscriptionId: subscription.id, status: subscriptionStatus });
        }
        await pruneCachedFinished();
        return { status, subscriptions: outcomes };
    }
}

/**
 * Returns transient geocoded stop coordinates for the active MapKit / MapKit JS map (never stored
 * in Postgres). Uses the in-memory cache from the last sync if warm, or re-resolves in memory.
 */
function haversineMiles(a: LatLng, b: LatLng): number {
    const toRad = (deg: number) => (deg * Math.PI) / 180;
    const dLat = toRad(b.latitude - a.latitude);
    const dLon = toRad(b.longitude - a.longitude);
    const lat1 = toRad(a.latitude);
    const lat2 = toRad(b.latitude);
    const sinLat = Math.sin(dLat / 2);
    const sinLon = Math.sin(dLon / 2);
    const h = sinLat * sinLat + Math.cos(lat1) * Math.cos(lat2) * sinLon * sinLon;
    return 2 * 3958.7613 * Math.asin(Math.min(1, Math.sqrt(h)));
}

export async function getTransientMapStops(
    siteId: string,
    date: string | null,
    deps: CalendarSyncDeps = defaultCalendarSyncDeps(),
): Promise<{ home: LatLng | null; stops: TransientMapStop[] }> {
    const nowMs = deps.now().epochMilliseconds;
    const cached = transientMapStopsBySite.get(siteId);
    if (cached && cached.expiresAtMs > nowMs) {
        return {
            home: cached.home,
            stops: date ? cached.stops.filter(s => s.date === date) : cached.stops,
        };
    }

    const context = await deps.repo.getSiteContext(siteId);
    if (!context?.home) return { home: null, stops: [] };
    const subscriptions = await deps.repo.listSubscriptionsForSync(siteId);
    if (subscriptions.length === 0) return { home: context.home, stops: [] };
    const { cars } = calendarCars(await deps.listJobs(siteId));
    if (cars.length === 0) return { home: context.home, stops: [] };
    const router = deps.createRouter(context.home);
    if (!router) return { home: context.home, stops: [] };

    const basis = await deps.repo.forecastBasis(siteId);
    const persisted = deps.repo.listTripForecasts ? await deps.repo.listTripForecasts(siteId) : [];
    const skippedKeys = new Set(
        persisted
            .filter(t => t.excluded || t.skipReason !== null)
            .map(t => tripKey(t)),
    );
    const window = forecastWindow(deps.now(), context.timeZone);
    const stops: TransientMapStop[] = [];
    for (const subscription of subscriptions) {
        const fetched = await fetchCalendar(deps, subscription, false);
        if (fetched.kind !== 'body') continue;
        const parsed = parseIcs(fetched.body, { windowStart: window.start });
        const expansion = expandEvents(parsed.events, window);
        const ownerEmails = subscription.createdByEmail
            ? [subscription.createdByEmail]
            : (context.memberEmails ?? []);
        const attribution = attributeTrips(expansion.instances, {
            siteId,
            subscriptionId: subscription.id,
            cars,
            taggedOnly: subscription.taggedOnly,
            ignoredLocationHashes: basis.ignoredLocationHashes,
            ownerEmails,
        });
        for (const trip of attribution.trips) {
            const key = tripKey(trip);
            if (basis.excludedKeys.has(key) || skippedKeys.has(key)) continue;
            if (trip.end.epochMilliseconds <= nowMs) continue;
            const coords = await router.locate(trip.location).catch(() => null);
            if (!coords) continue;
            if (2 * haversineMiles(context.home, coords) > subscription.maxRoundTripMiles) continue;
            stops.push({
                eventUidHash: trip.eventUidHash,
                vehicleJobId: trip.vehicleJobId,
                date: trip.localDate,
                title: trip.displayTitle,
                latitude: coords.latitude,
                longitude: coords.longitude,
            });
        }
    }
    storeTransientMapStops(siteId, context.home, stops, nowMs);
    return {
        home: context.home,
        stops: date ? stops.filter(s => s.date === date) : stops,
    };
}
