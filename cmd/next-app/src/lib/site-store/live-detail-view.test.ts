import { describe, expect, it } from 'vitest';
import type { DayRecordJson } from '../day-records';
import type { Tariff } from '../db-types';
import type { MobileBillSummary, MobileLivePowerContract } from '../mobile-dashboard-contract';
import { STORED_LIVE_MAX_AGE_MS } from '../live-page-data';
import { deriveLiveDetailView, seedFromInitial, type LiveDetailSeed } from './live-detail-view';
import type { SiteStoreInitialData, SiteStoreState } from './site-store';

const SLOTS = 288;

function makeDay(day: string, slotCount = 12): DayRecordJson {
    const solarWh: (number | null)[] = Array(SLOTS).fill(null);
    const loadWh: (number | null)[] = Array(SLOTS).fill(null);
    const gridWh: (number | null)[] = Array(SLOTS).fill(null);
    const batteryWh: (number | null)[] = Array(SLOTS).fill(null);
    const batterySoc: (number | null)[] = Array(SLOTS).fill(null);
    for (let i = 0; i < slotCount; i++) {
        solarWh[i] = 100;
        loadWh[i] = 60;
        gridWh[i] = -40;
        batteryWh[i] = 0;
        batterySoc[i] = 75;
    }
    return {
        day,
        dayStart: `${day}T00:00:00.000Z`,
        status: 'open',
        final: false,
        fetchedAt: `${day}T01:00:00.000Z`,
        solarWh,
        loadWh,
        gridWh,
        batteryWh,
        batterySoc,
    };
}

function touTariffs(): Tariff[] {
    return [{
        id: 1, site_id: 's1', name: 'EV2-A', updated: new Date('2026-01-01'),
        seasons: [{
            id: 2, tariff_id: 1, name: 'All', from_month: 1, from_day: 1, to_month: 12, to_day: 31,
            buy_rate: 0.3, sell_rate: 0.05,
            schedules: [{
                id: 3, season_id: 2, name: 'Off-Peak',
                from_day_of_week: 0, to_day_of_week: 6, from_hour: 0, from_minute: 0, to_hour: 24, to_minute: 0,
                buy_rate: 0.2, sell_rate: 0.05,
            }],
        }],
    }] as unknown as Tariff[];
}

function makePower(at: string, solarPower = 2400): MobileLivePowerContract {
    return {
        version: 1,
        siteID: 's1',
        live: { solarPower, loadPower: 800, batteryPower: 0, gridPower: -1600 },
        stateOfCharge: 82,
        sources: { liveStatusAt: at, stateOfChargeAt: at },
    };
}

function makeBillSummary(at: string, status: 'complete' | 'incomplete-attribution' = 'complete'): MobileBillSummary {
    return {
        version: 1,
        site: { id: 's1', name: 'Home', timezone: 'UTC' },
        currentBill: {
            status,
            estimatedCost: 15,
            currency: 'USD',
            cycleStart: '2026-12-01T00:00:00.000Z',
            cycleEnd: '2027-01-01T00:00:00.000Z',
            periods: [],
        },
        loadTiming: status === 'complete' ? {
            hasTariff: true,
            hasCycleData: true,
            activeIsCheapest: true,
            periods: [],
            pricingPeriods: [],
            nextCheaper: null,
            nextCheaperPhrase: null,
            nextStartPhraseByKey: {},
        } : null,
        sources: { calculatedAt: at, energyDataThrough: at },
    };
}

function makeSeed(overrides: Partial<SiteStoreInitialData> = {}): LiveDetailSeed {
    const now = new Date('2026-12-02T01:00:00.000Z');
    return {
        now,
        billSummary: makeBillSummary(now.toISOString()),
        store: {
            site: { id: 's1', name: 'Home', timezone: 'UTC', billingStartDay: 1, sankeyRenderer: 'direct' },
            tariffs: touTariffs(),
            priorCycle: null,
            today: makeDay('2026-12-02', 12),
            todayEtag: '"t1"',
            yesterday: makeDay('2026-12-01', 288),
            power: makePower('2026-12-02T00:59:00.000Z'),
            ...overrides,
        },
    };
}

function makeState(seed: LiveDetailSeed, overrides: Partial<SiteStoreState> = {}): SiteStoreState {
    return {
        siteId: 's1',
        hydrated: true,
        site: seed.store.site,
        tariffs: seed.store.tariffs,
        priorCycle: seed.store.priorCycle,
        today: seed.store.today,
        todayEtag: seed.store.todayEtag,
        hydratedTodayEtag: seed.store.todayEtag,
        yesterday: seed.store.yesterday,
        historyStatus: null,
        power: seed.store.power,
        powerError: null,
        connectionRequired: false,
        powerSettled: true,
        billSummary: seed.billSummary,
        billSummaryError: null,
        updatedAt: +seed.now,
        ...overrides,
    };
}

