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
    return { now, jobs, syncCalendars, pruneFinishedTrips, options };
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

    it('serves cached forecast and schedules background sync when allowBlockingSync is false', async () => {
        const { syncCalendars, options } = scenario();
        const scheduled: Array<() => Promise<void>> = [];
        const staleSub = {
            ...(await options.deps!.calendarRepo!.listSubscriptions('site-1'))[0],
            lastFetchedAt: '2026-12-07T10:00:00Z',
            lastParsedAt: '2026-12-07T10:00:00Z',
        };
        const forecast = await getEvCalendarForecastForSite('site-1', {
            ...options,
            syncIfStale: true,
            allowBlockingSync: false,
            scheduleBackground: (fn) => { scheduled.push(fn); },
            deps: {
                ...options.deps,
                calendarRepo: {
                    ...options.deps!.calendarRepo!,
                    listSubscriptions: async () => [staleSub],
                },
            },
        });

        expect(forecast?.hasCalendars).toBe(true);
        expect(forecast?.syncPending).toBe(true);
        expect(syncCalendars).not.toHaveBeenCalled();
        expect(scheduled).toHaveLength(1);
        await scheduled[0]();
        expect(syncCalendars).toHaveBeenCalledTimes(1);
    });

    it('short-circuits without billing, pattern, forecast, or energy reads when there are no calendars and charge detection is off', async () => {
        const { options } = scenario();
        const readBilling = vi.fn();
        const loadPattern = vi.fn();
        const getForecast = vi.fn();
        const readRecentEnergy = vi.fn();
        const listOrSeed = vi.fn();

        const forecast = await getEvCalendarForecastForSite('site-1', {
            ...options,
            syncIfStale: false,
            includeChargeDetection: false,
            deps: {
                ...options.deps,
                jobsRepo: { listOrSeed },
                calendarRepo: {
                    ...options.deps!.calendarRepo!,
                    listSubscriptions: async () => [],
                },
                readBilling,
                loadPattern,
                getForecast,
                readRecentEnergy,
            },
        });

        expect(forecast).not.toBeNull();
        expect(forecast!.hasCalendars).toBe(false);
        expect(forecast!.detectedCharge).toBeNull();
        expect(listOrSeed).not.toHaveBeenCalled();
        expect(readBilling).not.toHaveBeenCalled();
        expect(loadPattern).not.toHaveBeenCalled();
        expect(getForecast).not.toHaveBeenCalled();
        expect(readRecentEnergy).not.toHaveBeenCalled();
    });

    it('skips 48h energy reads when includeChargeDetection is false even with calendars', async () => {
        const { options } = scenario();
        const readRecentEnergy = vi.fn();
        const forecast = await getEvCalendarForecastForSite('site-1', {
            ...options,
            syncIfStale: false,
            includeChargeDetection: false,
            deps: { ...options.deps, readRecentEnergy },
        });
        expect(forecast?.billSummary.hasPlannedCharges).toBe(true);
        expect(forecast?.detectedCharge).toBeNull();
        expect(readRecentEnergy).not.toHaveBeenCalled();
    });
});

describe('calendar feedback', () => {
    it('keeps the trip count and warns when untagged drives have no car', async () => {
        const { jobs, options } = scenario();
        jobs.push({ ...jobs[0], id: 'car-2' });
        const forecast = await getEvCalendarForecastForSite('site-1', options);
        expect(forecast?.calendarSummary).toContain('1 upcoming trip across all cars.');
        expect(forecast?.calendarSummary).toContain('Choose a default car');
        jobs[0].carSettings!.isDefaultCalendarCar = true;
        const updated = await getEvCalendarForecastForSite('site-1', options);
        expect(updated?.calendarSummary).not.toContain('Choose a default car');
    });

    it('explains an empty calendar instead of reporting only success', async () => {
        const { options } = scenario();
        options.deps!.calendarRepo!.listTripForecasts = async () => [];
        const forecast = await getEvCalendarForecastForSite('site-1', options);
        expect(forecast?.calendarSummary).toContain('Check event locations');
    });

    it('respects tagged-only calendars and ignores excluded or finished drives', async () => {
        const { options, jobs } = scenario();
        jobs.push({ ...jobs[0], id: 'car-2' });
        const repo = options.deps!.calendarRepo!;
        const [sub] = await repo.listSubscriptions('site-1');
        const [trip] = await repo.listTripForecasts('site-1');
        repo.listSubscriptions = async () => [{ ...sub, taggedOnly: true }];
        repo.listTripForecasts = async () => [{ ...trip, endAt: '2026-12-01T00:00:00Z' }];
        const empty = await getEvCalendarForecastForSite('site-1', options);
        expect(empty?.calendarSummary).toContain('matching car tag');
        repo.listTripForecasts = async () => [{ ...trip, excluded: true }];
        const excluded = await getEvCalendarForecastForSite('site-1', options);
        expect(excluded?.calendarSummary).toContain('All trips were excluded');
    });

    it('does not claim success from cached trips during pauses or failures', async () => {
        const { options, syncCalendars } = scenario();
        options.forceSync = true;
        syncCalendars.mockResolvedValueOnce({ status: 'paused', subscriptions: [] });
        expect((await getEvCalendarForecastForSite('site-1', options))?.calendarSummary).toContain('paused');
        syncCalendars.mockRejectedValueOnce(new Error('offline'));
        expect((await getEvCalendarForecastForSite('site-1', options))?.calendarSummary).toContain('Could not sync');
    });
});
