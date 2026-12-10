import { Temporal } from '@js-temporal/polyfill';
import { drivingWallKwh, type ResolvedCarDrivingSettings } from '../smart-shift-jobs';
import type { CalendarTrip } from './calendar-trips';

// Per-car daily trip chaining. Each car starts the day at home, visits its events in order, and
// ends at home. Between two events it drives straight on (A → B) when the gap is short — under 90
// minutes, or too short to make the round trip home — and otherwise goes home in between
// (A → Home → B). Distances come from an injected router so this stays testable offline and
// provider-neutral. Coordinates and legs live only in memory for one sync.

export const CHAIN_GAP_MINUTES = 90;
export const METERS_PER_MILE = 1609.344;

function isSamePlace(a: LatLng, b: LatLng): boolean {
    const dLat = (a.latitude - b.latitude) * 111_320;
    const dLng = (a.longitude - b.longitude) * 111_320 * Math.cos((a.latitude * Math.PI) / 180);
    return Math.hypot(dLat, dLng) <= 100;
}

export interface LatLng {
    latitude: number;
    longitude: number;
}

export interface DrivingLeg {
    distanceMeters: number;
    durationSeconds: number;
}

/** Geocoding and driving distance. Implementations must not persist what they return. */
export interface TripRouter {
    locate(location: string): Promise<LatLng | null>;
    leg(from: LatLng, to: LatLng): Promise<DrivingLeg | null>;
}

export type TripSkipReason = 'over_driving_limit' | 'location_not_found';

export interface PlannedTrip {
    /** The calendar the event came from; a car's day is chained across all of them. */
    subscriptionId: string;
    vehicleJobId: string;
    eventUidHash: string;
    localDate: string;
    start: Temporal.ZonedDateTime;
    end: Temporal.ZonedDateTime;
    /** Travel-adjusted time the car leaves home (inherited from the chain's first stop when chained). */
    departAt: Temporal.ZonedDateTime;
    /** Travel-adjusted time the car returns home (or `end` when chained into the next stop / skipped). */
    returnAt: Temporal.ZonedDateTime;
    displayTitle: string;
    /** Salted location hash, for "ignore this place"; never the address. */
    locationHash: string;
    /** Driving attributed to this event (inbound leg, plus the drive home when it ends a run). */
    distanceMiles: number | null;
    estimatedWallKwh: number | null;
    /** Return-leg wall kWh attributed to this stop (0 for non-final chained stops, null when skipped). */
    returnWallKwh: number | null;
    chainedFromPrevious: boolean;
    /** User override: true = force chain from previous stop, false = force return home, null = automatic. */
    chainOverride?: boolean | null;
    excluded: boolean;
    skipReason: TripSkipReason | null;
}

export interface ChainOptions {
    home: LatLng;
    router: TripRouter;
    /** Home round-trip limit; a function when trips come from calendars with different limits. */
    maxRoundTripMiles: number | ((trip: CalendarTrip) => number);
    drivingByJob: ReadonlyMap<string, ResolvedCarDrivingSettings>;
    /** `${eventUidHash}:${vehicleJobId}` keys the user excluded; they are kept but not driven. */
    excludedKeys?: ReadonlySet<string>;
    /** `${eventUidHash}:${vehicleJobId}` -> true (force chain) or false (force separate). */
    chainOverrides?: ReadonlyMap<string, boolean>;
}

export const tripKey = (trip: { eventUidHash: string; vehicleJobId: string }) => `${trip.eventUidHash}:${trip.vehicleJobId}`;

const sameSpot = (a: LatLng, b: LatLng) => a.latitude === b.latitude && a.longitude === b.longitude;
const ZERO_LEG: DrivingLeg = { distanceMeters: 0, durationSeconds: 0 };
const round = (value: number, places: number) => Math.round(value * 10 ** places) / 10 ** places;

interface Stop {
    trip: CalendarTrip;
    at: LatLng;
    out: DrivingLeg;
    back: DrivingLeg;
    meters: number;
    chained: boolean;
}

function plan(trip: CalendarTrip, fields: Partial<PlannedTrip>): PlannedTrip {
    return {
        subscriptionId: trip.subscriptionId,
        vehicleJobId: trip.vehicleJobId,
        eventUidHash: trip.eventUidHash,
        localDate: trip.localDate,
        start: trip.start,
        end: trip.end,
        departAt: trip.start,
        returnAt: trip.end,
        displayTitle: trip.displayTitle,
        locationHash: trip.locationHash,
        distanceMiles: null,
        estimatedWallKwh: null,
        returnWallKwh: null,
        chainedFromPrevious: false,
        chainOverride: null,
        excluded: false,
        skipReason: null,
        ...fields,
    };
}

