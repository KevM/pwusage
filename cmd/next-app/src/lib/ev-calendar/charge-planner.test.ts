import { Temporal } from '@js-temporal/polyfill';
import { describe, expect, it } from 'vitest';
import type { SiteLoadProfile } from '../smart-shift-jobs';
import type { SmartShiftLoadTimingDTO, SmartShiftTariffSegmentDTO } from '../smart-shift-wasm';
import { planVehicleCharges } from './charge-planner';
import type { TripForecast } from './ev-calendar-repo';
import type { VehicleCurrentSoc } from './vehicle-soc-repo';

const TZ = 'America/Los_Angeles';

function makeCar(overrides: Partial<SiteLoadProfile['carSettings']> = {}): SiteLoadProfile {
    return {
        id: 'ioniq5',
        name: 'Ioniq 5',
        kind: 'car',
        energyKwh: 30,
        durationHours: 4,
        sortOrder: 0,
        isSelected: true,
        isLastEv: true,
        carSettings: {
            capacityKwh: 77,
            initialStateOfCharge: 45,
            targetStateOfCharge: 80,
            chargingLevel: 'level2',
            efficiencyMiPerKwh: 3.5,
            chargingEfficiency: 0.9,
            comfortFloorPct: 20,
            dailyBaselineMiles: 0,
            ...overrides,
        },
    };
}

function makeTiming(startIso: string, days = 10): SmartShiftLoadTimingDTO {
    const startZdt = Temporal.Instant.from(startIso).toZonedDateTimeISO(TZ).toPlainDate().toZonedDateTime({ timeZone: TZ });
    const segments: SmartShiftTariffSegmentDTO[] = [];

    for (let d = 0; d < days; d += 1) {
        const day = startZdt.add({ days: d });
        const dayOfWeek = day.dayOfWeek; // 6=Sat, 7=Sun
        const offPeakEnd = day.add({ hours: 16 });
        const peakEnd = day.add({ hours: 21 });
        const nightEnd = day.add({ days: 1 });

        const dayBuy = dayOfWeek === 7 ? 0.08 : 0.15;
        const peakBuy = dayOfWeek === 7 ? 0.12 : 0.45;

        segments.push(
            {
                start: Math.floor(day.epochMilliseconds / 1000),
                end: Math.floor(offPeakEnd.epochMilliseconds / 1000),
                periodKey: dayOfWeek === 7 ? 'SUPER_OFF_PEAK' : 'OFF_PEAK',
                name: dayOfWeek === 7 ? 'Super Off-Peak' : 'Off-Peak',
                buyRate: dayBuy,
                sellRate: 0.05,
            },
            {
                start: Math.floor(offPeakEnd.epochMilliseconds / 1000),
                end: Math.floor(peakEnd.epochMilliseconds / 1000),
                periodKey: 'ON_PEAK',
                name: 'On-Peak',
                buyRate: peakBuy,
                sellRate: 0.08,
            },
            {
                start: Math.floor(peakEnd.epochMilliseconds / 1000),
                end: Math.floor(nightEnd.epochMilliseconds / 1000),
                periodKey: dayOfWeek === 7 ? 'SUPER_OFF_PEAK' : 'OFF_PEAK',
                name: dayOfWeek === 7 ? 'Super Off-Peak' : 'Off-Peak',
                buyRate: dayBuy,
                sellRate: 0.05,
            },
        );
    }

    return {
        hasTariff: true,
        hasCycleData: true,
        activeIsCheapest: false,
        periods: [
            { name: 'OFF_PEAK', basis: 'buy', cycleNetExportKwh: 0, isActive: true, buyRate: 0.15, sellRate: 0.05 },
            { name: 'ON_PEAK', basis: 'buy', cycleNetExportKwh: 0, isActive: false, buyRate: 0.45, sellRate: 0.08 },
            { name: 'SUPER_OFF_PEAK', basis: 'buy', cycleNetExportKwh: 0, isActive: false, buyRate: 0.08, sellRate: 0.05 },
        ],
        pricingPeriods: [
            { name: 'OFF_PEAK', basis: 'buy', cycleNetExportKwh: 0, isActive: true, buyRate: 0.15, sellRate: 0.05 },
            { name: 'ON_PEAK', basis: 'buy', cycleNetExportKwh: 0, isActive: false, buyRate: 0.45, sellRate: 0.08 },
            { name: 'SUPER_OFF_PEAK', basis: 'buy', cycleNetExportKwh: 0, isActive: false, buyRate: 0.08, sellRate: 0.05 },
        ],
        tariffTimeline: segments,
        nextCheaper: null,
        nextCheaperPhrase: null,
        nextStartPhraseByKey: {},
    };
}

function makeTrip(id: number, date: string, hour: number, wallKwh: number): TripForecast {
    const start = Temporal.PlainDate.from(date).toZonedDateTime({
        timeZone: TZ,
        plainTime: Temporal.PlainTime.from({ hour, minute: 0 }),
    });
    return {
        id,
        subscriptionId: 'sub-1',
        vehicleJobId: 'ioniq5',
        eventUidHash: `ev-${id}`,
        date,
        startAt: start.toInstant().toString(),
        endAt: start.add({ hours: 1 }).toInstant().toString(),
        displayTitle: `Trip ${id}`,
        distanceMiles: wallKwh * 3.15,
        estimatedWallKwh: wallKwh,
        chainedFromPrevious: false,
        excluded: false,
        skipReason: null,
    };
}

