import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

const { verifyAccessMock, siteMock, currencyMock, usageMock, latestMock, outlookMock } = vi.hoisted(() => ({
    verifyAccessMock: vi.fn(), siteMock: vi.fn(), currencyMock: vi.fn(), usageMock: vi.fn(), latestMock: vi.fn(), outlookMock: vi.fn(),
}));
const { configQuery, projectionQuery, historyRevision, invalidateSite, reattributionMock } = vi.hoisted(() => ({
    configQuery: vi.fn(), projectionQuery: vi.fn().mockResolvedValue({ rows: [] }), historyRevision: vi.fn(), invalidateSite: vi.fn(), reattributionMock: vi.fn().mockResolvedValue(null),
}));

vi.mock('@/lib/auth-checks', () => ({ verifySiteAccess: verifyAccessMock }));
vi.mock('@/lib/site-repo', () => ({ SiteRepo: class {
    getSite = siteMock;
    getSiteCurrencyCode = currencyMock;
    invalidateCache = invalidateSite;
} }));
vi.mock('@/lib/db', async importOriginal => ({
    ...await importOriginal<typeof import('@/lib/db')>(),
    pool: { query: (sql: string, args: unknown[]) => sql.includes('FROM "Site" s WHERE id = $1')
        ? configQuery(sql, args)
        : projectionQuery(sql, args) },
}));
vi.mock('@/lib/mobile-history-revision', () => ({ readMobileHistoryRevision: historyRevision }));
vi.mock('@/lib/tariff-reattribution', () => ({ getSiteReattributionStatus: reattributionMock }));
vi.mock('@/lib/energy-repo', async (importOriginal) => {
    const actual = await importOriginal<typeof import('@/lib/energy-repo')>();
    return { ...actual, EnergyRepo: class extends actual.EnergyRepo {
        getUsageByTOU = usageMock;
        getBillOutlook = outlookMock;
        getLatestTimestamp = latestMock;
    } };
});

import { GET } from './route';
import { OpenMeteoClient } from '@/lib/open-meteo-client';
import { SolarForecastRepo } from '@/lib/solar-forecast-repo';
import type { Tariff, TariffSeason, TariffSchedule } from '@/lib/db';
import { calculate } from '@/lib/test-support/bill-fixture';
import { getCurrentCycleStart, getNextCycleStart } from '@/lib/billing-cycle';

type TariffFixture = Omit<Tariff, 'seasons'> & {
    seasons: (Omit<TariffSeason, 'schedules'> & { schedules: TariffSchedule[] })[];
};

function callBillSummary(siteId: string, query = '') {
    const suffix = query ? `?${query}` : '';
    return GET(new Request(`https://example.test/api/site/${siteId}/bill-summary${suffix}`), {
        params: Promise.resolve({ id: siteId }),
    });
}

function tariff(name = 'Seasonal utility'): TariffFixture {
    return {
        id: 1, site_id: 'site-a', name, updated: new Date('2026-01-01'),
        seasons: [
            {
                id: 2, tariff_id: 1, name: 'Summer', from_month: 6, from_day: 1, to_month: 9, to_day: 30,
                buy_rate: 0.4, sell_rate: 0.05,
                schedules: [
                    { id: 3, season_id: 2, name: 'Peak', buy_rate: 0.4, sell_rate: 0.05, from_day_of_week: 0, to_day_of_week: 6, from_hour: 6, from_minute: 0, to_hour: 20, to_minute: 0 },
                    { id: 4, season_id: 2, name: 'Off peak', buy_rate: 0.1, sell_rate: 0.03, from_day_of_week: 0, to_day_of_week: 6, from_hour: 20, from_minute: 0, to_hour: 6, to_minute: 0 },
                ],
            },
            {
                id: 5, tariff_id: 1, name: 'Winter', from_month: 10, from_day: 1, to_month: 5, to_day: 31,
                buy_rate: 0.8, sell_rate: 0.02,
                schedules: [
                    { id: 6, season_id: 5, name: 'Winter peak', buy_rate: 0.8, sell_rate: 0.02, from_day_of_week: 0, to_day_of_week: 6, from_hour: 0, from_minute: 0, to_hour: 24, to_minute: 0 },
                ],
            },
        ],
    };
}

const billConfiguration = {
    name: 'Home', timezone: 'America/Los_Angeles', billing_start_day: 15, currency: 'EUR', tariff_ids: [],
};
const stableHistory = { revision: 'archive-v1', latest: new Date('2026-09-19T01:55:00Z'), hasFutureSamples: false };