/** Plans every car's day; returns one PlannedTrip per input trip, sorted by car, then start. */
export async function chainDailyTrips(trips: readonly CalendarTrip[], options: ChainOptions): Promise<PlannedTrip[]> {
    const limitMiles = (trip: CalendarTrip) =>
        (typeof options.maxRoundTripMiles === 'number' ? options.maxRoundTripMiles : options.maxRoundTripMiles(trip));
    const leg = async (from: LatLng, to: LatLng) => (sameSpot(from, to) ? ZERO_LEG : options.router.leg(from, to));
    const groups = new Map<string, CalendarTrip[]>();
    for (const trip of trips) {
        const key = `${trip.vehicleJobId}\0${trip.localDate}`;
        const list = groups.get(key) ?? [];
        list.push(trip);
        groups.set(key, list);
    }

    const planned: PlannedTrip[] = [];
    for (const dayTrips of groups.values()) {
        dayTrips.sort((a, b) => Temporal.ZonedDateTime.compare(a.start, b.start));
        const stops: Stop[] = [];
        for (const trip of dayTrips) {
            if (options.excludedKeys?.has(tripKey(trip))) {
                planned.push(plan(trip, { excluded: true }));
                continue;
            }
            const at = await options.router.locate(trip.location);
            const out = at && await leg(options.home, at);
            const back = at && await leg(at, options.home);
            if (!at || !out || !back) {
                planned.push(plan(trip, { skipReason: 'location_not_found' }));
                continue;
            }
            if ((out.distanceMeters + back.distanceMeters) / METERS_PER_MILE > limitMiles(trip)) {
                planned.push(plan(trip, { skipReason: 'over_driving_limit' }));
                continue;
            }
            stops.push({ trip, at, out, back, meters: 0, chained: false });
        }

        for (let index = 0; index < stops.length; index += 1) {
            const stop = stops[index];
            const previous = stops[index - 1];
            if (!previous) {
                stop.meters += stop.out.distanceMeters;
                continue;
            }
            const gapSeconds = previous.trip.end.until(stop.trip.start, { largestUnit: 'seconds' }).seconds;
            const homeAndBackSeconds = previous.back.durationSeconds + stop.out.durationSeconds;
            const override = options.chainOverrides?.get(tripKey(stop.trip));
            const shouldChain = override !== undefined
                ? override
                : (gapSeconds < CHAIN_GAP_MINUTES * 60 || gapSeconds < homeAndBackSeconds);
            const direct = shouldChain
                ? (isSamePlace(previous.at, stop.at)
                    ? { distanceMeters: 0, durationSeconds: 0 }
                    : await leg(previous.at, stop.at))
                : null;
            if (direct) {
                stop.meters += direct.distanceMeters;
                stop.chained = true;
            } else {
                previous.meters += previous.back.distanceMeters;
                stop.meters += stop.out.distanceMeters;
            }
        }
        const last = stops[stops.length - 1];
        if (last) last.meters += last.back.distanceMeters;

        let chainDepartAt: Temporal.ZonedDateTime | null = null;
        for (let index = 0; index < stops.length; index += 1) {
            const stop = stops[index];
            const miles = stop.meters / METERS_PER_MILE;
            const driving = options.drivingByJob.get(stop.trip.vehicleJobId);
            const kwh = driving ? drivingWallKwh(miles, driving) : null;
            const outSeconds = Math.max(0, Math.ceil(stop.out.durationSeconds));
            const backSeconds = Math.max(0, Math.ceil(stop.back.durationSeconds));
            const departAt: Temporal.ZonedDateTime = stop.chained && chainDepartAt
                ? chainDepartAt
                : stop.trip.start.subtract({ seconds: outSeconds });
            chainDepartAt = departAt;
            const returnsHome = index === stops.length - 1 || !stops[index + 1].chained;
            const returnMiles = returnsHome ? stop.back.distanceMeters / METERS_PER_MILE : 0;
            const returnKwh = driving ? drivingWallKwh(returnMiles, driving) : null;
            planned.push(plan(stop.trip, {
                departAt,
                returnAt: returnsHome ? stop.trip.end.add({ seconds: backSeconds }) : stop.trip.end,
                distanceMiles: round(miles, 1),
                estimatedWallKwh: kwh === null ? null : round(kwh, 2),
                returnWallKwh: returnKwh === null ? null : round(returnKwh, 2),
                chainedFromPrevious: stop.chained,
                chainOverride: options.chainOverrides?.get(tripKey(stop.trip)) ?? null,
            }));
        }
    }

    return planned.sort((a, b) =>
        a.vehicleJobId.localeCompare(b.vehicleJobId) || Temporal.ZonedDateTime.compare(a.start, b.start));
}