describe('live-detail-view', () => {
    it('uses the SSR seed when store is null or unhydrated so zeros never flash', () => {
        const seed = makeSeed();
        const fromSeed = seedFromInitial(seed);
        const unhydrated: SiteStoreState = {
            siteId: 's1', hydrated: false, site: null, tariffs: [], priorCycle: null,
            today: null, todayEtag: null, hydratedTodayEtag: null, yesterday: null,
            historyStatus: null, power: null, powerError: null, connectionRequired: false,
            powerSettled: false, billSummary: null, billSummaryError: null, updatedAt: +seed.now,
        };
        expect(deriveLiveDetailView(null, seed)).toEqual(fromSeed);
        expect(deriveLiveDetailView(unhydrated, seed)).toEqual(fromSeed);
        expect(fromSeed.checking).toBe(true);
        expect(fromSeed.solarPower).toBe(2400);
        expect(fromSeed.todayTotals.solarKwh).toBeCloseTo(1.2);
        expect(fromSeed.sankeySnapshotSvg).toContain('<svg');
        expect(fromSeed.sankeyCumulativeSvg).toContain('<svg');
    });

    it('falls back to latestSlotPower when stored live power is older than STORED_LIVE_MAX_AGE_MS', () => {
        const seed = makeSeed();
        const staleAt = new Date(+seed.now - STORED_LIVE_MAX_AGE_MS - 1000).toISOString();
        const state = makeState(seed, { power: makePower(staleAt, 9999) });
        const view = deriveLiveDetailView(state, seed);

        // Slot 11 (00:55) has 100 Wh solar -> 1200 W, 60 Wh load -> 720 W, 75% SoC
        expect(view.solarPower).toBe(1200);
        expect(view.loadPower).toBe(720);
        expect(view.batterySoC).toBe(75);
        expect(view.asOf).toEqual(new Date('2026-12-02T00:55:00.000Z'));
    });

    it('hides yesterday totals and waits for today reading on midnight rollover', () => {
        const seed = makeSeed();
        const afterMidnight = Date.parse('2026-12-03T00:02:00.000Z');
        // Store still holds yesterday's record (2026-12-02) before today's first sample arrives.
        const state = makeState(seed, { updatedAt: afterMidnight });
        const view = deriveLiveDetailView(state, seed);

        expect(view.waitingForTodayReading).toBe(true);
        expect(view.todayTotals).toEqual({
            homeKwh: 0, solarKwh: 0, gridNetKwh: 0, importKwh: 0, exportKwh: 0, batteryNetKwh: 0, latestBatterySoc: null,
        });
        expect(view.todayChartRows).toEqual([]);
        expect(view.today).toEqual([]);
        // Power fallback still uses state.today (2026-12-02) rather than rolling back to 2026-12-01.
        expect(view.asOf).toEqual(new Date('2026-12-02T00:55:00.000Z'));
        expect(view.solarPower).toBe(1200);
        expect(view.batterySoC).toBe(75);
    });

    it('preserves stored data while flagging connectionRequired and unauthorized', () => {
        const seed = makeSeed();
        const state = makeState(seed, {
            connectionRequired: true,
            billSummaryError: 'unauthorized',
            billSummary: makeBillSummary(seed.now.toISOString(), 'incomplete-attribution'),
        });
        const view = deriveLiveDetailView(state, seed);

        expect(view.connectionRequired).toBe(true);
        expect(view.unauthorized).toBe(true);
        expect(view.cyclePricingUnavailable).toBe(true);
        expect(view.todayTotals.solarKwh).toBeCloseTo(1.2);
    });

    it('falls back to latestStoredReading when today, yesterday, and live power are all absent (>2 days disconnected)', () => {
        const seed: LiveDetailSeed = {
            ...makeSeed({ today: null, yesterday: null, power: null }),
            latestStoredReading: {
                timestamp: '2026-11-20T18:30:00.000Z',
                solarPower: 1800,
                loadPower: 900,
                gridPower: -900,
                batteryPower: 0,
                batterySoc: 62,
            },
        };
        const state = makeState(seed, { today: null, yesterday: null, power: null });
        const view = deriveLiveDetailView(state, seed);

        expect(view.waitingForTodayReading).toBe(true);
        expect(view.todayTotals.solarKwh).toBe(0);
        expect(view.asOf).toEqual(new Date('2026-11-20T18:30:00.000Z'));
        expect(view.solarPower).toBe(1800);
        expect(view.loadPower).toBe(900);
        expect(view.batterySoC).toBe(62);
    });
});
