import { describe, expect, it } from 'vitest';
import { Temporal } from '@js-temporal/polyfill';
import { resolveCarDrivingSettings } from '../smart-shift-jobs';
import type { CalendarTrip } from './calendar-trips';
import { chainDailyTrips, METERS_PER_MILE, tripKey, type LatLng, type TripRouter } from './trip-chainer';

// Every place sits on one road east of home: `x` miles out, driven at 30 mph.
const PLACES: Record<string, number> = { A: 10, B: 15, C: 12, D: 80, E: 85, F: 200, G: 3 };
const HOME: LatLng = { latitude: 0, longitude: 0 };

function fakeRouter() {
    const calls = { locate: 0, leg: 0 };
    const router: TripRouter = {
        async locate(location) {
            calls.locate += 1;
            const x = PLACES[location];
            return x === undefined ? null : { latitude: 0, longitude: x };
        },
        async leg(from, to) {
            calls.leg += 1;
            const miles = Math.abs(to.longitude - from.longitude);
            return { distanceMeters: miles * METERS_PER_MILE, durationSeconds: miles * 120 };
        },
    };
    return { router, calls };
}

let counter = 0;
function trip(vehicleJobId: string, location: string, start: string, end: string, date = '2026-12-08', subscriptionId = 'sub-1'): CalendarTrip {
    counter += 1;
    return {
        subscriptionId,
        vehicleJobId,
        eventUidHash: `h${counter}`,
        localDate: date,
        start: Temporal.ZonedDateTime.from(`${date}T${start}:00-08:00[America/Los_Angeles]`),
        end: Temporal.ZonedDateTime.from(`${date}T${end}:00-08:00[America/Los_Angeles]`),
        displayTitle: `At ${location}`,
        location,
        locationHash: location,
    };
}

const driving = new Map([
    ['ioniq', resolveCarDrivingSettings({ capacityKwh: 77, initialStateOfCharge: 40, targetStateOfCharge: 80, chargingLevel: 'level2', efficiencyMiPerKwh: 3.5 })],
    ['m3', resolveCarDrivingSettings({ capacityKwh: 60, initialStateOfCharge: 40, targetStateOfCharge: 80, chargingLevel: 'level2' })],
]);

const summary = (planned: Awaited<ReturnType<typeof chainDailyTrips>>) =>
    planned.map(p => [p.vehicleJobId, p.displayTitle, p.distanceMiles, p.chainedFromPrevious, p.skipReason]);