describe('planVehicleCharges', () => {
    it('plans two charges across a heavy driving week and computes savings vs right-before-trip', () => {
        // Sunday morning 2026-12-06 08:00 PST
        const now = new Date('2026-12-06T16:00:00Z');
        const soc: VehicleCurrentSoc = {
            socPct: 40,
            source: 'manual',
            confidence: 'anchored',
            recordedAt: now.toISOString(),
        };
        const trips = [
            makeTrip(1, '2026-12-07', 18, 25), // Mon evening -> crosses floor (40% = 30.8 kWh; 25*0.9=22.5 -> 8.3 < 15.4)
            makeTrip(2, '2026-12-09', 18, 35), // Wed -> second charge needed
            makeTrip(3, '2026-12-11', 18, 35), // Fri -> triggers D2 even after charging to 80%
        ];
        const plan = planVehicleCharges({
            car: makeCar(),
            estimatedSoc: soc,
            trips,
            timing: makeTiming(now.toISOString()),
            context: null,
            intervals: null,
            now,
            billingCycleEndSec: Math.floor(now.getTime() / 1000) + 15 * 86_400,
            timeZone: TZ,
        });

        expect(plan.status).toBe('planned');
        expect(plan.mode).toBe('two_charges');
        expect(plan.charge1).not.toBeNull();
        expect(plan.charge2).not.toBeNull();
        expect(plan.charge1!.periodName).toBe('Super Off-Peak');
        expect(plan.charge1!.estimatedSavings).toBeGreaterThan(0);
        // Headless contract: no per-trip distances, addresses, or coordinates
        expect(JSON.stringify(plan)).not.toContain('distanceMiles');
    });

    it('recommends one big charge in a cheap window when it beats two smaller charges', () => {
        const now = new Date('2026-12-06T16:00:00Z'); // Sunday
        const soc: VehicleCurrentSoc = {
            socPct: 40, // 30.8 kWh; floor = 15.4 kWh
            source: 'manual',
            confidence: 'anchored',
            recordedAt: now.toISOString(),
        };
        const trips = [
            makeTrip(1, '2026-12-07', 18, 22), // Mon 18:00 (20 kWh battery) -> crosses floor -> D1
            makeTrip(2, '2026-12-09', 18, 22), // Wed 18:00 -> covered if charged to 80% on Sunday!
        ];
        const plan = planVehicleCharges({
            car: makeCar(),
            estimatedSoc: soc,
            trips,
            timing: makeTiming(now.toISOString()),
            context: null,
            intervals: null,
            now,
            billingCycleEndSec: Math.floor(now.getTime() / 1000) + 15 * 86_400,
            timeZone: TZ,
        });

        expect(plan.status).toBe('planned');
        expect(plan.mode).toBe('single_big_charge');
        expect(plan.charge1).not.toBeNull();
        expect(plan.charge2).toBeNull();
        expect(plan.avoidedChargeNote).toContain('Charging to 80%');
    });

    it('returns covered when current SoC stays above comfortFloorPct across all 10 days', () => {
        const now = new Date('2026-12-06T16:00:00Z');
        const soc: VehicleCurrentSoc = {
            socPct: 80,
            source: 'manual',
            confidence: 'anchored',
            recordedAt: now.toISOString(),
        };
        const plan = planVehicleCharges({
            car: makeCar(),
            estimatedSoc: soc,
            trips: [makeTrip(1, '2026-12-07', 9, 10)],
            timing: makeTiming(now.toISOString()),
            context: null,
            intervals: null,
            now,
            billingCycleEndSec: Math.floor(now.getTime() / 1000) + 15 * 86_400,
            timeZone: TZ,
        });

        expect(plan.status).toBe('covered');
        expect(plan.coveredDays).toBe(10);
        expect(plan.charge1).toBeNull();
        expect(plan.charge2).toBeNull();
        expect(plan.total10DayWallKwh).toBe(10);
    });

    it('includes dailyBaselineMiles in the 10-day walk', () => {
        const now = new Date('2026-12-06T16:00:00Z');
        const soc: VehicleCurrentSoc = {
            socPct: 45, // 34.65 kWh; floor = 15.4 kWh; headroom = 19.25 kWh
            source: 'manual',
            confidence: 'anchored',
            recordedAt: now.toISOString(),
        };
        // 35 mi/day @ 3.5 mi/kWh = 10 kWh battery/day -> crosses 15.4 kWh on day 2!
        const plan = planVehicleCharges({
            car: makeCar({ dailyBaselineMiles: 35 }),
            estimatedSoc: soc,
            trips: [],
            timing: makeTiming(now.toISOString()),
            context: null,
            intervals: null,
            now,
            billingCycleEndSec: Math.floor(now.getTime() / 1000) + 15 * 86_400,
            timeZone: TZ,
        });

        expect(plan.status).toBe('planned');
        expect(plan.charge1).not.toBeNull();
        expect(plan.total10DayWallKwh).toBeGreaterThan(90);
    });

    it('returns missing_efficiency when efficiencyMiPerKwh is unset', () => {
        const now = new Date('2026-12-06T16:00:00Z');
        const soc: VehicleCurrentSoc = {
            socPct: 50,
            source: 'manual',
            confidence: 'anchored',
            recordedAt: now.toISOString(),
        };
        const plan = planVehicleCharges({
            car: makeCar({ efficiencyMiPerKwh: null }),
            estimatedSoc: soc,
            trips: [],
            timing: makeTiming(now.toISOString()),
            context: null,
            intervals: null,
            now,
            billingCycleEndSec: Math.floor(now.getTime() / 1000) + 15 * 86_400,
            timeZone: TZ,
        });

        expect(plan.status).toBe('missing_efficiency');
        expect(plan.charge1).toBeNull();
    });

    it('waits for intervening driving headroom before scheduling Charge 2 under flat rates', () => {
        const now = new Date('2026-12-06T16:00:00Z'); // Sunday 10 AM CST
        const flatTiming: SmartShiftLoadTimingDTO = {
            hasTariff: true,
            hasCycleData: true,
            activeIsCheapest: true,
            periods: [],
            pricingPeriods: [],
            tariffTimeline: [
                {
                    start: Math.floor(now.getTime() / 1000) - 3600,
                    end: Math.floor(now.getTime() / 1000) + 12 * 86_400,
                    periodKey: 'FLAT',
                    tariffName: 'Flat',
                    name: 'Flat',
                    buyRate: 0.15,
                    sellRate: 0.04,
                },
            ],
            nextCheaper: null,
            nextCheaperPhrase: null,
            nextStartPhraseByKey: {},
        };
        const soc: VehicleCurrentSoc = {
            socPct: 40, // 30.8 kWh on 77 kWh battery; target 80% = 61.6 kWh (+30.8)
            source: 'manual',
            confidence: 'anchored',
            recordedAt: now.toISOString(),
        };
        const mondayTrip = makeTrip(1, '2026-12-07', 8, 30); // Monday 8 AM CST: 27 kWh battery
        const plan = planVehicleCharges({
            car: makeCar({ capacityKwh: 77, initialStateOfCharge: 40, targetStateOfCharge: 80 }),
            estimatedSoc: soc,
            trips: [
                mondayTrip,
                makeTrip(2, '2026-12-09', 8, 35), // Wednesday 8 AM CST: 31.5 kWh battery -> D2
            ],
            timing: flatTiming,
            context: null,
            intervals: null,
            now,
            billingCycleEndSec: Math.floor(now.getTime() / 1000) + 15 * 86_400,
            timeZone: TZ,
        });

        expect(plan.status).toBe('planned');
        expect(plan.charge1).not.toBeNull();
        expect(plan.charge2).not.toBeNull();
        // Charge 2 must not start back-to-back on Sunday before Monday's trip creates battery headroom.
        expect(Date.parse(plan.charge2!.startAt)).toBeGreaterThanOrEqual(Date.parse(mondayTrip.endAt));
        expect(Date.parse(plan.charge2!.endAt)).toBeLessThanOrEqual(Date.parse(plan.charge2!.deadlineAt));
    });

    it('returns insufficient_time when a Level 1 charge cannot finish before departure', () => {
        const now = new Date('2026-12-07T13:00:00Z');
        const soc: VehicleCurrentSoc = {
            socPct: 25,
            source: 'manual',
            confidence: 'anchored',
            recordedAt: now.toISOString(),
        };
        const plan = planVehicleCharges({
            car: makeCar({ chargingLevel: 'level1', capacityKwh: 77, initialStateOfCharge: 25, targetStateOfCharge: 80 }),
            estimatedSoc: soc,
            trips: [
                makeTrip(1, '2026-12-07', 8, 30), // 8 AM CST = 14:00Z, 1 hour away; Level 1 adds at most 1.5 kWh
            ],
            timing: makeTiming(now.toISOString()),
            context: null,
            intervals: null,
            now,
            billingCycleEndSec: Math.floor(now.getTime() / 1000) + 15 * 86_400,
            timeZone: TZ,
        });

        expect(plan.status).toBe('insufficient_time');
        expect(plan.charge1).toBeNull();
    });

    it('returns exceeds_capacity when a single day of driving exceeds a full battery above the comfort floor', () => {
        const now = new Date('2026-12-06T16:00:00Z');
        const soc: VehicleCurrentSoc = {
            socPct: 40,
            source: 'manual',
            confidence: 'anchored',
            recordedAt: now.toISOString(),
        };
        // 60 kWh car, 20% floor (12 kWh), 240 mi @ 3 mi/kWh = 80 kWh battery (88.9 wall kWh @ 90%).
        const plan = planVehicleCharges({
            car: makeCar({
                capacityKwh: 60,
                initialStateOfCharge: 40,
                targetStateOfCharge: 80,
                efficiencyMiPerKwh: 3,
                comfortFloorPct: 20,
            }),
            estimatedSoc: soc,
            trips: [
                makeTrip(1, '2026-12-07', 8, 88.9),
            ],
            timing: makeTiming(now.toISOString()),
            context: null,
            intervals: null,
            now,
            billingCycleEndSec: Math.floor(now.getTime() / 1000) + 15 * 86_400,
            timeZone: TZ,
        });

        expect(plan.status).toBe('exceeds_capacity');
        expect(plan.charge1).toBeNull();
    });

    it('plans a future charge for a currently full car after intervening trips create headroom', () => {
        const now = new Date('2026-12-06T16:00:00Z');
        const soc: VehicleCurrentSoc = {
            socPct: 100, // 60 kWh full
            source: 'manual',
            confidence: 'anchored',
            recordedAt: now.toISOString(),
        };
        const plan = planVehicleCharges({
            car: makeCar({ capacityKwh: 60, initialStateOfCharge: 100, targetStateOfCharge: 80, comfortFloorPct: 20 }),
            estimatedSoc: soc,
            trips: [
                makeTrip(1, '2026-12-07', 8, 22.2), // day 1: ~20 kWh battery
                makeTrip(2, '2026-12-09', 8, 22.2), // day 3: ~20 kWh battery -> 20 kWh left
                makeTrip(3, '2026-12-11', 8, 22.2), // day 5: ~20 kWh battery -> dips below 12 kWh floor
            ],
            timing: makeTiming(now.toISOString()),
            context: null,
            intervals: null,
            now,
            billingCycleEndSec: Math.floor(now.getTime() / 1000) + 15 * 86_400,
            timeZone: TZ,
        });

        expect(plan.status).toBe('planned');
        expect(plan.charge1).not.toBeNull();
        expect(plan.charge1!.wallKwh).toBeGreaterThan(20);
        expect(Date.parse(plan.charge1!.startAt)).toBeGreaterThanOrEqual(Date.parse('2026-12-08T00:00:00Z'));
    });

    it('prices each overlapping tariff segment using its own rate when periodKey rates change', () => {
        const now = new Date('2026-12-06T16:00:00Z');
        const nowSec = Math.floor(now.getTime() / 1000);
        const steppingTiming: SmartShiftLoadTimingDTO = {
            hasTariff: true,
            hasCycleData: true,
            activeIsCheapest: true,
            periods: [],
            pricingPeriods: [],
            tariffTimeline: [
                {
                    start: nowSec - 3600,
                    end: nowSec + 8 * 3600,
                    periodKey: 'OFF_PEAK',
                    tariffName: 'Plan A',
                    name: 'Off-Peak',
                    buyRate: 0.40,
                    sellRate: 0.04,
                },
                {
                    start: nowSec + 8 * 3600,
                    end: nowSec + 10 * 86_400,
                    periodKey: 'OFF_PEAK',
                    tariffName: 'Plan B',
                    name: 'Off-Peak',
                    buyRate: 0.10,
                    sellRate: 0.04,
                },
            ],
            nextCheaper: null,
            nextCheaperPhrase: null,
            nextStartPhraseByKey: {},
        };
        const soc: VehicleCurrentSoc = {
            socPct: 35,
            source: 'manual',
            confidence: 'anchored',
            recordedAt: now.toISOString(),
        };
        const plan = planVehicleCharges({
            car: makeCar({ capacityKwh: 60, initialStateOfCharge: 35, targetStateOfCharge: 80 }),
            estimatedSoc: soc,
            trips: [makeTrip(1, '2026-12-08', 8, 30)],
            timing: steppingTiming,
            context: null,
            intervals: null,
            now,
            billingCycleEndSec: nowSec + 15 * 86_400,
            timeZone: TZ,
        });

        expect(plan.status).toBe('planned');
        expect(plan.charge1).not.toBeNull();
        expect(Date.parse(plan.charge1!.startAt)).toBeGreaterThanOrEqual((nowSec + 8 * 3600) * 1000);
        expect(plan.charge1!.estimatedCost).toBeLessThan(4);
    });

    it('shares export cushion banks across multiple vehicles so cushions are not double-spent', () => {
        const now = new Date('2026-12-06T16:00:00Z');
        const nowSec = Math.floor(now.getTime() / 1000);
        const baseTiming = makeTiming(now.toISOString());
        const timingWithCushion: SmartShiftLoadTimingDTO = {
            ...baseTiming,
            periods: baseTiming.periods.map(p => (
                p.name === 'SUPER_OFF_PEAK'
                    ? { ...p, basis: 'sell' as const, cycleNetExportKwh: 30 }
                    : p
            )),
            pricingPeriods: baseTiming.pricingPeriods.map(p => (
                p.name === 'SUPER_OFF_PEAK'
                    ? { ...p, basis: 'sell' as const, cycleNetExportKwh: 30 }
                    : p
            )),
        };
        const sharedBanksRef: { current: Map<string, number> | null } = { current: null };
        const soc: VehicleCurrentSoc = {
            socPct: 45,
            source: 'manual',
            confidence: 'anchored',
            recordedAt: now.toISOString(),
        };
        const car1 = planVehicleCharges({
            car: makeCar({ capacityKwh: 60, initialStateOfCharge: 45, targetStateOfCharge: 80 }),
            estimatedSoc: soc,
            trips: [makeTrip(1, '2026-12-07', 8, 25)],
            timing: timingWithCushion,
            context: null,
            intervals: null,
            now,
            billingCycleEndSec: nowSec + 15 * 86_400,
            timeZone: TZ,
            sharedBanksRef,
        });
        const car2 = planVehicleCharges({
            car: { ...makeCar({ capacityKwh: 60, initialStateOfCharge: 45, targetStateOfCharge: 80 }), id: 'car2' },
            estimatedSoc: soc,
            trips: [{ ...makeTrip(2, '2026-12-07', 8, 25), vehicleJobId: 'car2' }],
            timing: timingWithCushion,
            context: null,
            intervals: null,
            now,
            billingCycleEndSec: nowSec + 15 * 86_400,
            timeZone: TZ,
            sharedBanksRef,
        });

        const totalCushion = (car1.charge1?.exportCushionKwh ?? 0) + (car2.charge1?.exportCushionKwh ?? 0);
        expect(totalCushion).toBeLessThanOrEqual(30.1);
    });

    it('does not spend current-cycle export cushion on sessions after billingCycleEndSec', () => {
        const now = new Date('2026-12-06T16:00:00Z');
        // Billing cycle ends Dec 7 06:00Z; car is full until Dec 9 so Charge 1 must run after Dec 7.
        const cycleEndSec = Math.floor(Date.parse('2026-12-07T06:00:00Z') / 1000);
        const baseTiming = makeTiming(now.toISOString());
        const timingWithCushion: SmartShiftLoadTimingDTO = {
            ...baseTiming,
            periods: baseTiming.periods.map(p => ({ ...p, basis: 'sell' as const, cycleNetExportKwh: 100 })),
            pricingPeriods: baseTiming.pricingPeriods.map(p => ({ ...p, basis: 'sell' as const, cycleNetExportKwh: 100 })),
        };
        const soc: VehicleCurrentSoc = {
            socPct: 100,
            source: 'manual',
            confidence: 'anchored',
            recordedAt: now.toISOString(),
        };
        const plan = planVehicleCharges({
            car: makeCar({ capacityKwh: 60, initialStateOfCharge: 100, targetStateOfCharge: 80, comfortFloorPct: 20 }),
            estimatedSoc: soc,
            trips: [
                makeTrip(1, '2026-12-08', 8, 22.2),
                makeTrip(2, '2026-12-09', 8, 22.2),
                makeTrip(3, '2026-12-10', 8, 22.2),
            ],
            timing: timingWithCushion,
            context: null,
            intervals: null,
            now,
            billingCycleEndSec: cycleEndSec,
            timeZone: TZ,
        });

        expect(plan.status).toBe('planned');
        expect(plan.charge1).not.toBeNull();
        expect(Date.parse(plan.charge1!.startAt)).toBeGreaterThanOrEqual(cycleEndSec * 1000);
        expect(plan.charge1!.exportCushionKwh).toBe(0);
    });

    it('plans a feasible recovery charge when SoC is already below floor after 08:00 with no trips today', () => {
        const now = new Date('2026-12-06T18:00:00Z'); // noon CST
        const soc: VehicleCurrentSoc = {
            socPct: 15,
            source: 'manual',
            confidence: 'anchored',
            recordedAt: now.toISOString(),
        };
        const plan = planVehicleCharges({
            car: makeCar({ capacityKwh: 60, initialStateOfCharge: 15, targetStateOfCharge: 80, comfortFloorPct: 20 }),
            estimatedSoc: soc,
            trips: [makeTrip(1, '2026-12-07', 8, 15)],
            timing: makeTiming(now.toISOString()),
            context: null,
            intervals: null,
            now,
            billingCycleEndSec: Math.floor(now.getTime() / 1000) + 15 * 86_400,
            timeZone: TZ,
        });

        expect(plan.status).toBe('planned');
        expect(plan.charge1).not.toBeNull();
    });

    it('excludes charging windows that overlap a known calendar trip', () => {
        const now = new Date('2026-12-07T12:00:00Z'); // Monday 6 AM CST
        const tripStart = new Date('2026-12-07T15:00:00Z'); // Monday 9 AM CST
        const tripEnd = new Date('2026-12-07T23:00:00Z'); // Monday 5 PM CST
        const cheapDuringTrip: SmartShiftLoadTimingDTO = {
            hasTariff: true,
            hasCycleData: true,
            activeIsCheapest: false,
            periods: [],
            pricingPeriods: [],
            tariffTimeline: [
                {
                    start: Math.floor(now.getTime() / 1000) - 3600,
                    end: Math.floor(tripStart.getTime() / 1000) + 3600,
                    periodKey: 'REGULAR',
                    tariffName: 'Plan',
                    name: 'Regular',
                    buyRate: 0.25,
                    sellRate: 0.04,
                },
                {
                    // Cheapest window is strictly inside the Monday 9–5 trip.
                    start: Math.floor(tripStart.getTime() / 1000) + 3600,
                    end: Math.floor(tripEnd.getTime() / 1000) - 3600,
                    periodKey: 'CHEAP',
                    tariffName: 'Plan',
                    name: 'Super Off-Peak',
                    buyRate: 0.05,
                    sellRate: 0.04,
                },
                {
                    start: Math.floor(tripEnd.getTime() / 1000) - 3600,
                    end: Math.floor(now.getTime() / 1000) + 10 * 86_400,
                    periodKey: 'REGULAR',
                    tariffName: 'Plan',
                    name: 'Regular',
                    buyRate: 0.25,
                    sellRate: 0.04,
                },
            ],
            nextCheaper: null,
            nextCheaperPhrase: null,
            nextStartPhraseByKey: {},
        };
        const soc: VehicleCurrentSoc = {
            socPct: 50,
            source: 'manual',
            confidence: 'anchored',
            recordedAt: now.toISOString(),
        };
        const mondayTrip: TripForecast = {
            ...makeTrip(1, '2026-12-07', 9, 10),
            startAt: tripStart.toISOString(),
            endAt: tripEnd.toISOString(),
        };
        const plan = planVehicleCharges({
            car: makeCar({ capacityKwh: 60, initialStateOfCharge: 50, targetStateOfCharge: 80 }),
            estimatedSoc: soc,
            trips: [mondayTrip, makeTrip(2, '2026-12-09', 8, 30)],
            timing: cheapDuringTrip,
            context: null,
            intervals: null,
            now,
            billingCycleEndSec: Math.floor(now.getTime() / 1000) + 15 * 86_400,
            timeZone: TZ,
        });

        expect(plan.status).toBe('planned');
        expect(plan.charge1).not.toBeNull();
        const cStart = Date.parse(plan.charge1!.startAt);
        const cEnd = Date.parse(plan.charge1!.endAt);
        // Charge window must not overlap [tripStart, tripEnd].
        expect(cEnd <= tripStart.getTime() || cStart >= tripEnd.getTime()).toBe(true);
    });

    it('falls back to a feasible smaller charge when away intervals prevent a full top-up', () => {
        const now = new Date('2026-12-07T12:00:00Z'); // Monday 6 AM CST
        const mondayTripStart = new Date('2026-12-07T14:00:00Z'); // Monday 8 AM CST
        const mondayTripEnd = new Date('2026-12-07T23:00:00Z'); // Monday 5 PM CST
        const soc: VehicleCurrentSoc = {
            socPct: 50,
            source: 'manual',
            confidence: 'anchored',
            recordedAt: now.toISOString(),
        };
        const mondayTrip: TripForecast = {
            ...makeTrip(1, '2026-12-07', 8, 10),
            startAt: mondayTripStart.toISOString(),
            endAt: mondayTripEnd.toISOString(),
        };
        const tuesdayTrip = makeTrip(2, '2026-12-08', 8, 12);
        const plan = planVehicleCharges({
            car: makeCar({
                capacityKwh: 60,
                initialStateOfCharge: 50,
                targetStateOfCharge: 100,
                comfortFloorPct: 20,
                chargingLevel: 'level1',
            }),
            estimatedSoc: soc,
            trips: [mondayTrip, tuesdayTrip],
            timing: makeTiming(now.toISOString()),
            context: null,
            intervals: null,
            now,
            billingCycleEndSec: Math.floor(now.getTime() / 1000) + 15 * 86_400,
            timeZone: TZ,
        });

        expect(plan.status).toBe('planned');
        expect(plan.charge1).not.toBeNull();
        const cStart = Date.parse(plan.charge1!.startAt);
        const cEnd = Date.parse(plan.charge1!.endAt);
        expect(cEnd <= mondayTripStart.getTime() || cStart >= mondayTripEnd.getTime()).toBe(true);
        expect(cEnd).toBeLessThanOrEqual(Date.parse(tuesdayTrip.startAt));
    });

    it('releases battery headroom when an afternoon trip finishes for an overnight second charge', () => {
        const now = new Date('2026-12-07T06:00:00Z'); // Monday midnight CST
        const mondayTripStart = new Date('2026-12-07T14:00:00Z'); // Monday 8 AM CST
        const mondayTripEnd = new Date('2026-12-07T23:00:00Z'); // Monday 5 PM CST
        const tuesdayTripStart = new Date('2026-12-08T10:00:00Z'); // Tuesday 4 AM CST
        const tuesdayTripEnd = new Date('2026-12-08T12:00:00Z'); // Tuesday 6 AM CST
        const soc: VehicleCurrentSoc = {
            socPct: 50,
            source: 'manual',
            confidence: 'anchored',
            recordedAt: now.toISOString(),
        };
        const mondayTrip: TripForecast = {
            ...makeTrip(1, '2026-12-07', 8, 40),
            startAt: mondayTripStart.toISOString(),
            endAt: mondayTripEnd.toISOString(),
        };
        const tuesdayTrip: TripForecast = {
            ...makeTrip(2, '2026-12-08', 4, 16),
            startAt: tuesdayTripStart.toISOString(),
            endAt: tuesdayTripEnd.toISOString(),
        };
        const plan = planVehicleCharges({
            car: makeCar({
                capacityKwh: 60,
                initialStateOfCharge: 50,
                targetStateOfCharge: 100,
                comfortFloorPct: 20,
                chargingLevel: 'level2',
            }),
            estimatedSoc: soc,
            trips: [mondayTrip, tuesdayTrip],
            timing: makeTiming(now.toISOString()),
            context: null,
            intervals: null,
            now,
            billingCycleEndSec: Math.floor(now.getTime() / 1000) + 15 * 86_400,
            timeZone: TZ,
        });

        expect(plan.status).toBe('planned');
        expect(plan.mode).toBe('two_charges');
        expect(plan.charge1).not.toBeNull();
        expect(plan.charge2).not.toBeNull();
        expect(Date.parse(plan.charge2!.startAt)).toBeGreaterThanOrEqual(mondayTripEnd.getTime());
        expect(Date.parse(plan.charge2!.endAt)).toBeLessThanOrEqual(tuesdayTripStart.getTime());
    });

    it('falls back to a feasible smaller second charge when the full target top-up cannot fit between trips', () => {
        const now = new Date('2026-12-06T06:00:00Z'); // Sunday midnight CST
        const mondayTripStart = new Date('2026-12-07T14:00:00Z'); // Monday 8 AM CST
        const mondayTripEnd = new Date('2026-12-07T23:00:00Z'); // Monday 5 PM CST
        const tuesdayTripStart = new Date('2026-12-08T14:00:00Z'); // Tuesday 8 AM CST
        const tuesdayTripEnd = new Date('2026-12-08T23:00:00Z'); // Tuesday 5 PM CST
        const soc: VehicleCurrentSoc = {
            socPct: 50,
            source: 'manual',
            confidence: 'anchored',
            recordedAt: now.toISOString(),
        };
        const mondayTrip: TripForecast = {
            ...makeTrip(1, '2026-12-07', 8, 40),
            startAt: mondayTripStart.toISOString(),
            endAt: mondayTripEnd.toISOString(),
        };
        const tuesdayTrip: TripForecast = {
            ...makeTrip(2, '2026-12-08', 8, 20),
            startAt: tuesdayTripStart.toISOString(),
            endAt: tuesdayTripEnd.toISOString(),
        };
        const plan = planVehicleCharges({
            car: makeCar({
                capacityKwh: 60,
                initialStateOfCharge: 50,
                targetStateOfCharge: 100,
                comfortFloorPct: 20,
                chargingLevel: 'level1',
            }),
            estimatedSoc: soc,
            trips: [mondayTrip, tuesdayTrip],
            timing: makeTiming(now.toISOString()),
            context: null,
            intervals: null,
            now,
            billingCycleEndSec: Math.floor(now.getTime() / 1000) + 15 * 86_400,
            timeZone: TZ,
        });

        expect(plan.status).toBe('planned');
        expect(plan.mode).toBe('two_charges');
        expect(plan.charge1).not.toBeNull();
        expect(plan.charge2).not.toBeNull();
        expect(Date.parse(plan.charge2!.startAt)).toBeGreaterThanOrEqual(mondayTripEnd.getTime());
        expect(Date.parse(plan.charge2!.endAt)).toBeLessThanOrEqual(tuesdayTripStart.getTime());
    });

    it('keeps export-cushion banks separate across differently named tariffs', () => {
        const now = new Date('2026-12-06T16:00:00Z');
        const nowSec = Math.floor(now.getTime() / 1000);
        const switchSec = Math.floor(Date.parse('2026-12-07T06:00:00Z') / 1000);
        const multiTariffTiming: SmartShiftLoadTimingDTO = {
            hasTariff: true,
            hasCycleData: true,
            activeIsCheapest: false,
            periods: [{
                name: 'OFF_PEAK',
                buyRate: 0.20,
                sellRate: 0.05,
                cycleNetExportKwh: 100,
                basis: 'sell',
                isActive: true,
            }],
            pricingPeriods: [{
                name: 'OFF_PEAK',
                buyRate: 0.20,
                sellRate: 0.05,
                cycleNetExportKwh: 100,
                basis: 'sell',
                isActive: true,
            }],
            tariffTimeline: [
                {
                    start: nowSec - 3600,
                    end: switchSec,
                    periodKey: 'OFF_PEAK',
                    tariffName: 'Old Plan',
                    name: 'Off-Peak',
                    buyRate: 0.20,
                    sellRate: 0.05,
                },
                {
                    start: switchSec,
                    end: nowSec + 10 * 86_400,
                    periodKey: 'OFF_PEAK',
                    tariffName: 'New Plan',
                    name: 'Off-Peak',
                    buyRate: 0.50,
                    sellRate: 0.05,
                },
            ],
            nextCheaper: null,
            nextCheaperPhrase: null,
            nextStartPhraseByKey: {},
        };
        const soc: VehicleCurrentSoc = {
            socPct: 100,
            source: 'manual',
            confidence: 'anchored',
            recordedAt: now.toISOString(),
        };
        // Full car cannot charge until after Dec 8 trip creates headroom (under New Plan).
        const plan = planVehicleCharges({
            car: makeCar({ capacityKwh: 60, initialStateOfCharge: 100, targetStateOfCharge: 80, comfortFloorPct: 20 }),
            estimatedSoc: soc,
            trips: [
                makeTrip(1, '2026-12-08', 8, 22.2),
                makeTrip(2, '2026-12-09', 8, 22.2),
                makeTrip(3, '2026-12-10', 8, 22.2),
            ],
            timing: multiTariffTiming,
            context: null,
            intervals: null,
            now,
            billingCycleEndSec: nowSec + 15 * 86_400,
            timeZone: TZ,
        });

        expect(plan.status).toBe('planned');
        expect(plan.charge1).not.toBeNull();
        expect(Date.parse(plan.charge1!.startAt)).toBeGreaterThanOrEqual(switchSec * 1000);
        // Old Plan's 100 kWh export cushion must not apply under New Plan.
        expect(plan.charge1!.exportCushionKwh).toBe(0);
    });

    it('carries unfinished overnight trips into today demand and away intervals', () => {
        const now = new Date('2026-12-07T06:00:00Z'); // Monday midnight CST
        const overnightStart = new Date('2026-12-07T04:00:00Z'); // Sunday 10 PM CST
        const overnightEnd = new Date('2026-12-07T13:00:00Z'); // Monday 7 AM CST
        const overnightTrip: TripForecast = {
            ...makeTrip(1, '2026-12-06', 22, 20),
            startAt: overnightStart.toISOString(),
            endAt: overnightEnd.toISOString(),
        };
        const tuesdayTrip = makeTrip(2, '2026-12-08', 8, 25);
        const soc: VehicleCurrentSoc = {
            socPct: 50,
            source: 'manual',
            confidence: 'anchored',
            recordedAt: '2026-12-07T00:00:00Z',
        };
        const plan = planVehicleCharges({
            car: makeCar({ capacityKwh: 60, initialStateOfCharge: 50, targetStateOfCharge: 80, comfortFloorPct: 20 }),
            estimatedSoc: soc,
            trips: [overnightTrip, tuesdayTrip],
            timing: makeTiming(now.toISOString()),
            context: null,
            intervals: null,
            now,
            billingCycleEndSec: Math.floor(now.getTime() / 1000) + 15 * 86_400,
            timeZone: TZ,
        });

        expect(plan.status).toBe('planned');
        expect(plan.charge1).not.toBeNull();
        expect(plan.total10DayWallKwh).toBeCloseTo(45, 1);
        expect(Date.parse(plan.charge1!.startAt)).toBeGreaterThanOrEqual(overnightEnd.getTime());
    });

    it('merges chained events into a single continuous away interval', () => {
        const now = new Date('2026-12-07T12:00:00Z'); // Monday 6 AM CST
        const leg1Start = new Date('2026-12-07T15:00:00Z'); // Monday 9 AM CST
        const leg1End = new Date('2026-12-07T16:00:00Z'); // Monday 10 AM CST
        const leg2Start = new Date('2026-12-07T17:00:00Z'); // Monday 11 AM CST
        const leg2End = new Date('2026-12-07T18:00:00Z'); // Monday 12 PM CST
        const cheapInGap: SmartShiftLoadTimingDTO = {
            hasTariff: true,
            hasCycleData: true,
            activeIsCheapest: false,
            periods: [],
            pricingPeriods: [],
            tariffTimeline: [
                {
                    start: Math.floor(now.getTime() / 1000) - 3600,
                    end: Math.floor(leg1End.getTime() / 1000),
                    periodKey: 'REGULAR',
                    tariffName: 'Plan',
                    name: 'Regular',
                    buyRate: 0.25,
                    sellRate: 0.04,
                },
                {
                    // Cheapest window falls strictly in the 10–11 AM gap between chained stops.
                    start: Math.floor(leg1End.getTime() / 1000),
                    end: Math.floor(leg2Start.getTime() / 1000),
                    periodKey: 'CHEAP',
                    tariffName: 'Plan',
                    name: 'Super Off-Peak',
                    buyRate: 0.05,
                    sellRate: 0.04,
                },
                {
                    start: Math.floor(leg2Start.getTime() / 1000),
                    end: Math.floor(now.getTime() / 1000) + 10 * 86_400,
                    periodKey: 'REGULAR',
                    tariffName: 'Plan',
                    name: 'Regular',
                    buyRate: 0.25,
                    sellRate: 0.04,
                },
            ],
            nextCheaper: null,
            nextCheaperPhrase: null,
            nextStartPhraseByKey: {},
        };
        const soc: VehicleCurrentSoc = {
            socPct: 50,
            source: 'manual',
            confidence: 'anchored',
            recordedAt: now.toISOString(),
        };
        const leg1: TripForecast = {
            ...makeTrip(1, '2026-12-07', 9, 5),
            startAt: leg1Start.toISOString(),
            endAt: leg1End.toISOString(),
            chainedFromPrevious: false,
        };
        const leg2: TripForecast = {
            ...makeTrip(2, '2026-12-07', 11, 5),
            startAt: leg2Start.toISOString(),
            endAt: leg2End.toISOString(),
            chainedFromPrevious: true,
        };
        const plan = planVehicleCharges({
            car: makeCar({ capacityKwh: 60, initialStateOfCharge: 50, targetStateOfCharge: 60 }),
            estimatedSoc: soc,
            trips: [leg1, leg2, makeTrip(3, '2026-12-09', 8, 30)],
            timing: cheapInGap,
            context: null,
            intervals: null,
            now,
            billingCycleEndSec: Math.floor(now.getTime() / 1000) + 15 * 86_400,
            timeZone: TZ,
        });

        expect(plan.status).toBe('planned');
        expect(plan.charge1).not.toBeNull();
        const cStart = Date.parse(plan.charge1!.startAt);
        const cEnd = Date.parse(plan.charge1!.endAt);
        expect(cEnd <= leg1Start.getTime() || cStart >= leg2End.getTime()).toBe(true);
    });

    it('plans a same-day second charge between two unchained trips instead of returning exceeds_capacity', () => {
        const now = new Date('2026-12-07T06:00:00Z'); // Monday midnight CST
        const morningStart = new Date('2026-12-07T14:00:00Z'); // Monday 8 AM CST
        const morningEnd = new Date('2026-12-07T15:00:00Z'); // Monday 9 AM CST
        const eveningStart = new Date('2026-12-08T00:00:00Z'); // Monday 6 PM CST
        const eveningEnd = new Date('2026-12-08T01:00:00Z'); // Monday 7 PM CST
        const morningTrip: TripForecast = {
            ...makeTrip(1, '2026-12-07', 8, 40),
            startAt: morningStart.toISOString(),
            endAt: morningEnd.toISOString(),
            chainedFromPrevious: false,
        };
        const eveningTrip: TripForecast = {
            ...makeTrip(2, '2026-12-07', 18, 20),
            startAt: eveningStart.toISOString(),
            endAt: eveningEnd.toISOString(),
            chainedFromPrevious: false,
        };
        const soc: VehicleCurrentSoc = {
            socPct: 50,
            source: 'manual',
            confidence: 'anchored',
            recordedAt: now.toISOString(),
        };
        const plan = planVehicleCharges({
            car: makeCar({
                capacityKwh: 60,
                initialStateOfCharge: 50,
                targetStateOfCharge: 100,
                comfortFloorPct: 20,
                chargingLevel: 'level2',
            }),
            estimatedSoc: soc,
            trips: [morningTrip, eveningTrip],
            timing: makeTiming(now.toISOString()),
            context: null,
            intervals: null,
            now,
            billingCycleEndSec: Math.floor(now.getTime() / 1000) + 15 * 86_400,
            timeZone: TZ,
        });

        expect(plan.status).toBe('planned');
        expect(plan.mode).toBe('two_charges');
        expect(plan.charge1).not.toBeNull();
        expect(plan.charge2).not.toBeNull();
        expect(Date.parse(plan.charge1!.endAt)).toBeLessThanOrEqual(morningStart.getTime());
        expect(Date.parse(plan.charge2!.startAt)).toBeGreaterThanOrEqual(morningEnd.getTime());
        expect(Date.parse(plan.charge2!.endAt)).toBeLessThanOrEqual(eveningStart.getTime());
    });

    it('includes outbound and return travel time in vehicle-away boundaries and departure deadlines', () => {
        // Sunday 20:00 local; Monday & Tuesday 08:00-17:00 events with 45-min drives each way.
        const now = new Date('2026-12-07T04:00:00Z'); // Sun 20:00 PST
        const monDepart = new Date('2026-12-07T15:15:00Z'); // Mon 07:15 PST
        const monStart = new Date('2026-12-07T16:00:00Z');  // Mon 08:00 PST
        const monEnd = new Date('2026-12-08T01:00:00Z');    // Mon 17:00 PST
        const monReturn = new Date('2026-12-08T01:45:00Z'); // Mon 17:45 PST
        const tueDepart = new Date('2026-12-08T15:15:00Z'); // Tue 07:15 PST
        const tueStart = new Date('2026-12-08T16:00:00Z');  // Tue 08:00 PST
        const tueEnd = new Date('2026-12-09T01:00:00Z');    // Tue 17:00 PST
        const tueReturn = new Date('2026-12-09T01:45:00Z'); // Tue 17:45 PST

        const mondayTrip: TripForecast = {
            ...makeTrip(41, '2026-12-07', 8, 40),
            startAt: monStart.toISOString(),
            endAt: monEnd.toISOString(),
            departAt: monDepart.toISOString(),
            returnAt: monReturn.toISOString(),
        };
        const tuesdayTrip: TripForecast = {
            ...makeTrip(42, '2026-12-08', 8, 20),
            startAt: tueStart.toISOString(),
            endAt: tueEnd.toISOString(),
            departAt: tueDepart.toISOString(),
            returnAt: tueReturn.toISOString(),
        };
        const soc: VehicleCurrentSoc = {
            socPct: 50,
            source: 'manual',
            confidence: 'anchored',
            recordedAt: now.toISOString(),
        };
        const plan = planVehicleCharges({
            car: makeCar({
                capacityKwh: 60,
                initialStateOfCharge: 50,
                targetStateOfCharge: 100,
                comfortFloorPct: 20,
                chargingLevel: 'level2',
            }),
            estimatedSoc: soc,
            trips: [mondayTrip, tuesdayTrip],
            timing: makeTiming(now.toISOString()),
            context: null,
            intervals: null,
            now,
            billingCycleEndSec: Math.floor(now.getTime() / 1000) + 15 * 86_400,
            timeZone: TZ,
        });

        expect(plan.status).toBe('planned');
        expect(plan.charge1).not.toBeNull();
        expect(plan.charge2).not.toBeNull();
        // Charge 1 finishes before Monday's outbound departure (07:15), not event start (08:00).
        expect(Date.parse(plan.charge1!.deadlineAt)).toBe(monDepart.getTime());
        expect(Date.parse(plan.charge1!.endAt)).toBeLessThanOrEqual(monDepart.getTime());
        // Charge 2 starts at or after Monday's return home (17:45), not event end (17:00).
        expect(Date.parse(plan.charge2!.startAt)).toBeGreaterThanOrEqual(monReturn.getTime());
        // Charge 2 finishes before Tuesday's outbound departure (07:15).
        expect(Date.parse(plan.charge2!.deadlineAt)).toBe(tueDepart.getTime());
        expect(Date.parse(plan.charge2!.endAt)).toBeLessThanOrEqual(tueDepart.getTime());
    });

    it('calculates Charge 2 SoC percentages at its selected start time when scheduled before intervening driving', () => {
        // UTC on Dec 6; 60 kWh car at 50%, 80% target, 20% floor; Dec 7-9 morning trips (25/5/10 wall-kWh);
        // rates drop after the Dec 7 morning trip so Charge 2 is scheduled on Dec 7 at 09:00 before Dec 8's trip.
        const now = new Date('2026-12-06T12:00:00Z');
        const rateDropSec = Math.floor(Date.parse('2026-12-07T09:00:00Z') / 1000);
        const horizonEndSec = Math.floor(Date.parse('2026-12-20T00:00:00Z') / 1000);
        const timing: SmartShiftLoadTimingDTO = {
            hasTariff: true,
            hasCycleData: true,
            activeIsCheapest: false,
            periods: [
                { name: 'ON_PEAK', basis: 'buy', cycleNetExportKwh: 0, isActive: true, buyRate: 0.40, sellRate: 0.05 },
                { name: 'OFF_PEAK', basis: 'buy', cycleNetExportKwh: 0, isActive: false, buyRate: 0.10, sellRate: 0.05 },
            ],
            pricingPeriods: [
                { name: 'ON_PEAK', basis: 'buy', cycleNetExportKwh: 0, isActive: true, buyRate: 0.40, sellRate: 0.05 },
                { name: 'OFF_PEAK', basis: 'buy', cycleNetExportKwh: 0, isActive: false, buyRate: 0.10, sellRate: 0.05 },
            ],
            tariffTimeline: [
                {
                    start: Math.floor(now.getTime() / 1000),
                    end: rateDropSec,
                    periodKey: 'ON_PEAK',
                    name: 'On-Peak',
                    buyRate: 0.40,
                    sellRate: 0.05,
                },
                {
                    start: rateDropSec,
                    end: horizonEndSec,
                    periodKey: 'OFF_PEAK',
                    name: 'Off-Peak',
                    buyRate: 0.10,
                    sellRate: 0.05,
                },
            ],
            nextCheaper: null,
            nextCheaperPhrase: null,
            nextStartPhraseByKey: {},
        };

        const trips: TripForecast[] = [
            {
                ...makeTrip(51, '2026-12-07', 8, 25),
                startAt: '2026-12-07T08:00:00Z',
                endAt: '2026-12-07T09:00:00Z',
            },
            {
                ...makeTrip(52, '2026-12-08', 8, 2),
                startAt: '2026-12-08T08:00:00Z',
                endAt: '2026-12-08T09:00:00Z',
            },
            {
                ...makeTrip(53, '2026-12-09', 8, 10),
                startAt: '2026-12-09T08:00:00Z',
                endAt: '2026-12-09T09:00:00Z',
            },
        ];

        const plan = planVehicleCharges({
            car: makeCar({
                capacityKwh: 60,
                initialStateOfCharge: 50,
                targetStateOfCharge: 80,
                comfortFloorPct: 20,
                chargingLevel: 'level2',
            }),
            estimatedSoc: {
                socPct: 50,
                source: 'manual',
                confidence: 'anchored',
                recordedAt: now.toISOString(),
            },
            trips,
            timing,
            context: null,
            intervals: null,
            now,
            billingCycleEndSec: horizonEndSec,
            timeZone: 'UTC',
        });

        expect(plan.status).toBe('planned');
        expect(plan.mode).toBe('two_charges');
        expect(plan.charge2).not.toBeNull();
        expect(Date.parse(plan.charge2!.startAt)).toBe(Date.parse('2026-12-07T09:00:00Z'));
        // Charge 1 adds min + 5% margin (7.5 battery-kWh -> 62.5%); after Dec 7's 22.5 battery-kWh trip,
        // SoC at Dec 7 09:00 is 25% (Dec 8's 2 wall-kWh = 3% trip has not happened yet, so not 22%),
        // and Charge 2 tops up to the 80% target in Off-Peak.
        expect(plan.charge2!.fromSocPct).toBe(25);
        expect(plan.charge2!.toSocPct).toBe(80);
    });

    it('keeps a future end-of-day deadline for remaining baseline-only driving after 08:00', () => {
        const now = new Date('2026-12-06T12:00:00Z'); // noon UTC, after 08:00 default departure
        const dayEnd = new Date('2026-12-07T00:00:00Z');
        const plan = planVehicleCharges({
            car: makeCar({
                capacityKwh: 60,
                initialStateOfCharge: 25,
                targetStateOfCharge: 80,
                comfortFloorPct: 20,
                efficiencyMiPerKwh: 3,
                dailyBaselineMiles: 30,
                chargingLevel: 'level2',
            }),
            estimatedSoc: {
                socPct: 25,
                source: 'manual',
                confidence: 'anchored',
                recordedAt: now.toISOString(),
            },
            trips: [],
            timing: makeTiming(now.toISOString()),
            context: null,
            intervals: null,
            now,
            billingCycleEndSec: Math.floor(now.getTime() / 1000) + 15 * 86_400,
            timeZone: 'UTC',
        });

        expect(plan.status).toBe('planned');
        expect(plan.charge1).not.toBeNull();
        expect(Date.parse(plan.charge1!.deadlineAt)).toBe(dayEnd.getTime());
        expect(Date.parse(plan.charge1!.startAt)).toBeGreaterThanOrEqual(now.getTime());
        expect(Date.parse(plan.charge1!.endAt)).toBeLessThanOrEqual(dayEnd.getTime());
    });

    it('keeps the car marked away after an earlier chained stop is pruned', () => {
        // Chained 09:00-10:00 and 11:00-12:00 events; at 10:00 the first stop has been pruned,
        // leaving only the second stop carrying the chain's original home departure (08:40).
        const now = new Date('2026-12-07T10:00:00Z');
        const chainedSecondStop: TripForecast = {
            ...makeTrip(61, '2026-12-07', 11, 5),
            startAt: '2026-12-07T11:00:00Z',
            endAt: '2026-12-07T12:00:00Z',
            departAt: '2026-12-07T08:40:00Z',
            returnAt: '2026-12-07T12:20:00Z',
            chainedFromPrevious: true,
        };
        const plan = planVehicleCharges({
            car: makeCar({
                capacityKwh: 60,
                initialStateOfCharge: 25,
                targetStateOfCharge: 30,
                comfortFloorPct: 20,
                chargingLevel: 'level2',
            }),
            estimatedSoc: {
                socPct: 25,
                source: 'manual',
                confidence: 'anchored',
                recordedAt: now.toISOString(),
            },
            trips: [chainedSecondStop],
            timing: makeTiming(now.toISOString()),
            context: null,
            intervals: null,
            now,
            billingCycleEndSec: Math.floor(now.getTime() / 1000) + 15 * 86_400,
            timeZone: 'UTC',
        });

        // Car is still away from home until 12:20, so no home charge can be scheduled at 10:00.
        expect(plan.status).toBe('insufficient_time');
        expect(plan.charge1).toBeNull();
    });

    it('excludes the outbound leg from live forecast demand when manually anchored mid-trip', () => {
        // Noon UTC during an 08:00-17:00 trip consuming 20 wall-kWh; 60 kWh car manually anchored at 50%
        // with 30% floor: remaining half-trip uses 9 battery-kWh (15%), leaving 35% > 30% floor -> covered.
        const now = new Date('2026-12-07T12:00:00Z');
        const ongoingTrip: TripForecast = {
            ...makeTrip(71, '2026-12-07', 8, 20),
            startAt: '2026-12-07T08:00:00Z',
            endAt: '2026-12-07T17:00:00Z',
        };
        const plan = planVehicleCharges({
            car: makeCar({
                capacityKwh: 60,
                initialStateOfCharge: 50,
                targetStateOfCharge: 80,
                comfortFloorPct: 30,
                chargingLevel: 'level2',
            }),
            estimatedSoc: {
                socPct: 50,
                source: 'manual',
                confidence: 'anchored',
                recordedAt: now.toISOString(),
            },
            trips: [ongoingTrip],
            timing: makeTiming(now.toISOString()),
            context: null,
            intervals: null,
            now,
            billingCycleEndSec: Math.floor(now.getTime() / 1000) + 15 * 86_400,
            timeZone: 'UTC',
        });

        expect(plan.status).toBe('covered');
        expect(plan.total10DayWallKwh).toBe(10);
        expect(plan.charge1).toBeNull();
    });

    it('keeps full trip demand in the live forecast when a detected_charge confirmation is recorded mid-trip', () => {
        const now = new Date('2026-12-07T12:00:00Z');
        const ongoingTrip: TripForecast = {
            ...makeTrip(72, '2026-12-07', 8, 20),
            startAt: '2026-12-07T08:00:00Z',
            endAt: '2026-12-07T17:00:00Z',
        };
        const plan = planVehicleCharges({
            car: makeCar({
                capacityKwh: 60,
                initialStateOfCharge: 50,
                targetStateOfCharge: 80,
                comfortFloorPct: 30,
                chargingLevel: 'level2',
            }),
            estimatedSoc: {
                socPct: 65,
                source: 'detected_charge',
                confidence: 'anchored',
                recordedAt: now.toISOString(),
            },
            confirmedAnchor: {
                recordedAt: now.toISOString(),
                source: 'detected_charge',
            },
            trips: [ongoingTrip],
            timing: makeTiming(now.toISOString()),
            context: null,
            intervals: null,
            now,
            billingCycleEndSec: Math.floor(now.getTime() / 1000) + 15 * 86_400,
            timeZone: 'UTC',
        });

        expect(plan.status).toBe('covered');
        expect(plan.total10DayWallKwh).toBe(20);
    });

    it('counts zero remaining demand in the live forecast for a non-final chained stop anchored mid-stop', () => {
        const now = new Date('2026-12-07T09:30:00Z');
        const chainedFirstStop: TripForecast = {
            ...makeTrip(73, '2026-12-07', 9, 10),
            startAt: '2026-12-07T09:00:00Z',
            endAt: '2026-12-07T10:00:00Z',
            returnWallKwh: 0,
        };
        const plan = planVehicleCharges({
            car: makeCar({
                capacityKwh: 60,
                initialStateOfCharge: 50,
                targetStateOfCharge: 80,
                comfortFloorPct: 30,
                chargingLevel: 'level2',
            }),
            estimatedSoc: {
                socPct: 50,
                source: 'manual',
                confidence: 'anchored',
                recordedAt: now.toISOString(),
            },
            trips: [chainedFirstStop],
            timing: makeTiming(now.toISOString()),
            context: null,
            intervals: null,
            now,
            billingCycleEndSec: Math.floor(now.getTime() / 1000) + 15 * 86_400,
            timeZone: 'UTC',
        });

        expect(plan.status).toBe('no_driving');
        expect(plan.total10DayWallKwh).toBe(0);
    });

    it('gives post-trip baseline demand an end-of-day deadline when an ongoing trip is affordable', () => {
        // Noon UTC, 60 kWh car at 60% (36 kWh), 20% floor (12 kWh), ongoing 08:00-17:00 trip returning
        // at 17:30 consuming 20 wall-kWh (18 battery-kWh -> 18 kWh left > 12 kWh floor), plus 60 baseline
        // miles/day at 3 mi/kWh (10 battery-kWh remaining today -> 8 kWh < 12 kWh floor).
        // Charging after returning home at 17:30 before midnight must be planned, not insufficient_time.
        const now = new Date('2026-12-07T12:00:00Z');
        const tripReturn = new Date('2026-12-07T17:30:00Z');
        const dayEnd = new Date('2026-12-08T00:00:00Z');
        const ongoingTrip: TripForecast = {
            ...makeTrip(74, '2026-12-07', 8, 20),
            startAt: '2026-12-07T08:00:00Z',
            endAt: '2026-12-07T17:00:00Z',
            departAt: '2026-12-07T07:30:00Z',
            returnAt: tripReturn.toISOString(),
        };
        const plan = planVehicleCharges({
            car: makeCar({
                capacityKwh: 60,
                initialStateOfCharge: 60,
                targetStateOfCharge: 80,
                comfortFloorPct: 20,
                efficiencyMiPerKwh: 3,
                dailyBaselineMiles: 60,
                chargingLevel: 'level2',
            }),
            estimatedSoc: {
                socPct: 60,
                source: 'estimated_drift',
                confidence: 'estimated',
                recordedAt: '2026-12-07T07:00:00Z',
            },
            trips: [ongoingTrip],
            timing: makeTiming(now.toISOString()),
            context: null,
            intervals: null,
            now,
            billingCycleEndSec: Math.floor(now.getTime() / 1000) + 15 * 86_400,
            timeZone: 'UTC',
        });

        expect(plan.status).toBe('planned');
        expect(plan.charge1).not.toBeNull();
        expect(Date.parse(plan.charge1!.startAt)).toBeGreaterThanOrEqual(tripReturn.getTime());
        expect(Date.parse(plan.charge1!.endAt)).toBeLessThanOrEqual(dayEnd.getTime());
        expect(Date.parse(plan.charge1!.deadlineAt)).toBe(dayEnd.getTime());
    });

    it('waits for meaningful headroom closer to the deadline instead of recommending a tiny 10% top-up tonight', () => {
        // Car is at 70% (target 80%, floor 20%) and uses ~10%/day for 5 days before dropping below 20%.
        // Rather than recommending a tiny 10%–20% top-up tonight at 10:30 PM, it should wait until
        // the battery is low enough for a single meaningful charge before the deadline.
        const now = new Date('2026-12-07T13:00:00Z'); // Monday 7 AM CST
        const trips: TripForecast[] = [
            makeTrip(1, '2026-12-07', 12, 8),  // ~10% battery
            makeTrip(2, '2026-12-08', 12, 8),  // ~10%
            makeTrip(3, '2026-12-09', 12, 8),  // ~10%
            makeTrip(4, '2026-12-10', 12, 8),  // ~10%
            makeTrip(5, '2026-12-11', 12, 16), // ~20% -> drops below 20% floor on Dec 11
        ];
        const plan = planVehicleCharges({
            car: makeCar({
                capacityKwh: 75,
                initialStateOfCharge: 70,
                targetStateOfCharge: 80,
                comfortFloorPct: 20,
                efficiencyMiPerKwh: 3.5,
                dailyBaselineMiles: 0,
                chargingLevel: 'level2',
            }),
            estimatedSoc: {
                socPct: 70,
                source: 'manual',
                confidence: 'anchored',
                recordedAt: now.toISOString(),
            },
            trips,
            timing: makeTiming(now.toISOString()),
            context: null,
            intervals: null,
            now,
            billingCycleEndSec: Math.floor(now.getTime() / 1000) + 15 * 86_400,
            timeZone: TZ,
        });

        expect(plan.status).toBe('planned');
        expect(plan.charge1).not.toBeNull();
        // Charge 1 should wait until closer to Dec 11 (not tonight Dec 7) and add a full ~50% charge.
        expect(Date.parse(plan.charge1!.startAt)).toBeGreaterThan(Date.parse('2026-12-09T00:00:00Z'));
        expect(plan.charge1!.toSocPct - plan.charge1!.fromSocPct).toBeGreaterThanOrEqual(40);
    });
});

