import { Temporal } from '@js-temporal/polyfill';
import { resolveCarDrivingSettings, type ResolvedCarDrivingSettings, type SiteLoadProfile } from '../smart-shift-jobs';
import { SmartShiftJobsRepo } from '../smart-shift-jobs-repo';
import { AppleMapsError, appleMapsCredentialsFromEnv, createAppleMapsClient, createAppleMapsTripRouter } from './apple-maps-client';
import { attributeTrips, type CalendarCar, type TripExclusionReason } from './calendar-trips';
import { EvCalendarRepo, type TripForecast } from './ev-calendar-repo';
import { fetchIcs, IcsFetchError, type IcsFetchErrorCode } from './ics-fetch';
import { parseIcs } from './ics-parse';
import { expandEvents, forecastWindow, type ExpansionStats } from './ics-recurrence';
import { chainDailyTrips, type LatLng, type TripRouter } from './trip-chainer';

// One calendar sync: fetch (conditional) → parse → expand the 10-day window → filter and attribute
// to cars → chain each car's day → replace the stored forecast. Every dependency is injected so
// Phase 2 (planner, scheduled refresh) can call this and tests can run it offline.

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
    | IcsFetchErrorCode;

export interface CalendarSyncStats {
    events: number;
    instances: number;
    trips: number;
    expansion: ExpansionStats;
    excluded: Record<TripExclusionReason, number>;
}

export interface CalendarSyncResult {
    status: CalendarSyncStatus;
    trips?: TripForecast[];
    stats?: CalendarSyncStats;
}

export interface CalendarSyncDeps {
    repo: Pick<EvCalendarRepo,
        'getSubscriptionForSync' | 'recordFetch' | 'getSiteContext' | 'replaceTripForecasts'
        | 'excludedTripKeys' | 'ignoredLocationHashes'>;
    listJobs(siteId: string): Promise<SiteLoadProfile[]>;
    fetchIcs: typeof fetchIcs;
    /** A router for one sync, or null when Apple Maps is not configured. */
    createRouter(home: LatLng): TripRouter | null;
    now(): Temporal.Instant;
}

export interface CalendarSyncOptions {
    /** Ignore the conditional-GET validators (for example after a car's tags change). */
    force?: boolean;
}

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

/** The site's EV jobs with resolved driving settings. */
export function calendarCars(jobs: readonly SiteLoadProfile[]): { cars: CalendarCar[]; drivingByJob: Map<string, ResolvedCarDrivingSettings> } {
    const cars = jobs
        .filter(job => job.kind === 'car' && job.carSettings)
        .map(job => ({ jobId: job.id, driving: resolveCarDrivingSettings(job.carSettings!) }));
    return { cars, drivingByJob: new Map(cars.map(car => [car.jobId, car.driving])) };
}

export async function syncCalendarSubscription(
    siteId: string,
    subscriptionId: string,
    deps: CalendarSyncDeps = defaultCalendarSyncDeps(),
    options: CalendarSyncOptions = {},
): Promise<CalendarSyncResult> {
    const subscription = await deps.repo.getSubscriptionForSync(siteId, subscriptionId);
    if (!subscription) return { status: 'not_found' };
    const now = deps.now();
    const fetchedAt = new Date(now.epochMilliseconds);
    const finish = async (status: CalendarSyncStatus): Promise<CalendarSyncResult> => {
        await deps.repo.recordFetch(subscriptionId, { status, fetchedAt });
        return { status };
    };

    const context = await deps.repo.getSiteContext(siteId);
    if (!context?.home) return finish('no_home_location');
    const { cars, drivingByJob } = calendarCars(await deps.listJobs(siteId));
    if (cars.length === 0) return finish('no_cars');
    const router = deps.createRouter(context.home);
    if (!router) return finish('maps_unavailable');

    // The window moves every site-local day, so the first sync of a day re-reads the calendar
    // even when it has not changed. Within a day, an unchanged calendar costs no parsing or Maps calls.
    const today = now.toZonedDateTimeISO(context.timeZone).toPlainDate();
    const parsedToday = subscription.lastParsedAt !== null
        && Temporal.Instant.from(subscription.lastParsedAt).toZonedDateTimeISO(context.timeZone).toPlainDate().equals(today);
    const useValidators = parsedToday && !options.force;

    let fetched: Awaited<ReturnType<typeof fetchIcs>>;
    try {
        fetched = await deps.fetchIcs(subscription.url, useValidators
            ? { etag: subscription.etag, lastModified: subscription.lastModified }
            : {});
    } catch (error) {
        if (error instanceof IcsFetchError) return finish(error.code);
        throw error;
    }
    if (fetched.status === 'not_modified') return finish('not_modified');
    if (!/BEGIN:VCALENDAR/i.test(fetched.body)) return finish('not_calendar');

    const parsed = parseIcs(fetched.body);
    const expansion = expandEvents(parsed.events, forecastWindow(now, context.timeZone));
    const attribution = attributeTrips(expansion.instances, {
        siteId,
        subscriptionId,
        cars,
        taggedOnly: subscription.taggedOnly,
        ignoredLocationHashes: await deps.repo.ignoredLocationHashes(siteId),
    });

    let planned;
    try {
        planned = await chainDailyTrips(attribution.trips, {
            home: context.home,
            router,
            maxRoundTripMiles: subscription.maxRoundTripMiles,
            drivingByJob,
            excludedKeys: await deps.repo.excludedTripKeys(siteId, subscriptionId),
        });
    } catch (error) {
        // Keep the old validators so the next run re-reads the calendar and retries routing.
        if (error instanceof AppleMapsError) return finish(error.code === 'rate_limited' ? 'maps_rate_limited' : 'maps_error');
        throw error;
    }

    const trips = await deps.repo.replaceTripForecasts(siteId, subscriptionId, planned);
    await deps.repo.recordFetch(subscriptionId, {
        status: 'ok',
        fetchedAt,
        parsedAt: fetchedAt,
        etag: fetched.etag,
        lastModified: fetched.lastModified,
    });
    return {
        status: 'ok',
        trips,
        stats: {
            events: parsed.events.length,
            instances: expansion.instances.length,
            trips: planned.length,
            expansion: expansion.stats,
            excluded: attribution.excluded,
        },
    };
}