describe('GET /api/site/[id]/bill-summary', () => {
    afterEach(() => {
        vi.useRealTimers();
        projectionQuery.mockReset().mockResolvedValue({ rows: [] });
    });

    beforeEach(() => {
        vi.clearAllMocks();
        verifyAccessMock.mockResolvedValue(true);
        siteMock.mockResolvedValue({
            id: 'site-a', name: 'Home', timezone: 'America/Los_Angeles', billing_start_day: 15,
            tariffs: [],
        });
        currencyMock.mockResolvedValue('EUR');
        usageMock.mockResolvedValue([
            { cost: 1.2, gridUsage: 6000, tariff: { name: 'Historical utility' }, touName: 'Peak' },
            { cost: -0.1, gridUsage: -2000, tariff: { name: 'Current utility' }, touName: 'Off peak' },
        ]);
        latestMock.mockResolvedValue(new Date('2026-09-19T01:55:00Z'));
        configQuery.mockResolvedValue({ rows: [billConfiguration] });
        historyRevision.mockResolvedValue(stableHistory);
    });

    it('revalidates an unchanged bill without reading history detail or calculating the bill', async () => {
        vi.setSystemTime(new Date('2026-09-19T02:00:00Z'));
        outlookMock.mockResolvedValue({ usage: [], outlook: null });
        const first = await callBillSummary('site-a', 'outlook=1&knownRevision=');
        expect(first.status).toBe(200);
        const { revision } = await first.json();
        expect(revision).toMatch(/^[a-f0-9]{64}$/);

        const unchanged = await callBillSummary('site-a', `outlook=1&knownRevision=${revision}`);

        expect(unchanged.status).toBe(304);
        expect(await unchanged.text()).toBe('');
        expect(unchanged.headers.get('cache-control')).toBe('private, no-store');
        expect(outlookMock).toHaveBeenCalledTimes(1);
        expect(latestMock).toHaveBeenCalledTimes(1);
        expect(currencyMock).not.toHaveBeenCalled();
    });

    it('uses the new plan at local midnight in both timelines and revalidates a future plan edit', async () => {
        vi.setSystemTime(new Date('2026-09-19T02:00:00Z'));
        const current = tariff();
        const future: TariffFixture = {
            ...current, id: 12, name: 'New utility plan',
            seasons: [{ ...current.seasons[0], id: 22, tariff_id: 12, schedules: [
                { ...current.seasons[0].schedules[0], id: 23, season_id: 22,
                    name: 'Early window', from_hour: 0, from_minute: 15, to_hour: 0, to_minute: 30, buy_rate: 0.25 },
                { ...current.seasons[0].schedules[0], id: 24, season_id: 22,
                    from_hour: null, to_hour: null, buy_rate: 0.75 },
            ] }],
        };
        let changeDate = '2026-09-20';
        siteMock.mockResolvedValue({ ...billConfiguration, id: 'site-a', tariffs: [current] });
        configQuery.mockResolvedValue({ rows: [{ ...billConfiguration, tariff_ids: [current.id] }] });
        projectionQuery.mockImplementation(async (sql: string, params?: [number[]]) => {
            if (sql.includes('FROM "TariffEffectivePeriod" WHERE')) {
                return { rows: [
                    { id: 1, tariff_id: current.id, effective_from: '2026-01-01', effective_to: '2026-09-19' },
                    { id: 2, tariff_id: future.id, effective_from: changeDate, effective_to: null },
                ] };
            }
            if (sql.includes('FROM "Tariff" WHERE id = ANY')) {
                return { rows: [current, future].filter(plan => params?.[0].includes(plan.id)) };
            }
            if (sql.includes('FROM "TariffSeason"')) {
                return { rows: [current, future].flatMap(plan => params?.[0].includes(plan.id) ? plan.seasons : []) };
            }
            if (sql.includes('FROM "TariffSchedule"')) {
                return { rows: [current, future].flatMap(plan => plan.seasons).flatMap(season =>
                    params?.[0].includes(season.id) ? season.schedules : []) };
            }
            throw new Error('Unexpected projection query');
        });
        outlookMock.mockResolvedValue({ usage: [], outlook: {
            points: [], observedThrough: stableHistory.latest.toISOString(), complete: true,
        } });

        const first = await callBillSummary('site-a', 'outlook=1&knownRevision=');
        expect(first.status).toBe(200);
        const body = await first.json();
        expect(body.outlook.tariffTimeline).toContainEqual(expect.objectContaining({
            start: '2026-09-20T07:00:00.000Z', tariffName: 'New utility plan', buyRate: 0.75,
        }));
        expect(body.loadTiming.tariffTimeline).toContainEqual(expect.objectContaining({
            start: '2026-09-20T07:15:00.000Z', buyRate: 0.25,
        }));
        expect(body.loadTiming.pricingPeriods).toContainEqual(expect.objectContaining({ name: 'Peak', buyRate: 0.4 }));
        expect((await callBillSummary('site-a', `outlook=1&knownRevision=${body.revision}`)).status).toBe(304);
        changeDate = '2026-09-21';
        const changed = await callBillSummary('site-a', `outlook=1&knownRevision=${body.revision}`);
        expect(changed.status).toBe(200);
        const changedBody = await changed.json();
        expect(changedBody.revision).not.toBe(body.revision);
        expect(changedBody.outlook.tariffTimeline).toContainEqual(expect.objectContaining({
            start: '2026-09-21T07:00:00.000Z', tariffName: 'New utility plan', buyRate: 0.75,
        }));

        // A future plan introduces quarter-hour boundaries, so an hourly
        // revision would incorrectly reuse the timing advice within this hour.
        vi.setSystemTime(new Date('2026-09-19T02:01:00Z'));
        expect((await callBillSummary('site-a', `outlook=1&knownRevision=${changedBody.revision}`)).status).toBe(200);
    });

    it('keeps the previous plan’s energy out of the active Smart Shift balance', async () => {
        const previous = tariff('Previous utility plan');
        const active = { ...tariff('Active utility plan'), id: 12 };
        vi.setSystemTime(new Date('2026-09-21T12:00:00Z'));
        siteMock.mockResolvedValue({ ...billConfiguration, id: 'site-a', tariffs: [active] });
        usageMock.mockResolvedValue([
            { tariff: previous, touName: 'Off peak', gridUsage: -6000, buyRate: 0.1, sellRate: 0.03, cost: -0.18 },
            { tariff: active, touName: 'Off peak', gridUsage: 2000, buyRate: 0.1, sellRate: 0.03, cost: 0.2 },
        ]);

        const response = await callBillSummary('site-a');
        expect(response.status).toBe(200);
        const body = await response.json();
        expect(body.currentBill.periods).toHaveLength(2);
        expect(body.loadTiming.pricingPeriods).toContainEqual(expect.objectContaining({
            name: 'Off peak', cycleNetExportKwh: -2,
        }));
    });

    it('opens and revalidates the mobile outlook without registering forecast demand', async () => {
        const demand = vi.spyOn(SolarForecastRepo.prototype, 'touchForecastDemand').mockResolvedValue(undefined);
        const budget = vi.spyOn(SolarForecastRepo.prototype, 'reserveOpenMeteoSlot').mockResolvedValue({ granted: false, reason: 'exhausted' });
        const weather = vi.spyOn(OpenMeteoClient.prototype, 'forecast').mockRejectedValue(new Error('Unexpected provider call'));
        try {
            outlookMock.mockResolvedValue({ usage: [], outlook: null });
            const response = await callBillSummary('site-a', 'outlook=1&knownRevision=');
            expect(response.status).toBe(200);
            const { revision } = await response.json();
            expect((await callBillSummary('site-a', `outlook=1&knownRevision=${revision}`)).status).toBe(304);
            expect(demand).not.toHaveBeenCalled();
            expect(budget).not.toHaveBeenCalled();
            expect(weather).not.toHaveBeenCalled();
        } finally {
            demand.mockRestore();
            budget.mockRestore();
            weather.mockRestore();
        }
    });

    it('recalculates after a same-timestamp correction or configuration change', async () => {
        vi.setSystemTime(new Date('2026-09-19T02:00:00Z'));
        outlookMock.mockResolvedValue({ usage: [], outlook: null });
        const first = await callBillSummary('site-a', 'outlook=1&knownRevision=');
        const { revision } = await first.json();
        historyRevision.mockResolvedValue({ ...stableHistory, revision: 'archive-corrected' });
        const corrected = await callBillSummary('site-a', `outlook=1&knownRevision=${revision}`);
        expect(corrected.status).toBe(200);
        const correctedBody = await corrected.json();
        expect(correctedBody.revision).not.toBe(revision);
        configQuery.mockResolvedValue({ rows: [{ ...billConfiguration, currency: 'USD' }] });
        const repriced = await callBillSummary('site-a', `outlook=1&knownRevision=${correctedBody.revision}`);
        expect(repriced.status).toBe(200);
        expect(await repriced.json()).toMatchObject({ currentBill: { currency: 'USD' } });
        expect(outlookMock).toHaveBeenCalledTimes(3);
    });

    it('does not give a reusable validator to a bill calculated across an archive write', async () => {
        vi.setSystemTime(new Date('2026-09-19T02:00:00Z'));
        outlookMock.mockResolvedValue({ usage: [], outlook: null });
        historyRevision.mockResolvedValueOnce(stableHistory)
            .mockResolvedValueOnce({ ...stableHistory, revision: 'archive-corrected' });
        const response = await callBillSummary('site-a', 'outlook=1&knownRevision=');
        expect(response.status).toBe(200);
        expect(await response.json()).not.toHaveProperty('revision');
    });

    it('returns the bill without a validator when the stability read fails', async () => {
        vi.setSystemTime(new Date('2026-09-19T02:00:00Z'));
        outlookMock.mockResolvedValue({ usage: [], outlook: null });
        historyRevision.mockReset();
        historyRevision.mockResolvedValueOnce(stableHistory).mockRejectedValue(new Error('pooler timeout'));
        const response = await callBillSummary('site-a', 'outlook=1&knownRevision=');
        expect(response.status).toBe(200);
        expect((await response.json()).revision).toBeUndefined();
    });

    it('refreshes cached site settings when another instance changed them', async () => {
        vi.setSystemTime(new Date('2026-09-19T02:00:00Z'));
        outlookMock.mockResolvedValue({ usage: [], outlook: null });
        const first = await callBillSummary('site-a', 'outlook=1&knownRevision=');
        const { revision } = await first.json();
        const edited = { ...billConfiguration, name: 'New site name', billing_start_day: 16 };
        configQuery.mockResolvedValue({ rows: [edited] });
        siteMock.mockResolvedValueOnce({ ...billConfiguration, id: 'site-a', tariffs: [] })
            .mockResolvedValueOnce({ ...edited, id: 'site-a', tariffs: [] });
        const response = await callBillSummary('site-a', `outlook=1&knownRevision=${revision}`);
        expect(response.status).toBe(200);
        expect(await response.json()).toMatchObject({ site: { name: 'New site name' } });
        expect(invalidateSite).toHaveBeenCalledWith('site-a');
    });

    it('keeps the bill valid across minutes and refreshes timing when the site hour changes', async () => {
        vi.setSystemTime(new Date('2026-09-19T02:00:45Z'));
        outlookMock.mockResolvedValue({ usage: [], outlook: null });
        const first = await callBillSummary('site-a', 'outlook=1&knownRevision=');
        const { revision } = await first.json();
        vi.setSystemTime(new Date('2026-09-19T02:01:00Z'));
        const unchanged = await callBillSummary('site-a', `outlook=1&knownRevision=${revision}`);
        expect(unchanged.status).toBe(304);
        vi.setSystemTime(new Date('2026-09-19T03:00:00Z'));
        const response = await callBillSummary('site-a', `outlook=1&knownRevision=${revision}`);
        expect(response.status).toBe(200);
        expect(await response.json()).toMatchObject({ sources: { calculatedAt: '2026-09-19T03:00:00.000Z' } });
    });

    it('rechecks minute-based tariff schedules as the clock advances', async () => {
        vi.setSystemTime(new Date('2026-09-19T02:00:00Z'));
        const minuteSchedule = tariff();
        minuteSchedule.seasons[0].schedules[0].to_minute = 30;
        configQuery.mockResolvedValue({ rows: [{ ...billConfiguration, tariff_ids: [minuteSchedule.id] }] });
        siteMock.mockResolvedValue({ ...billConfiguration, id: 'site-a', tariffs: [minuteSchedule] });
        outlookMock.mockResolvedValue({ usage: [], outlook: null });
        const first = await callBillSummary('site-a', 'outlook=1&knownRevision=');
        const { revision } = await first.json();
        vi.setSystemTime(new Date('2026-09-19T02:01:00Z'));
        const response = await callBillSummary('site-a', `outlook=1&knownRevision=${revision}`);
        expect(response.status).toBe(200);
    });

    it('uses the canonical billing-cycle aggregator and returns only a compact summary', async () => {
        vi.setSystemTime(new Date('2026-09-19T02:00:00Z'));
        const response = await callBillSummary('site-a');
        const body = await response.json();
        const start = getCurrentCycleStart(15, new Date('2026-09-19T02:00:00Z'), 'America/Los_Angeles');
        const end = getNextCycleStart(15, start, 'America/Los_Angeles');

        expect(response.status).toBe(200);
        expect(usageMock).toHaveBeenCalledWith('site-a', start, end);
        expect(usageMock).toHaveBeenCalledTimes(1);
        expect(latestMock).toHaveBeenCalledTimes(1);
        expect(body.currentBill.estimatedCost).toBeCloseTo(1.1);
        expect(body.currentBill.periods).toEqual([
            { tariffName: 'Historical utility', periodName: 'Peak', netGridKwh: 6, cost: 1.2 },
            { tariffName: 'Current utility', periodName: 'Off peak', netGridKwh: -2, cost: -0.1 },
        ]);
        expect(body.currentBill.periods.reduce((sum: number, period: { cost: number }) => sum + period.cost, 0))
            .toBeCloseTo(body.currentBill.estimatedCost);
        expect(body.currentBill).toMatchObject({
            currency: 'EUR', cycleStart: start.toISOString(), cycleEnd: end.toISOString(),
        });
        expect(body.sources.energyDataThrough).toBe('2026-09-19T01:55:00.000Z');
        expect(JSON.stringify(body)).not.toContain('tariff_content_v2');
        expect(JSON.stringify(body)).not.toContain('gridUsage');
        vi.useRealTimers();
    });

    it('returns the real cycle-wide seasonal credit and matching total for iOS', async () => {
        const { usage } = calculate([-27.471, 18.243], [0.3, 0.31], [0.04, 0.04], { versions: true });
        usageMock.mockResolvedValue(usage);

        const response = await callBillSummary('site-a');
        const body = await response.json();

        expect(response.status).toBe(200);
        expect(body.currentBill.periods).toHaveLength(1);
        expect(body.currentBill.periods[0]).toMatchObject({
            tariffName: 'We energies', periodName: 'ON_PEAK',
        });
        expect(body.currentBill.periods[0].netGridKwh).toBeCloseTo(-9.228, 8);
        expect(body.currentBill.periods[0].cost).toBeCloseTo(-0.36912, 8);
        expect(body.currentBill.estimatedCost).toBeCloseTo(-0.36912, 8);
        expect(usageMock).toHaveBeenCalledTimes(1);
    });

    it('keeps matching period names separate when they belong to different tariff names', async () => {
        usageMock.mockResolvedValue([
            { cost: -1, gridUsage: -25000, tariff: { name: 'Old utility' }, touName: 'On-Peak' },
            { cost: 3, gridUsage: 10000, tariff: { name: 'New utility' }, touName: 'On-Peak' },
        ]);

        const response = await callBillSummary('site-a');
        const body = await response.json();

        expect(body.currentBill.periods).toEqual([
            { tariffName: 'Old utility', periodName: 'On-Peak', netGridKwh: -25, cost: -1 },
            { tariffName: 'New utility', periodName: 'On-Peak', netGridKwh: 10, cost: 3 },
        ]);
        expect(body.currentBill.estimatedCost).toBe(2);
    });

    it('does not read site or billing data for an unauthorized site', async () => {
        verifyAccessMock.mockResolvedValue(false);

        const response = await callBillSummary('site-b', 'outlook=1&knownRevision=any');

        expect(response.status).toBe(401);
        expect(siteMock).not.toHaveBeenCalled();
        expect(usageMock).not.toHaveBeenCalled();
        expect(configQuery).not.toHaveBeenCalled();
        expect(historyRevision).not.toHaveBeenCalled();
    });

    it('leaves the estimate unknown when the billing aggregation has no rows', async () => {
        usageMock.mockResolvedValue([]);

        const response = await callBillSummary('site-a');
        const body = await response.json();

        expect(body.currentBill.estimatedCost).toBeNull();
        expect(body.currentBill.periods).toEqual([]);
    });

    it('returns canonical current-season load timing detail using the existing cycle usage query', async () => {
        vi.setSystemTime(new Date('2026-09-19T02:00:00Z'));
        siteMock.mockResolvedValue({
            id: 'site-a', name: 'Home', timezone: 'America/Los_Angeles', billing_start_day: 15,
            tariffs: [tariff()],
        });
        usageMock.mockResolvedValue([
            { start: new Date('2026-09-18T23:00:00Z'), cost: 2.4, gridUsage: 6000, homeUsage: 0, solarProduction: 0, batteryChange: 0, tariff: tariff(), touName: 'Peak', buyRate: 0.4, sellRate: 0.05 },
        ]);

        const response = await callBillSummary('site-a');
        const body = await response.json();

        expect(response.status).toBe(200);
        expect(usageMock).toHaveBeenCalledTimes(1);
        expect(body.loadTiming).toMatchObject({
            hasTariff: true,
            hasCycleData: true,
            activeIsCheapest: true,
            periods: [{ name: 'Peak', marginalCost: 0.4, basis: 'buy', cycleNetExportKwh: -6, isActive: true, buyRate: 0.4, sellRate: 0.05 }],
            pricingPeriods: expect.arrayContaining([
                expect.objectContaining({ name: 'Peak', isActive: true }),
                expect.objectContaining({ name: 'Off peak', marginalCost: 0.1, basis: 'neutral', cycleNetExportKwh: 0, buyRate: 0.1, sellRate: 0.03 }),
            ]),
            nextCheaper: null,
        });
        expect(body.loadTiming.periods[0].nextStartPhrase).toBeNull();
        expect(body.loadTiming.pricingPeriods.find((period: { name: string }) => period.name === 'Off peak').nextStartPhrase).toEqual(expect.any(String));
        expect(body.loadTiming.pricingPeriods).not.toEqual(expect.arrayContaining([expect.objectContaining({ name: 'Winter peak' })]));
        expect(body.loadTiming.tariffTimeline[0]).toMatchObject({
            start: '2026-09-19T01:55:00.000Z',
            end: '2026-09-19T03:00:00.000Z',
            periodKey: 'Peak', name: 'Peak', buyRate: 0.4, sellRate: 0.05,
        });
        expect(body.loadTiming.tariffTimeline.at(-1)?.end).toBe(body.currentBill.cycleEnd);
        expect(body.loadTiming.tariffTimeline[1]).toMatchObject({
            start: '2026-09-19T03:00:00.000Z', periodKey: 'Off peak', name: 'Off peak', buyRate: 0.1, sellRate: 0.03,
        });
        expect(body.sources).toEqual({ calculatedAt: '2026-09-19T02:00:00.000Z', energyDataThrough: '2026-09-19T01:55:00.000Z' });
        expect(siteMock).toHaveBeenCalledTimes(1);
        expect(currencyMock).toHaveBeenCalledTimes(1);
        expect(JSON.stringify(body)).not.toContain('tariff_content_v2');
        expect(JSON.stringify(body)).not.toContain('gridUsage');
        vi.useRealTimers();
    });

    it('tariffTimelineReachesBillDate', async () => {
        // Billing day 9: on 2026-09-19 the cycle ends 2026-10-09, 20 days out.
        vi.setSystemTime(new Date('2026-09-19T02:00:00Z'));
        siteMock.mockResolvedValue({
            id: 'site-a', name: 'Home', timezone: 'America/Los_Angeles', billing_start_day: 9,
            tariffs: [tariff()],
        });
        usageMock.mockResolvedValue([
            { start: new Date('2026-09-18T23:00:00Z'), cost: 2.4, gridUsage: 6000, homeUsage: 0, solarProduction: 0, batteryChange: 0, tariff: tariff(), touName: 'Peak', buyRate: 0.4, sellRate: 0.05 },
        ]);

        const startedAt = performance.now();
        const body = await (await callBillSummary('site-a')).json();
        const elapsedMs = performance.now() - startedAt;

        expect(body.currentBill.cycleEnd).toBe('2026-10-09T07:00:00.000Z');
        expect(body.loadTiming.tariffTimeline.at(-1)?.end).toBe('2026-10-09T07:00:00.000Z');
        // The walk crosses the Summer → Winter season change on Oct 1.
        expect(body.loadTiming.tariffTimeline.at(-1)?.name).toBe('Winter peak');
        console.info(`[bill-summary] 20-day timeline built in ${elapsedMs.toFixed(1)} ms`);
        vi.useRealTimers();
    });

    it('keeps a seven-day tariff timeline when the bill date is sooner', async () => {
        // Billing day 22: on 2026-09-19 the cycle ends 2026-09-22, 3 days out.
        vi.setSystemTime(new Date('2026-09-19T02:00:00Z'));
        siteMock.mockResolvedValue({
            id: 'site-a', name: 'Home', timezone: 'America/Los_Angeles', billing_start_day: 22,
            tariffs: [tariff()],
        });
        usageMock.mockResolvedValue([
            { start: new Date('2026-09-18T23:00:00Z'), cost: 2.4, gridUsage: 6000, homeUsage: 0, solarProduction: 0, batteryChange: 0, tariff: tariff(), touName: 'Peak', buyRate: 0.4, sellRate: 0.05 },
        ]);

        const body = await (await callBillSummary('site-a')).json();

        expect(body.currentBill.cycleEnd).toBe('2026-09-22T07:00:00.000Z');
        expect(body.loadTiming.tariffTimeline.at(-1)?.end).toBe('2026-09-26T02:00:00.000Z');
        vi.useRealTimers();
    });

    it('covers the hour-old balance the forecast-free card still accepts', async () => {
        vi.setSystemTime(new Date('2026-09-19T02:00:00Z'));
        siteMock.mockResolvedValue({
            id: 'site-a', name: 'Home', timezone: 'America/Los_Angeles', billing_start_day: 15,
            tariffs: [tariff()],
        });
        usageMock.mockResolvedValue([
            { start: new Date('2026-09-18T23:00:00Z'), cost: 2.4, gridUsage: 6000, homeUsage: 0, solarProduction: 0, batteryChange: 0, tariff: tariff(), touName: 'Peak', buyRate: 0.4, sellRate: 0.05 },
        ]);
        // 45 minutes old: inside the app's 60-minute forecast-free window.
        latestMock.mockResolvedValue(new Date('2026-09-19T01:15:00Z'));

        const body = await (await callBillSummary('site-a')).json();

        expect(body.loadTiming.tariffTimeline[0].start).toBe('2026-09-19T01:15:00.000Z');
        vi.useRealTimers();
    });

    it('clamps the tariff timeline start to the usable freshness window for a stale site', async () => {
        vi.setSystemTime(new Date('2026-09-19T02:00:00Z'));
        siteMock.mockResolvedValue({
            id: 'site-a', name: 'Home', timezone: 'America/Los_Angeles', billing_start_day: 15,
            tariffs: [tariff()],
        });
        usageMock.mockResolvedValue([
            { start: new Date('2026-09-18T23:00:00Z'), cost: 2.4, gridUsage: 6000, homeUsage: 0, solarProduction: 0, batteryChange: 0, tariff: tariff(), touName: 'Peak', buyRate: 0.4, sellRate: 0.05 },
        ]);
        // A site that stopped reporting eight months ago.
        latestMock.mockResolvedValue(new Date('2026-01-19T02:00:00Z'));

        const response = await callBillSummary('site-a');
        const body = await response.json();

        expect(response.status).toBe(200);
        // The reported source is still the true last sample; only the walk is
        // bounded, so the app sees the staleness for itself.
        expect(body.sources.energyDataThrough).toBe('2026-01-19T02:00:00.000Z');
        expect(body.loadTiming.tariffTimeline[0].start).toBe('2026-09-19T01:00:00.000Z');
        expect(body.loadTiming.tariffTimeline.at(-1)?.end).toBe(body.currentBill.cycleEnd);
        vi.useRealTimers();
    });

    it('provides explicit unavailable pricing when no tariff or cycle data exists', async () => {
        usageMock.mockResolvedValue([]);

        const response = await callBillSummary('site-a');
        const body = await response.json();

        expect(body.loadTiming).toBeNull();
        expect(usageMock).toHaveBeenCalledTimes(1);
    });

    it('does not infer a configured tariff from historical usage alone', async () => {
        usageMock.mockResolvedValue([
            { start: new Date('2026-09-18T23:00:00Z'), cost: 1, gridUsage: 1000, homeUsage: 0, solarProduction: 0, batteryChange: 0, tariff: tariff(), touName: 'Peak', buyRate: 0.4, sellRate: 0.05 },
        ]);

        const response = await callBillSummary('site-a');
        const body = await response.json();

        expect(body.loadTiming).toBeNull();
        expect(body.currentBill.periods).toHaveLength(1);
        expect(usageMock).toHaveBeenCalledTimes(1);
    });

    it('includes configured pricing periods when the cycle has no observations', async () => {
        // The configured periods below belong to the summer tariff fixture.
        vi.setSystemTime(new Date('2026-09-19T02:00:00Z'));
        siteMock.mockResolvedValue({
            id: 'site-a', name: 'Home', timezone: 'America/Los_Angeles', billing_start_day: 15,
            tariffs: [tariff()],
        });
        usageMock.mockResolvedValue([]);

        const response = await callBillSummary('site-a');
        const body = await response.json();

        expect(body.loadTiming.hasCycleData).toBe(false);
        expect(body.loadTiming.periods).toEqual([]);
        expect(body.loadTiming.pricingPeriods).toEqual(expect.arrayContaining([
            expect.objectContaining({ name: 'Peak', marginalCost: 0.4, basis: 'neutral' }),
            expect.objectContaining({ name: 'Off peak', marginalCost: 0.1, basis: 'neutral' }),
        ]));
        expect(body.loadTiming.nextCheaper).toBeNull();
        expect(usageMock).toHaveBeenCalledTimes(1);
        vi.useRealTimers();
    });

    it('uses required season rates when active schedule overrides are absent', async () => {
        const configured = tariff();
        configured.seasons[0].schedules[0].buy_rate = null;
        configured.seasons[0].schedules[0].sell_rate = null;
        siteMock.mockResolvedValue({
            id: 'site-a', name: 'Home', timezone: 'America/Los_Angeles', billing_start_day: 15,
            tariffs: [configured],
        });
        usageMock.mockResolvedValue([
            { start: new Date('2026-09-18T23:00:00Z'), cost: 2.4, gridUsage: -6000, homeUsage: 0, solarProduction: 0, batteryChange: 0, tariff: configured, touName: 'Peak', buyRate: 0.4, sellRate: 0.05 },
        ]);
        vi.setSystemTime(new Date('2026-09-19T02:00:00Z'));

        const response = await callBillSummary('site-a');
        const body = await response.json();

        expect(body.loadTiming.periods).toEqual(expect.arrayContaining([
            expect.objectContaining({ name: 'Peak', marginalCost: 0.05, basis: 'sell', buyRate: 0.4, sellRate: 0.05 }),
        ]));
        expect(body.loadTiming.pricingPeriods).toEqual(expect.arrayContaining([
            expect.objectContaining({ name: 'Off peak', marginalCost: 0.1, buyRate: 0.1, sellRate: 0.03 }),
        ]));
        expect(body.loadTiming.periods[0].buyRate).not.toBe(0);
        vi.useRealTimers();
    });

    it('returns unknown detail when malformed tariff data has no resolvable season rates', async () => {
        const configured = tariff();
        configured.seasons[0].buy_rate = null as unknown as number;
        configured.seasons[0].sell_rate = null as unknown as number;
        configured.seasons[0].schedules[0].buy_rate = null;
        configured.seasons[0].schedules[0].sell_rate = null;
        siteMock.mockResolvedValue({
            id: 'site-a', name: 'Home', timezone: 'America/Los_Angeles', billing_start_day: 15,
            tariffs: [configured],
        });
        usageMock.mockResolvedValue([
            { start: new Date('2026-09-18T23:00:00Z'), cost: 2.4, gridUsage: 6000, homeUsage: 0, solarProduction: 0, batteryChange: 0, tariff: configured, touName: 'Peak', buyRate: undefined, sellRate: undefined },
        ]);
        vi.setSystemTime(new Date('2026-09-19T02:00:00Z'));

        const response = await callBillSummary('site-a');
        const body = await response.json();

        expect(body.loadTiming).toBeNull();
        vi.useRealTimers();
    });

    it('returns unknown detail when another current-season period has no effective rates', async () => {
        const configured = tariff();
        configured.seasons[0].schedules[1].buy_rate = null;
        configured.seasons[0].schedules[1].sell_rate = null;
        configured.seasons[0].buy_rate = null as unknown as number;
        configured.seasons[0].sell_rate = null as unknown as number;
        siteMock.mockResolvedValue({
            id: 'site-a', name: 'Home', timezone: 'America/Los_Angeles', billing_start_day: 15,
            tariffs: [configured],
        });
        usageMock.mockResolvedValue([
            { start: new Date('2026-09-18T23:00:00Z'), cost: 2.4, gridUsage: 6000, homeUsage: 0, solarProduction: 0, batteryChange: 0, tariff: configured, touName: 'Peak', buyRate: 0.4, sellRate: 0.05 },
        ]);
        vi.setSystemTime(new Date('2026-09-19T02:00:00Z'));

        const response = await callBillSummary('site-a');
        const body = await response.json();

        expect(body.loadTiming).toBeNull();
        vi.useRealTimers();
    });

    it('accepts legitimate zero rates for every current-season period', async () => {
        const configured = tariff();
        configured.seasons[0].buy_rate = 0;
        configured.seasons[0].sell_rate = 0;
        for (const period of configured.seasons[0].schedules) {
            period.buy_rate = null;
            period.sell_rate = null;
        }
        siteMock.mockResolvedValue({
            id: 'site-a', name: 'Home', timezone: 'America/Los_Angeles', billing_start_day: 15,
            tariffs: [configured],
        });
        usageMock.mockResolvedValue([
            { start: new Date('2026-09-18T23:00:00Z'), cost: 0, gridUsage: 0, homeUsage: 0, solarProduction: 0, batteryChange: 0, tariff: configured, touName: 'Peak', buyRate: 0, sellRate: 0 },
        ]);
        vi.setSystemTime(new Date('2026-09-19T02:00:00Z'));

        const response = await callBillSummary('site-a');
        const body = await response.json();

        expect(body.loadTiming).not.toBeNull();
        expect(body.loadTiming.pricingPeriods).toEqual(expect.arrayContaining([
            expect.objectContaining({ name: 'Off peak', buyRate: 0, sellRate: 0, marginalCost: 0 }),
        ]));
        vi.useRealTimers();
    });

    it('does not include detail data for an unauthorized site', async () => {
        verifyAccessMock.mockResolvedValue(false);

        const response = await callBillSummary('site-a');
        const body = await response.json();

        expect(response.status).toBe(401);
        expect(body).not.toHaveProperty('loadTiming');
        expect(usageMock).not.toHaveBeenCalled();
    });
});

