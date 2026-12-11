import { describe, expect, it, vi } from 'vitest';
import { loadTimingHorizonEnd } from '../mobile-bill-summary';
import type { SiteLoadProfile } from '../smart-shift-jobs';
import { getEvCalendarForecastForSite, type EvCalendarForecastOptions } from './ev-calendar-forecast-service';

function scenario() {
    const now = new Date('2026-12-07T16:00:00Z');
    const syncCalendars = vi.fn().mockResolvedValue({ status: 'ok', subscriptions: [] });
    const pruneFinishedTrips = vi.fn(async () => 0);
    const jobs: SiteLoadProfile[] = [{
        id: 'car-1',
        name: 'Ioniq 5',
        kind: 'car',
        energyKwh: 30,
        durationHours: 4,
        sortOrder: 0,
        isSelected: true,
        isLastEv: true,
        carSettings: {
            capacityKwh: 77,
            initialStateOfCharge: 40,
            targetStateOfCharge: 80,
            chargingLevel: 'level2',
            efficiencyMiPerKwh: 3.5,
            chargingEfficiency: 0.9,
            comfortFloorPct: 20,
        },
    }];

    const options: EvCalendarForecastOptions = {
        now,
        deps: {
            siteRepo: {
                getSite: async () => ({
                    id: 'site-1',
                    name: 'Home',
                    timezone: 'America/Los_Angeles',
                    installed: new Date('2024-01-01T00:00:00Z'),
                    updated: now,
                    json: null,
                    billing_start_day: 1,
                    tariffs: [],
                }),
            },
            jobsRepo: { listOrSeed: async () => jobs },
            calendarRepo: {
                listSubscriptions: async () => [{
                    id: 'sub-1',
                    siteId: 'site-1',
                    label: 'Family',
                    urlHost: 'calendar.example.com',
                    taggedOnly: false,
                    maxRoundTripMiles: 300,
                    lastFetchedAt: '2026-12-07T15:58:00Z',
                    lastParsedAt: '2026-12-07T15:58:00Z',
                    lastStatus: 'ok',
                    createdAt: '2026-12-01T00:00:00Z',
                    updatedAt: '2026-12-07T15:58:00Z',
                }],
                listTripForecasts: async () => [{
                    id: 1,
                    subscriptionId: 'sub-1',
                    vehicleJobId: 'car-1',
                    eventUidHash: 'hash-1',
                    date: '2026-12-08',
                    startAt: '2026-12-08T17:00:00Z',
                    endAt: '2026-12-08T18:00:00Z',
                    displayTitle: 'Work',
                    distanceMiles: 90,
                    estimatedWallKwh: 28.5,
                    chainedFromPrevious: false,
                    excluded: false,
                    skipReason: null,
                }],
                pruneFinishedTrips,
            },
            socRepo: {
                latestBySite: async () => new Map([
                    ['car-1', {
                        id: 1,
                        vehicleJobId: 'car-1',
                        socPct: 40,
                        source: 'estimated_drift',
                        confidence: 'estimated',
                        recordedAt: '2026-12-07T08:00:00Z',
                    }],
                ]),
                getDismissedChargeEndedAt: async () => null,
            },
            syncCalendars,
            readBilling: async () => ({
                status: 'current',
                energyDataThrough: now,
                summary: {
                    version: 1,
                    site: { id: 'site-1', name: 'Home', timezone: 'America/Los_Angeles' },
                    currentBill: {
                        estimatedCost: 25,
                        currency: 'USD',
                        cycleStart: '2026-12-01T08:00:00Z',
                        cycleEnd: '2027-01-01T08:00:00Z',
                        periods: [],
                    },
                    loadTiming: {
                        hasTariff: true,
                        hasCycleData: true,
                        activeIsCheapest: false,
                        periods: [
                            { name: 'OFF_PEAK', marginalCost: 0.15, basis: 'buy' as const, cycleNetExportKwh: 0, isActive: false, nextStartPhrase: null, buyRate: 0.15, sellRate: 0.05 },
                            { name: 'ON_PEAK', marginalCost: 0.45, basis: 'buy' as const, cycleNetExportKwh: 0, isActive: true, nextStartPhrase: null, buyRate: 0.45, sellRate: 0.08 },
                        ],
                        pricingPeriods: [
                            { name: 'OFF_PEAK', marginalCost: 0.15, basis: 'buy' as const, cycleNetExportKwh: 0, isActive: false, nextStartPhrase: null, buyRate: 0.15, sellRate: 0.05 },
                            { name: 'ON_PEAK', marginalCost: 0.45, basis: 'buy' as const, cycleNetExportKwh: 0, isActive: true, nextStartPhrase: null, buyRate: 0.45, sellRate: 0.08 },
                        ],
                        tariffTimeline: [
                            {
                                start: '2026-12-07T16:00:00Z',
                                end: '2026-12-08T04:00:00Z',
                                periodKey: 'ON_PEAK',
                                tariffName: 'Standard',
                                name: 'On-Peak',
                                buyRate: 0.45,
                                sellRate: 0.08,
                            },
                            {
                                start: '2026-12-08T04:00:00Z',
                                end: '2026-12-09T04:00:00Z',
                                periodKey: 'OFF_PEAK',
                                tariffName: 'Standard',
                                name: 'Off-Peak',
                                buyRate: 0.15,
                                sellRate: 0.05,
                            },
                        ],
                        nextCheaper: null,
                        nextCheaperPhrase: null,
                        nextStartPhraseByKey: {},
                    },
                    sources: { calculatedAt: now.toISOString(), energyDataThrough: now.toISOString() },
                },
            }),
            loadPattern: async () => ({
                computedAt: now.toISOString(),
                pattern: {
                    availability: 'unavailable',
                    unavailableReason: 'insufficient-history',
                    usableDayCount: 0,
                    historyStart: now.toISOString(),
                    historyEnd: now.toISOString(),
                    slots: [],
                    gridHistory: { usableDayCount: 0, historyStart: now.toISOString(), historyEnd: now.toISOString() },
                },
            }),
            getForecast: async () => ({ status: 'none' }),
            readRecentEnergy: async () => [],
        },
    };
    return { now, syncCalendars, pruneFinishedTrips, options };
}