describe('chainDailyTrips', () => {
    it('chains close events, goes home between distant ones, and ends the day at home', async () => {
        const { router } = fakeRouter();
        const planned = await chainDailyTrips([
            trip('ioniq', 'C', '15:00', '16:00'),
            trip('ioniq', 'A', '09:00', '10:00'),
            trip('ioniq', 'B', '10:30', '11:00'),
        ], { home: HOME, router, maxRoundTripMiles: 300, drivingByJob: driving });
        // Home→A 10; A→B 5 (30 min gap), then home 15 (4 h gap); Home→C 12 and back 12.
        expect(summary(planned)).toEqual([
            ['ioniq', 'At A', 10, false, null],
            ['ioniq', 'At B', 20, true, null],
            ['ioniq', 'At C', 24, false, null],
        ]);
        expect(planned.reduce((sum, p) => sum + (p.distanceMiles ?? 0), 0)).toBe(54);
        // (10 mi / 3.5 mi/kWh) / 0.90 wall-to-battery.
        expect(planned[0].estimatedWallKwh).toBeCloseTo(3.17, 2);
    });

    it('chains a long gap when going home and back would take longer than the gap', async () => {
        const { router } = fakeRouter();
        const planned = await chainDailyTrips([
            trip('ioniq', 'D', '09:00', '12:00'),
            trip('ioniq', 'E', '14:00', '15:00'),
        ], { home: HOME, router, maxRoundTripMiles: 300, drivingByJob: driving });
        expect(summary(planned)).toEqual([
            ['ioniq', 'At D', 80, false, null],
            ['ioniq', 'At E', 90, true, null],
        ]);
    });

    it('keeps each car and each day on its own chain', async () => {
        const { router } = fakeRouter();
        const planned = await chainDailyTrips([
            trip('ioniq', 'A', '09:00', '10:00'),
            trip('m3', 'B', '09:30', '10:00'),
            trip('ioniq', 'G', '09:00', '10:00', '2026-12-09'),
        ], { home: HOME, router, maxRoundTripMiles: 300, drivingByJob: driving });
        expect(summary(planned)).toEqual([
            ['ioniq', 'At A', 20, false, null],
            ['ioniq', 'At G', 6, false, null],
            ['m3', 'At B', 30, false, null],
        ]);
        // No efficiency set on m3 yet: distance but no kWh.
        expect(planned[2].estimatedWallKwh).toBeNull();
    });

    it('skips over-limit and unresolvable trips and keeps excluded ones out of the chain', async () => {
        const { router } = fakeRouter();
        const excludedTrip = trip('ioniq', 'B', '10:30', '11:00');
        const planned = await chainDailyTrips([
            trip('ioniq', 'A', '09:00', '10:00'),
            excludedTrip,
            trip('ioniq', 'F', '12:00', '13:00'),
            trip('ioniq', 'Nowhere', '13:00', '14:00'),
        ], {
            home: HOME, router, maxRoundTripMiles: 300, drivingByJob: driving,
            excludedKeys: new Set([tripKey(excludedTrip)]),
        });
        expect(planned.map(p => [p.displayTitle, p.distanceMiles, p.excluded, p.skipReason])).toEqual([
            ['At A', 20, false, null],
            ['At B', null, true, null],
            ['At F', null, false, 'over_driving_limit'],
            ['At Nowhere', null, false, 'location_not_found'],
        ]);
    });

    it('treats back-to-back events at one place as no extra driving', async () => {
        const { router, calls } = fakeRouter();
        const planned = await chainDailyTrips([
            trip('ioniq', 'A', '09:00', '10:00'),
            trip('ioniq', 'A', '10:15', '11:00'),
        ], { home: HOME, router, maxRoundTripMiles: 300, drivingByJob: driving });
        expect(summary(planned)).toEqual([
            ['ioniq', 'At A', 10, false, null],
            ['ioniq', 'At A', 10, true, null],
        ]);
        // Same-spot legs never reach the router.
        expect(calls.leg).toBe(4);
    });

    it("chains one car's day across calendars, applying each calendar's own driving limit", async () => {
        const { router } = fakeRouter();
        const planned = await chainDailyTrips([
            trip('ioniq', 'A', '09:00', '10:00', '2026-12-08', 'family'),
            trip('ioniq', 'B', '10:30', '11:00', '2026-12-08', 'work'),
            trip('ioniq', 'D', '15:00', '16:00', '2026-12-08', 'work'),
        ], {
            home: HOME, router, drivingByJob: driving,
            maxRoundTripMiles: t => (t.subscriptionId === 'work' ? 100 : 300),
        });
        // Home→A 10, A→B 5 and home 15: 30 miles, not 20 + 30 from chaining each calendar alone.
        expect(planned.map(p => [p.subscriptionId, p.displayTitle, p.distanceMiles, p.chainedFromPrevious, p.skipReason])).toEqual([
            ['family', 'At A', 10, false, null],
            ['work', 'At B', 20, true, null],
            ['work', 'At D', null, false, 'over_driving_limit'],
        ]);
    });

    it('records travel-adjusted home departure and return boundaries for unchained and chained trips', async () => {
        const { router } = fakeRouter();
        // In fakeRouter, Home→A is 10 mi (1200 s = 20 min) and Home→B is 15 mi (1800 s = 30 min).
        const planned = await chainDailyTrips([
            trip('ioniq', 'A', '09:00', '10:00'),
            trip('ioniq', 'B', '10:30', '11:30'), // chained from A (30 min gap < 90 min)
            trip('ioniq', 'A', '15:00', '16:00'), // separate unchained run
        ], { home: HOME, router, maxRoundTripMiles: 300, drivingByJob: driving });

        expect(planned[0].departAt.toPlainTime().toString()).toBe('08:40:00');
        expect(planned[0].returnAt.toPlainTime().toString()).toBe('10:00:00'); // chained into B
        expect(planned[0].returnWallKwh).toBe(0); // non-final chained stop has no return leg
        expect(planned[1].departAt.toPlainTime().toString()).toBe('08:40:00'); // inherits chain home departure
        expect(planned[1].returnAt.toPlainTime().toString()).toBe('12:00:00'); // 30 min drive home from B
        expect(planned[1].returnWallKwh).toBeGreaterThan(0);
        expect(planned[2].departAt.toPlainTime().toString()).toBe('14:40:00'); // 20 min drive out to A
        expect(planned[2].returnAt.toPlainTime().toString()).toBe('16:20:00'); // 20 min drive home from A
        expect(planned[2].returnWallKwh).toBeCloseTo((planned[2].estimatedWallKwh ?? 0) / 2, 1);
    });

    it('honors manual chainOverrides to force chaining across long gaps or separate short gaps', async () => {
        const { router } = fakeRouter();
        const first = trip('ioniq', 'A', '09:00', '10:00');
        const second = trip('ioniq', 'B', '14:00', '15:00'); // 4-hour gap (normally unchained)
        const forcedChain = await chainDailyTrips([first, second], {
            home: HOME,
            router,
            maxRoundTripMiles: 300,
            drivingByJob: driving,
            chainOverrides: new Map([[`${second.eventUidHash}:${second.vehicleJobId}`, true]]),
        });
        // Home→A 10, A→B 5 + B→Home 15 = 30 miles total (chained) instead of 20 + 30 = 50 miles.
        expect(summary(forcedChain)).toEqual([
            ['ioniq', 'At A', 10, false, null],
            ['ioniq', 'At B', 20, true, null],
        ]);
        expect(forcedChain[1].chainOverride).toBe(true);

        const closeSecond = trip('ioniq', 'B', '10:30', '11:30'); // 30-min gap (normally chained)
        const forcedSeparate = await chainDailyTrips([first, closeSecond], {
            home: HOME,
            router,
            maxRoundTripMiles: 300,
            drivingByJob: driving,
            chainOverrides: new Map([[`${closeSecond.eventUidHash}:${closeSecond.vehicleJobId}`, false]]),
        });
        expect(summary(forcedSeparate)).toEqual([
            ['ioniq', 'At A', 20, false, null],
            ['ioniq', 'At B', 30, false, null],
        ]);
        expect(forcedSeparate[1].chainOverride).toBe(false);
    });

    it('chains two stops at the same location with zero leg distance without calling router.leg', async () => {
        const { router } = fakeRouter();
        const failingSamePointRouter: TripRouter = {
            locate: router.locate,
            leg: async (from, to) => {
                if (from.latitude === to.latitude && from.longitude === to.longitude) return null;
                return router.leg(from, to);
            },
        };
        const first = trip('ioniq', 'A', '09:00', '10:00');
        const second = trip('ioniq', 'A', '14:00', '15:00');
        const chained = await chainDailyTrips([first, second], {
            home: HOME,
            router: failingSamePointRouter,
            maxRoundTripMiles: 300,
            drivingByJob: driving,
            chainOverrides: new Map([[`${second.eventUidHash}:${second.vehicleJobId}`, true]]),
        });
        // Home→A 10 mi, A→A 0 mi + A→Home 10 mi = 20 mi total across both events.
        expect(summary(chained)).toEqual([
            ['ioniq', 'At A', 10, false, null],
            ['ioniq', 'At A', 10, true, null],
        ]);
        expect(chained[1].chainOverride).toBe(true);
    });
});