it('returns missing pricing without a numeric bill or load timing when attribution is incomplete', async () => {
    const { IncompleteTariffAttributionError } = await import('@/lib/billing-availability');
    verifyAccessMock.mockResolvedValue(true);
    siteMock.mockResolvedValue({ id: 'site-a', name: 'Home', timezone: 'UTC', billing_start_day: 1, tariffs: [] });
    currencyMock.mockResolvedValue('USD');
    latestMock.mockResolvedValue(new Date());
    usageMock.mockRejectedValueOnce(new IncompleteTariffAttributionError());
    const response = await callBillSummary('site-a');
    expect(response.status).toBe(200);
    expect(await response.json()).toMatchObject({ currentBill: { status: 'incomplete-attribution', estimatedCost: null, periods: [] }, loadTiming: null });
});

it('serves opt-in outlook from the same bounded read as the bill', async () => {
    verifyAccessMock.mockResolvedValue(true);
    siteMock.mockResolvedValue({ id: 'site-a', name: 'Home', timezone: 'UTC', billing_start_day: 1, tariffs: [tariff()] });
    currencyMock.mockResolvedValue('USD');
    latestMock.mockResolvedValue(new Date());
    const usage = calculate([-27.471, 18.243]).usage;
    outlookMock.mockResolvedValue({ usage, outlook: {
        points: [], observedThrough: new Date().toISOString(), complete: true,
    } });
    usageMock.mockClear();
    const response = await callBillSummary('site-a', 'outlook=1');
    const body = await response.json();
    expect(response.status).toBe(200);
    expect(body.currentBill.estimatedCost).toBeCloseTo(-0.36912);
    expect(body.outlook.complete).toBe(true);
    expect(body.outlook.tariffTimeline[0].tariffName).toBe('Seasonal utility');
    expect(usageMock).not.toHaveBeenCalled();
});