describe('planVehicleCharges — urgent charge split sizing', () => {
    const CHICAGO_TZ = 'America/Chicago';

    /**
     * Builds the real-world America/Chicago weekday 8 AM–8 PM On-Peak ($0.30335 buy / $0.03863 sell)
     * vs Off-Peak ($0.10279 buy / $0.03289 sell) tariff timeline.
     */
    function makeChicagoTouTiming(
        startIso: string,
        days = 12,
        onPeakBankKwh = 0,
        offPeakBankKwh = 0,
    ): SmartShiftLoadTimingDTO {
        const startZdt = Temporal.Instant.from(startIso)
            .toZonedDateTimeISO(CHICAGO_TZ)
            .toPlainDate()
            .toZonedDateTime({ timeZone: CHICAGO_TZ });
        const segments: SmartShiftTariffSegmentDTO[] = [];

        for (let d = 0; d < days; d += 1) {
            const day = startZdt.add({ days: d });
            const isWeekday = day.dayOfWeek >= 1 && day.dayOfWeek <= 5;
            const dayStart = Math.floor(day.epochMilliseconds / 1000);
            const dayEnd = Math.floor(day.add({ days: 1 }).epochMilliseconds / 1000);

            if (isWeekday) {
                const peakStart = Math.floor(day.add({ hours: 8 }).epochMilliseconds / 1000);
                const peakEnd = Math.floor(day.add({ hours: 20 }).epochMilliseconds / 1000);
                segments.push(
                    {
                        start: dayStart,
                        end: peakStart,
                        periodKey: 'OFF_PEAK',
                        tariffName: 'Chicago TOU',
                        name: 'Off-Peak',
                        buyRate: 0.10279,
                        sellRate: 0.03289,
                    },
                    {
                        start: peakStart,
                        end: peakEnd,
                        periodKey: 'ON_PEAK',
                        tariffName: 'Chicago TOU',
                        name: 'On-Peak',
                        buyRate: 0.30335,
                        sellRate: 0.03863,
                    },
                    {
                        start: peakEnd,
                        end: dayEnd,
                        periodKey: 'OFF_PEAK',
                        tariffName: 'Chicago TOU',
                        name: 'Off-Peak',
                        buyRate: 0.10279,
                        sellRate: 0.03289,
                    },
                );
            } else {
                segments.push({
                    start: dayStart,
                    end: dayEnd,
                    periodKey: 'OFF_PEAK',
                    tariffName: 'Chicago TOU',
                    name: 'Off-Peak',
                    buyRate: 0.10279,
                    sellRate: 0.03289,
                });
            }
        }

        const periods = [
            {
                name: 'ON_PEAK',
                basis: onPeakBankKwh > 0 ? ('sell' as const) : ('buy' as const),
                cycleNetExportKwh: onPeakBankKwh,
                isActive: true,
                buyRate: 0.30335,
                sellRate: 0.03863,
            },
            {
                name: 'OFF_PEAK',
                basis: offPeakBankKwh > 0 ? ('sell' as const) : ('buy' as const),
                cycleNetExportKwh: offPeakBankKwh,
                isActive: false,
                buyRate: 0.10279,
                sellRate: 0.03289,
            },
        ];

        return {
            hasTariff: true,
            hasCycleData: true,
            activeIsCheapest: false,
            periods,
            pricingPeriods: periods,
            tariffTimeline: segments,
            nextCheaper: null,
            nextCheaperPhrase: null,
            nextStartPhraseByKey: {},
        };
    }

    function makeChicagoTrip(
        id: number,
        date: string,
        hour: number,
        minute: number,
        wallKwh: number,
        durationMinutes = 60,
        vehicleJobId = 'ioniq5',
    ): TripForecast {
        const start = Temporal.PlainDate.from(date).toZonedDateTime({
            timeZone: CHICAGO_TZ,
            plainTime: Temporal.PlainTime.from({ hour, minute }),
        });
        return {
            id,
            subscriptionId: 'sub-1',
            vehicleJobId,
            eventUidHash: `chi-ev-${id}`,
            date,
            startAt: start.toInstant().toString(),
            endAt: start.add({ minutes: durationMinutes }).toInstant().toString(),
            displayTitle: `Trip ${id}`,
            distanceMiles: wallKwh * 3.15,
            estimatedWallKwh: wallKwh,
            chainedFromPrevious: false,
            excluded: false,
            skipReason: null,
        };
    }

    it('splits an urgent On-Peak charge to cover only today’s trip and finishes to target at 8 PM Off-Peak (real case)', () => {
        // Fri 2026-12-11 09:20 AM America/Chicago (UTC-6 -> 15:20Z).
        const now = new Date('2026-12-11T15:20:00Z');
        const departureMs = Date.parse('2026-12-11T22:30:00Z'); // 4:30 PM CST
        const offPeakStartMs = Date.parse('2026-12-12T02:00:00Z'); // 8:00 PM CST
        const soc: VehicleCurrentSoc = {
            socPct: 38, // 29.26 kWh on 77 kWh battery; 30% reserve = 23.1 kWh; 11 wall kWh = 9.9 battery kWh -> 19.36 < 23.1
            source: 'manual',
            confidence: 'anchored',
            recordedAt: now.toISOString(),
        };
        const car = makeCar({
            capacityKwh: 77,
            initialStateOfCharge: 38,
            targetStateOfCharge: 80,
            comfortFloorPct: 30,
            chargingLevel: 'level2',
            chargingEfficiency: 0.9,
        });
        const plan = planVehicleCharges({
            car,
            estimatedSoc: soc,
            trips: [makeChicagoTrip(1, '2026-12-11', 16, 30, 11)],
            timing: makeChicagoTouTiming(now.toISOString()),
            context: null,
            intervals: null,
            now,
            billingCycleEndSec: Math.floor(now.getTime() / 1000) + 30 * 86_400,
            timeZone: CHICAGO_TZ,
        });

        expect(plan.status).toBe('planned');
        expect(plan.mode).toBe('two_charges');
        expect(plan.charge1).not.toBeNull();
        expect(plan.charge2).not.toBeNull();

        // Charge 1 is small (~8.4 wall kWh) and finishes before the 4:30 PM departure.
        expect(plan.charge1!.wallKwh).toBeLessThan(12);
        expect(Date.parse(plan.charge1!.endAt)).toBeLessThanOrEqual(departureMs);
        expect(plan.charge1!.toSocPct).toBeLessThan(60);

        // Charge 2 starts at or after 8:00 PM Off-Peak and reaches the 80% target.
        expect(Date.parse(plan.charge2!.startAt)).toBeGreaterThanOrEqual(offPeakStartMs);
        expect(plan.charge2!.periodName).toBe('Off-Peak');
        expect(plan.charge2!.toSocPct).toBe(80);

        // Total cost of the split (even while topping back up to 80% after the trip) is cheaper than
        // a single full charge at On-Peak (35.93 kWh * $0.30335 = $10.90).
        const singleFullCost = ((77 * (0.8 - 0.38)) / 0.9) * 0.30335;
        expect(plan.charge1!.estimatedCost + plan.charge2!.estimatedCost).toBeLessThan(singleFullCost);
    });

    it('still splits an urgent On-Peak charge when heavy trips next week trigger d2BigIndex', () => {
        const now = new Date('2026-12-11T15:20:00Z'); // Fri 9:20 AM CST
        const departureMs = Date.parse('2026-12-11T22:30:00Z'); // Fri 4:30 PM CST
        const offPeakStartMs = Date.parse('2026-12-12T02:00:00Z'); // Fri 8:00 PM CST
        const soc: VehicleCurrentSoc = {
            socPct: 38,
            source: 'manual',
            confidence: 'anchored',
            recordedAt: now.toISOString(),
        };
        const car = makeCar({
            capacityKwh: 77,
            initialStateOfCharge: 38,
            targetStateOfCharge: 80,
            comfortFloorPct: 30,
            chargingLevel: 'level2',
            chargingEfficiency: 0.9,
        });
        const trips = [
            makeChicagoTrip(1, '2026-12-11', 16, 30, 11), // Fri 4:30 PM -> D1
            makeChicagoTrip(2, '2026-12-14', 9, 0, 35),   // Mon -> heavy week so even 80% needs D2
            makeChicagoTrip(3, '2026-12-16', 9, 0, 35),   // Wed -> triggers d2BigIndex
        ];
        const plan = planVehicleCharges({
            car,
            estimatedSoc: soc,
            trips,
            timing: makeChicagoTouTiming(now.toISOString()),
            context: null,
            intervals: null,
            now,
            billingCycleEndSec: Math.floor(now.getTime() / 1000) + 30 * 86_400,
            timeZone: CHICAGO_TZ,
        });

        expect(plan.status).toBe('planned');
        expect(plan.mode).toBe('two_charges');
        expect(plan.charge1).not.toBeNull();
        expect(plan.charge2).not.toBeNull();
        expect(plan.charge1!.wallKwh).toBeLessThan(12);
        expect(Date.parse(plan.charge1!.endAt)).toBeLessThanOrEqual(departureMs);
        expect(Date.parse(plan.charge2!.startAt)).toBeGreaterThanOrEqual(offPeakStartMs);
        expect(plan.charge2!.periodName).toBe('Off-Peak');
        expect(plan.charge2!.toSocPct).toBe(80);
    });

    it('keeps a single full daytime charge when banked On-Peak export makes daytime charging cheaper', () => {
        const now = new Date('2026-12-11T15:20:00Z'); // Fri 9:20 AM CST
        const soc: VehicleCurrentSoc = {
            socPct: 38,
            source: 'manual',
            confidence: 'anchored',
            recordedAt: now.toISOString(),
        };
        const car = makeCar({
            capacityKwh: 77,
            initialStateOfCharge: 38,
            targetStateOfCharge: 80,
            comfortFloorPct: 30,
            chargingLevel: 'level2',
            chargingEfficiency: 0.9,
        });
        // 50 kWh banked On-Peak export cushion -> On-Peak charging costs $0.03863/kWh (< $0.10279 Off-Peak).
        const plan = planVehicleCharges({
            car,
            estimatedSoc: soc,
            trips: [makeChicagoTrip(1, '2026-12-11', 16, 30, 11)],
            timing: makeChicagoTouTiming(now.toISOString(), 12, 50),
            context: null,
            intervals: null,
            now,
            billingCycleEndSec: Math.floor(now.getTime() / 1000) + 30 * 86_400,
            timeZone: CHICAGO_TZ,
        });

        expect(plan.status).toBe('planned');
        expect(plan.mode).toBe('single_big_charge');
        expect(plan.charge1).not.toBeNull();
        expect(plan.charge2).toBeNull();
        expect(plan.charge1!.toSocPct).toBe(80);
        expect(plan.charge1!.usesExportCushion).toBe(true);
    });

    it('keeps a single full charge when a cheap window already exists before departure', () => {
        // Fri 2026-12-11 02:00 AM CST (08:00Z): 6 hours of Off-Peak exist before 8 AM On-Peak and 4:30 PM trip.
        const now = new Date('2026-12-11T08:00:00Z');
        const soc: VehicleCurrentSoc = {
            socPct: 38,
            source: 'manual',
            confidence: 'anchored',
            recordedAt: now.toISOString(),
        };
        const car = makeCar({
            capacityKwh: 77,
            initialStateOfCharge: 38,
            targetStateOfCharge: 80,
            comfortFloorPct: 30,
            chargingLevel: 'level2',
            chargingEfficiency: 0.9,
        });
        const plan = planVehicleCharges({
            car,
            estimatedSoc: soc,
            trips: [makeChicagoTrip(1, '2026-12-11', 16, 30, 11)],
            timing: makeChicagoTouTiming(now.toISOString()),
            context: null,
            intervals: null,
            now,
            billingCycleEndSec: Math.floor(now.getTime() / 1000) + 30 * 86_400,
            timeZone: CHICAGO_TZ,
        });

        expect(plan.status).toBe('planned');
        expect(plan.mode).toBe('single_big_charge');
        expect(plan.charge1).not.toBeNull();
        expect(plan.charge2).toBeNull();
        expect(plan.charge1!.periodName).toBe('Off-Peak');
        expect(plan.charge1!.toSocPct).toBe(80);
    });

    it('does not split under flat rates', () => {
        const now = new Date('2026-12-11T15:20:00Z');
        const nowSec = Math.floor(now.getTime() / 1000);
        const flatTiming: SmartShiftLoadTimingDTO = {
            hasTariff: true,
            hasCycleData: true,
            activeIsCheapest: true,
            periods: [],
            pricingPeriods: [],
            tariffTimeline: [
                {
                    start: nowSec - 3600,
                    end: nowSec + 12 * 86_400,
                    periodKey: 'FLAT',
                    tariffName: 'Flat',
                    name: 'Flat',
                    buyRate: 0.20,
                    sellRate: 0.04,
                },
            ],
            nextCheaper: null,
            nextCheaperPhrase: null,
            nextStartPhraseByKey: {},
        };
        const soc: VehicleCurrentSoc = {
            socPct: 38,
            source: 'manual',
            confidence: 'anchored',
            recordedAt: now.toISOString(),
        };
        const car = makeCar({
            capacityKwh: 77,
            initialStateOfCharge: 38,
            targetStateOfCharge: 80,
            comfortFloorPct: 30,
            chargingLevel: 'level2',
            chargingEfficiency: 0.9,
        });
        const plan = planVehicleCharges({
            car,
            estimatedSoc: soc,
            trips: [makeChicagoTrip(1, '2026-12-11', 16, 30, 11)],
            timing: flatTiming,
            context: null,
            intervals: null,
            now,
            billingCycleEndSec: nowSec + 30 * 86_400,
            timeZone: CHICAGO_TZ,
        });

        expect(plan.status).toBe('planned');
        expect(plan.mode).toBe('single_big_charge');
        expect(plan.charge1).not.toBeNull();
        expect(plan.charge2).toBeNull();
        expect(plan.charge1!.toSocPct).toBe(80);
    });

    it('handles already being below reserve with a trip today by covering reserve plus the trip before Off-Peak', () => {
        const now = new Date('2026-12-11T15:20:00Z'); // Fri 9:20 AM CST
        const departureMs = Date.parse('2026-12-11T22:30:00Z'); // Fri 4:30 PM CST
        const offPeakStartMs = Date.parse('2026-12-12T02:00:00Z'); // Fri 8:00 PM CST
        const soc: VehicleCurrentSoc = {
            socPct: 22, // Below 30% reserve (16.94 kWh < 23.1 kWh); needs 6.16 kWh to reach reserve + 9.9 kWh for trip = 16.06 battery kWh
            source: 'manual',
            confidence: 'anchored',
            recordedAt: now.toISOString(),
        };
        const car = makeCar({
            capacityKwh: 77,
            initialStateOfCharge: 22,
            targetStateOfCharge: 80,
            comfortFloorPct: 30,
            chargingLevel: 'level2',
            chargingEfficiency: 0.9,
        });
        const plan = planVehicleCharges({
            car,
            estimatedSoc: soc,
            trips: [makeChicagoTrip(1, '2026-12-11', 16, 30, 11)],
            timing: makeChicagoTouTiming(now.toISOString()),
            context: null,
            intervals: null,
            now,
            billingCycleEndSec: Math.floor(now.getTime() / 1000) + 30 * 86_400,
            timeZone: CHICAGO_TZ,
        });

        expect(plan.status).toBe('planned');
        expect(plan.mode).toBe('two_charges');
        expect(plan.charge1).not.toBeNull();
        expect(plan.charge2).not.toBeNull();
        // Charge 1 must cover getting back to reserve + the 11 kWh trip (~17.8 wall kWh minimum, ~22.1 with 5% margin),
        // well below the full 49.6 wall kWh charge to 80%.
        expect(plan.charge1!.wallKwh).toBeGreaterThanOrEqual(17.8);
        expect(plan.charge1!.wallKwh).toBeLessThan(26);
        expect(Date.parse(plan.charge1!.endAt)).toBeLessThanOrEqual(departureMs);
        expect(Date.parse(plan.charge2!.startAt)).toBeGreaterThanOrEqual(offPeakStartMs);
        expect(plan.charge2!.toSocPct).toBe(80);
    });

    it('handles already being below reserve without a trip today by waiting for Off-Peak tonight', () => {
        const now = new Date('2026-12-11T15:20:00Z'); // Fri 9:20 AM CST
        const offPeakStartMs = Date.parse('2026-12-12T02:00:00Z'); // Fri 8:00 PM CST
        const soc: VehicleCurrentSoc = {
            socPct: 22, // Below 30% reserve, no trips today, next trip tomorrow morning
            source: 'manual',
            confidence: 'anchored',
            recordedAt: now.toISOString(),
        };
        const car = makeCar({
            capacityKwh: 77,
            initialStateOfCharge: 22,
            targetStateOfCharge: 80,
            comfortFloorPct: 30,
            chargingLevel: 'level2',
            chargingEfficiency: 0.9,
        });
        const plan = planVehicleCharges({
            car,
            estimatedSoc: soc,
            trips: [makeChicagoTrip(1, '2026-12-12', 10, 0, 15)],
            timing: makeChicagoTouTiming(now.toISOString()),
            context: null,
            intervals: null,
            now,
            billingCycleEndSec: Math.floor(now.getTime() / 1000) + 30 * 86_400,
            timeZone: CHICAGO_TZ,
        });

        expect(plan.status).toBe('planned');
        expect(plan.mode).toBe('single_big_charge');
        expect(plan.charge1).not.toBeNull();
        expect(plan.charge2).toBeNull();
        expect(Date.parse(plan.charge1!.startAt)).toBeGreaterThanOrEqual(offPeakStartMs);
        expect(plan.charge1!.periodName).toBe('Off-Peak');
        expect(plan.charge1!.toSocPct).toBe(80);
    });

    it('caps Charge 2 to fit when a second trip leaves soon after the first', () => {
        const now = new Date('2026-12-11T15:20:00Z'); // Fri 9:20 AM CST
        const trip1EndMs = Date.parse('2026-12-11T23:30:00Z'); // Fri 5:30 PM CST
        const trip2StartMs = Date.parse('2026-12-12T03:30:00Z'); // Fri 9:30 PM CST (4 hours at home, 1.5 hours Off-Peak)
        const offPeakStartMs = Date.parse('2026-12-12T02:00:00Z'); // Fri 8:00 PM CST
        const soc: VehicleCurrentSoc = {
            socPct: 38,
            source: 'manual',
            confidence: 'anchored',
            recordedAt: now.toISOString(),
        };
        const car = makeCar({
            capacityKwh: 77,
            initialStateOfCharge: 38,
            targetStateOfCharge: 80,
            comfortFloorPct: 30,
            chargingLevel: 'level2', // 9 kW -> max 36 kWh in 5:30–9:30 PM (< 38.5 kWh needed for 80%)
            chargingEfficiency: 0.9,
        });
        const trips = [
            makeChicagoTrip(1, '2026-12-11', 16, 30, 11, 60), // Fri 4:30–5:30 PM
            makeChicagoTrip(2, '2026-12-11', 21, 30, 30, 60), // Fri 9:30–10:30 PM (27 battery kWh -> triggers D2, caps Charge 2)
        ];
        const plan = planVehicleCharges({
            car,
            estimatedSoc: soc,
            trips,
            timing: makeChicagoTouTiming(now.toISOString()),
            context: null,
            intervals: null,
            now,
            billingCycleEndSec: Math.floor(now.getTime() / 1000) + 30 * 86_400,
            timeZone: CHICAGO_TZ,
        });

        expect(plan.status).toBe('planned');
        expect(plan.mode).toBe('two_charges');
        expect(plan.charge1).not.toBeNull();
        expect(plan.charge2).not.toBeNull();
        expect(plan.charge1!.wallKwh).toBeLessThan(12);
        // Charge 2 is capped to fit the 4-hour home window (<= 36 kWh at 9 kW) instead of 38.5 kWh.
        expect(plan.charge2!.wallKwh).toBeLessThanOrEqual(36);
        expect(Date.parse(plan.charge2!.startAt)).toBeGreaterThanOrEqual(trip1EndMs);
        expect(Date.parse(plan.charge2!.endAt)).toBeLessThanOrEqual(trip2StartMs);
        // At least part of Charge 2 lands in Off-Peak after 8 PM.
        expect(Date.parse(plan.charge2!.endAt)).toBeGreaterThan(offPeakStartMs);
    });

    it('shares export cushions across two cars without double-spending when one or both split', () => {
        const now = new Date('2026-12-11T15:20:00Z'); // Fri 9:20 AM CST
        const soc: VehicleCurrentSoc = {
            socPct: 38,
            source: 'manual',
            confidence: 'anchored',
            recordedAt: now.toISOString(),
        };
        const car1 = makeCar({
            capacityKwh: 77,
            initialStateOfCharge: 38,
            targetStateOfCharge: 80,
            comfortFloorPct: 30,
            chargingLevel: 'level2',
            chargingEfficiency: 0.9,
        });
        const car2: SiteLoadProfile = {
            ...car1,
            id: 'car2',
            name: 'Model Y',
        };
        // 40 kWh On-Peak cushion: enough for Car 1's full charge (~35.9 kWh), leaving only ~4.1 kWh for Car 2.
        const timing = makeChicagoTouTiming(now.toISOString(), 12, 40, 0);
        const sharedBanksRef: { current: Map<string, number> | null } = { current: null };

        const plan1 = planVehicleCharges({
            car: car1,
            estimatedSoc: soc,
            trips: [makeChicagoTrip(1, '2026-12-11', 16, 30, 11, 60, 'ioniq5')],
            timing,
            context: null,
            intervals: null,
            now,
            billingCycleEndSec: Math.floor(now.getTime() / 1000) + 30 * 86_400,
            timeZone: CHICAGO_TZ,
            sharedBanksRef,
        });
        const plan2 = planVehicleCharges({
            car: car2,
            estimatedSoc: soc,
            trips: [makeChicagoTrip(2, '2026-12-11', 16, 30, 11, 60, 'car2')],
            timing,
            context: null,
            intervals: null,
            now,
            billingCycleEndSec: Math.floor(now.getTime() / 1000) + 30 * 86_400,
            timeZone: CHICAGO_TZ,
            sharedBanksRef,
        });

        expect(plan1.mode).toBe('single_big_charge');
        expect(plan2.mode).toBe('two_charges');
        const totalCushion = (plan1.charge1?.exportCushionKwh ?? 0)
            + (plan1.charge2?.exportCushionKwh ?? 0)
            + (plan2.charge1?.exportCushionKwh ?? 0)
            + (plan2.charge2?.exportCushionKwh ?? 0);
        expect(totalCushion).toBeLessThanOrEqual(40.1);
    });

    it('resizes Charge 2 for intervening driving when its cheapest window lands after additional trips', () => {
        // Fri 2026-12-11 17:00 PST (On-Peak $0.45 until 21:00; Sunday Dec 13 is Super Off-Peak $0.08).
        const now = new Date('2026-12-12T01:00:00Z');
        const soc: VehicleCurrentSoc = {
            socPct: 38,
            source: 'manual',
            confidence: 'anchored',
            recordedAt: now.toISOString(),
        };
        const car = makeCar({
            capacityKwh: 77,
            initialStateOfCharge: 38,
            targetStateOfCharge: 80,
            comfortFloorPct: 30,
            chargingLevel: 'level2',
            chargingEfficiency: 0.9,
        });
        const trips = [
            makeTrip(1, '2026-12-11', 20, 11), // Fri 20:00 PST -> D1 during On-Peak
            makeTrip(2, '2026-12-12', 12, 4),  // Sat 12:00 PST -> covered by Charge 1's 5% margin
            makeTrip(3, '2026-12-14', 12, 30), // Mon 12:00 PST -> D2
        ];
        const plan = planVehicleCharges({
            car,
            estimatedSoc: soc,
            trips,
            timing: makeTiming(now.toISOString()),
            context: null,
            intervals: null,
            now,
            billingCycleEndSec: Math.floor(now.getTime() / 1000) + 15 * 86_400,
            timeZone: TZ,
        });

        expect(plan.status).toBe('planned');
        expect(plan.mode).toBe('two_charges');
        expect(plan.charge1).not.toBeNull();
        expect(plan.charge2).not.toBeNull();
        expect(plan.charge2!.periodName).toBe('Super Off-Peak');
        // Charge 2 runs Sunday after Saturday's 4 wall-kWh trip and must resize to still reach 80%.
        expect(plan.charge2!.toSocPct).toBe(80);
    });

    it('accounts for post-trip export cushion depletion so it does not pick a more expensive split', () => {
        // Pre-trip rate $0.15/kWh; post-trip rate $0.45/kWh with a 28 kWh cushion at $0.05/kWh.
        // A full pre-trip charge ($5.39) + replenishing the 11 kWh trip on cushion ($0.55) = $5.94,
        // whereas splitting pushes 10.5 kWh past the 28 kWh cushion onto $0.45 grid ($7.39 total).
        const now = new Date('2026-12-11T15:20:00Z'); // Fri 9:20 AM CST
        const nowSec = Math.floor(now.getTime() / 1000);
        const switchSec = Math.floor(Date.parse('2026-12-11T23:30:00Z') / 1000); // Fri 5:30 PM CST (after trip)
        const timing: SmartShiftLoadTimingDTO = {
            hasTariff: true,
            hasCycleData: true,
            activeIsCheapest: true,
            periods: [
                { name: 'PRE_TRIP', basis: 'buy', cycleNetExportKwh: 0, isActive: true, buyRate: 0.15, sellRate: 0.04 },
                { name: 'POST_TRIP', basis: 'sell', cycleNetExportKwh: 28, isActive: false, buyRate: 0.45, sellRate: 0.05 },
            ],
            pricingPeriods: [
                { name: 'PRE_TRIP', basis: 'buy', cycleNetExportKwh: 0, isActive: true, buyRate: 0.15, sellRate: 0.04 },
                { name: 'POST_TRIP', basis: 'sell', cycleNetExportKwh: 28, isActive: false, buyRate: 0.45, sellRate: 0.05 },
            ],
            tariffTimeline: [
                {
                    start: nowSec - 3600,
                    end: switchSec,
                    periodKey: 'PRE_TRIP',
                    tariffName: 'Partial Cushion Plan',
                    name: 'Pre-Trip',
                    buyRate: 0.15,
                    sellRate: 0.04,
                },
                {
                    start: switchSec,
                    end: nowSec + 12 * 86_400,
                    periodKey: 'POST_TRIP',
                    tariffName: 'Partial Cushion Plan',
                    name: 'Post-Trip',
                    buyRate: 0.45,
                    sellRate: 0.05,
                },
            ],
            nextCheaper: null,
            nextCheaperPhrase: null,
            nextStartPhraseByKey: {},
        };
        const soc: VehicleCurrentSoc = {
            socPct: 38,
            source: 'manual',
            confidence: 'anchored',
            recordedAt: now.toISOString(),
        };
        const car = makeCar({
            capacityKwh: 77,
            initialStateOfCharge: 38,
            targetStateOfCharge: 80,
            comfortFloorPct: 30,
            chargingLevel: 'level2',
            chargingEfficiency: 0.9,
        });
        const plan = planVehicleCharges({
            car,
            estimatedSoc: soc,
            trips: [makeChicagoTrip(1, '2026-12-11', 16, 30, 11)],
            timing,
            context: null,
            intervals: null,
            now,
            billingCycleEndSec: nowSec + 30 * 86_400,
            timeZone: CHICAGO_TZ,
        });

        expect(plan.status).toBe('planned');
        expect(plan.mode).toBe('single_big_charge');
        expect(plan.charge1).not.toBeNull();
        expect(plan.charge2).toBeNull();
        expect(plan.charge1!.toSocPct).toBe(80);
    });
});