describe('getEvCalendarForecastForSite', () => {
    it('returns headless-safe forecast with detected charge and no per-trip distances', async () => {
        const { syncCalendars, pruneFinishedTrips, options } = scenario();
        const forecast = await getEvCalendarForecastForSite('site-1', options);

        expect(syncCalendars).not.toHaveBeenCalled();
        expect(pruneFinishedTrips).toHaveBeenCalledTimes(1);
        expect(forecast).not.toBeNull();
        expect(forecast!.hasCalendars).toBe(true);
        expect(forecast!.vehicles).toHaveLength(1);
        expect(forecast!.vehicles[0].charge1).not.toBeNull();
        expect(forecast!.billSummary.hasPlannedCharges).toBe(true);
        // DPLA Attachment 6 §2.4: headless forecast must not contain per-trip distances or titles
        expect(JSON.stringify(forecast)).not.toContain('distanceMiles');
        expect(JSON.stringify(forecast)).not.toContain('Work');
    });

    it('uses a billing read the caller already started instead of reading the bill again', async () => {
        const { options } = scenario();
        const billing = options.deps!.readBilling!('site-1', {});
        const readBilling = vi.fn();
        const forecast = await getEvCalendarForecastForSite('site-1', {
            ...options,
            billing,
            deps: { ...options.deps, readBilling },
        });
        expect(readBilling).not.toHaveBeenCalled();
        expect(forecast!.billSummary.hasPlannedCharges).toBe(true);
    });

    it('extends loadTimingHorizonEnd through the requested EV forecast lookahead days', () => {
        const now = new Date('2026-12-07T18:00:00Z');
        const cycleEnd = new Date('2026-12-09T08:00:00Z'); // 2 days away
        const horizon = loadTimingHorizonEnd(now, cycleEnd, false, 11);
        expect(horizon.getTime()).toBe(now.getTime() + 11 * 24 * 60 * 60 * 1000);
    });
});