it('attaches tariffReattribution when active and invalidates knownRevision across transitions', async () => {
    vi.useFakeTimers();
    try {
        verifyAccessMock.mockResolvedValue(true);
        const currentSite = { id: 'site-a', name: 'Home', timezone: 'UTC', billing_start_day: 1, tariffs: [tariff()] };
        siteMock.mockResolvedValue(currentSite);
        currencyMock.mockResolvedValue('USD');
        latestMock.mockResolvedValue(new Date('2026-06-15T10:00:00Z'));
        vi.setSystemTime(new Date('2026-06-15T12:00:00Z'));
        outlookMock.mockResolvedValue({ usage: calculate([-10]).usage, outlook: null });
        historyRevision.mockResolvedValue({ latest: new Date('2026-06-15T10:00:00Z'), hasFutureSamples: false, revision: 'h1' });
        configQuery.mockResolvedValue({ rows: [{ name: 'Home', timezone: 'UTC', billing_start_day: 1, currency: 'USD', tariff_ids: [1] }] });

        const job = {
            status: 'running' as const,
            fromDate: '2026-01-01',
            toDate: null,
            totalDays: 100,
            processedDays: 25,
            updatedDays: 10,
            lastError: null,
            updatedAt: '2026-06-15T11:59:00Z',
        };
        reattributionMock.mockResolvedValue(job);
        const first = await callBillSummary('site-a', 'outlook=1&knownRevision=stale');
        expect(first.status).toBe(200);
        const firstBody = await first.json();
        expect(firstBody.tariffReattribution).toEqual(job);
        expect(firstBody.revision).toBeTruthy();

        reattributionMock.mockResolvedValue({ ...job, processedDays: 50 });
        const afterProgress = await callBillSummary('site-a', `outlook=1&knownRevision=${firstBody.revision}`);
        expect(afterProgress.status).toBe(200);
        expect((await afterProgress.json()).tariffReattribution.processedDays).toBe(50);

        reattributionMock.mockResolvedValue(null);
        const afterDone = await callBillSummary('site-a', `outlook=1&knownRevision=${firstBody.revision}`);
        expect(afterDone.status).toBe(200);
        expect((await afterDone.json()).tariffReattribution).toBeUndefined();
    } finally {
        vi.useRealTimers();
    }
});
