import type { DayRecordJson } from '../day-records';
import type { EnergyData, Tariff } from '../db-types';
import { energyToAveragePower } from '../energy-utils';
import { activePeriodSurplusKwh } from '../headroom-from-bins';
import { glyphForHeadroom, profileForHeadroom } from '../load-affordance';
import type { MobileLivePowerContract } from '../mobile-dashboard-contract';
import { getCurrentTariffLabel, Schedule } from '../schedule';
import type {
    SiteLiveDataHeadroom,
    SiteLiveSparklinePoint,
    SiteLiveSparklines,
    SiteLiveSparklineScale,
    SiteLiveSparklineScales,
} from '../site-live-data-client';
import { formatYmdInTimeZone } from '../data-sync-client';
import { sumTodayRows, type TodayTotals } from '../today-totals';

/**
 * Pure projections the web SiteStore derives from its primitives (`today` and
 * `yesterday` day records, `power`, `tariffs`, prior-cycle balances), so
 * HeaderLiveStats needs no server-computed sparklines, tariff label or
 * headroom. Mirrors the server derivations they replaced in `/live`.
 */

const SLOT_MS = 5 * 60 * 1000;
const BIN_MS = 15 * 60 * 1000;
export const SPARKLINE_WINDOW_MS = 24 * 60 * 60 * 1000;

/** Completed-days cycle balances (Wh per TOU period), from the cached server rollup. */
export interface PriorCycleBalances {
    cycleStart: string;
    /** Site-local `YYYY-MM-DD` whose midnight the rollup runs up to (exclusive). */
    throughDay: string;
    /** One row per stored tariff bucket: TOU period name and net grid Wh (positive = import). */
    usage: { touName: string; gridUsage: number }[];
}

type Metric = 'solar' | 'grid' | 'load';
const METRIC_SLOTS: Record<Metric, 'solarWh' | 'gridWh' | 'loadWh'> = { solar: 'solarWh', grid: 'gridWh', load: 'loadWh' };

/**
 * 15-minute average-watt points from the days' 5-minute Wh slots (missing
 * slots skipped), oldest first, followed by the live reading. Shows the
 * rolling `SPARKLINE_WINDOW_MS` before `now`; scales span what is shown.
 */
export function buildSparklines(
    days: readonly (DayRecordJson | null | undefined)[],
    power: Pick<MobileLivePowerContract, 'live' | 'sources'> | null,
    now: Date,
): { series: SiteLiveSparklines; scales: SiteLiveSparklineScales } {
    const windowStart = +now - SPARKLINE_WINDOW_MS;
    const ordered = days
        .filter((day): day is DayRecordJson => Boolean(day))
        .sort((a, b) => Date.parse(a.dayStart) - Date.parse(b.dayStart));

    const bins = new Map<number, { solar: number; grid: number; load: number; count: number }>();
    for (const day of ordered) {
        const dayStart = Date.parse(day.dayStart);
        const load = day.loadWh ?? [];
        for (let slot = 0; slot < load.length; slot++) {
            const solarWh = day.solarWh?.[slot];
            const gridWh = day.gridWh?.[slot];
            const loadWh = load[slot];
            if (solarWh == null || gridWh == null || loadWh == null) continue;
            const t = dayStart + slot * SLOT_MS;
            if (t < windowStart || t > +now) continue;
            const key = Math.floor(t / BIN_MS) * BIN_MS;
            const bin = bins.get(key) ?? { solar: 0, grid: 0, load: 0, count: 0 };
            bin.solar += solarWh;
            bin.grid += gridWh;
            bin.load += loadWh;
            bin.count += 1;
            bins.set(key, bin);
        }
    }

    const keys = [...bins.keys()].sort((a, b) => a - b);
    const series: SiteLiveSparklines = { solar: [], grid: [], load: [] };
    for (const key of keys) {
        const bin = bins.get(key)!;
        const timestamp = new Date(key).toISOString();
        for (const metric of Object.keys(METRIC_SLOTS) as Metric[]) {
            // Average of the bin's 5-minute samples, as average power.
            series[metric].push({ timestamp, watts: energyToAveragePower(bin[metric] / bin.count) });
        }
    }

    if (power) {
        const liveAt = power.sources.liveStatusAt && Number.isFinite(Date.parse(power.sources.liveStatusAt))
            ? new Date(power.sources.liveStatusAt).toISOString()
            : now.toISOString();
        const live: Record<Metric, number> = {
            solar: power.live.solarPower,
            grid: power.live.gridPower,
            load: power.live.loadPower,
        };
        for (const metric of Object.keys(METRIC_SLOTS) as Metric[]) {
            const points = series[metric];
            const last = points.at(-1);
            // A stale reading older than the newest bin would break time order.
            if (last && Date.parse(liveAt) < Date.parse(last.timestamp)) continue;
            if (last?.timestamp === liveAt) points.pop();
            points.push({ timestamp: liveAt, watts: live[metric] });
        }
    }

    const toScale = (points: SiteLiveSparklinePoint[]): SiteLiveSparklineScale => {
        if (points.length === 0) return { minWatts: 0, maxWatts: 0 };
        const watts = points.map(point => point.watts);
        return { minWatts: Math.min(...watts), maxWatts: Math.max(...watts) };
    };

    return {
        series,
        scales: { solar: toScale(series.solar), grid: toScale(series.grid), load: toScale(series.load) },
    };
}

/** "Season - Tariff" for the rate in effect at `now`, or "Unknown". */
export function deriveActiveTariffLabel(tariffs: readonly Tariff[], timeZone: string | null | undefined, now: Date): string {
    return getCurrentTariffLabel({ tariffs: [...tariffs], timezone: timeZone ?? undefined }, now);
}

/** Today's net export per TOU period (kWh, export positive) from the day's 5-minute grid slots. */
export function todayNetExportByPeriodFromDay(day: DayRecordJson, schedule: Schedule, now: Date): Map<string, number> {
    const byPeriod = new Map<string, number>();
    const dayStart = Date.parse(day.dayStart);
    const grid = day.gridWh ?? [];
    for (let slot = 0; slot < grid.length; slot++) {
        const gridWh = grid[slot];
        if (gridWh == null) continue;
        const at = new Date(dayStart + slot * SLOT_MS);
        if (+at > +now) break;
        const period = schedule.getTariffPeriod(at);
        if (!period) continue;
        const name = period.schedule.name || 'Standard';
        byPeriod.set(name, (byPeriod.get(name) ?? 0) - gridWh / 1000);
    }
    return byPeriod;
}

export interface LoadHeadroomInput {
    tariffs: readonly Tariff[];
    timeZone: string | null | undefined;
    today: DayRecordJson | null;
    priorCycle: PriorCycleBalances | null;
    now: Date;
}

/**
 * Cycle-to-date surplus for the active TOU period: prior completed days from
 * the server rollup plus today's slots. Unknown (null) without a tariff, an
 * active period, or a rollup that runs up to today's midnight; once the site
 * day rolls over the rollup is a day short until the next server render.
 */
export function deriveLoadHeadroom({ tariffs, timeZone, today, priorCycle, now }: LoadHeadroomInput): SiteLiveDataHeadroom | null {
    if (tariffs.length === 0 || !timeZone || !priorCycle) return null;
    if (formatYmdInTimeZone(now, timeZone) !== priorCycle.throughDay) return null;
    const schedule = new Schedule([...tariffs], timeZone);
    const active = schedule.getTariffPeriod(now);
    if (!active) return null;
    const periodName = active.schedule.name || 'Standard';
    const todayByPeriod = today && today.day === priorCycle.throughDay
        ? todayNetExportByPeriodFromDay(today, schedule, now)
        : new Map<string, number>();
    const surplusKwh = activePeriodSurplusKwh(priorCycle.usage, todayByPeriod, periodName);
    // No stored samples this cycle: unknown, not a confirmed zero.
    if (surplusKwh === null) return null;
    return {
        surplusKwh,
        periodName,
        glyph: glyphForHeadroom(surplusKwh),
        profileLabel: profileForHeadroom(surplusKwh)?.label ?? null,
    };
}

/** Stable identifier for the active TOU period at `now` (tariff, season, schedule name), or null. */
export function activePeriodKey(tariffs: readonly Tariff[], timeZone: string | null | undefined, now: Date): string | null {
    if (tariffs.length === 0 || !timeZone) return null;
    const tp = new Schedule([...tariffs], timeZone).getTariffPeriod(now);
    if (!tp) return null;
    return `${tp.tariff.id}:${tp.season.name ?? ''}:${tp.schedule.name || 'Standard'}`;
}

/**
 * Convert non-null 5-minute slots in `day` at or before `now` into
 * `EnergyData` rows, preserving `EnergyData` Wh units and sign conventions
 * (`battery_power` + = charge, `grid_power` + = import).
 */
export function dayToEnergyRows(day: DayRecordJson | null | undefined, now: Date): EnergyData[] {
    if (!day) return [];
    const dayStart = Date.parse(day.dayStart);
    if (!Number.isFinite(dayStart)) return [];
    const slotCount = Math.max(
        day.solarWh?.length ?? 0,
        day.loadWh?.length ?? 0,
        day.gridWh?.length ?? 0,
        day.batteryWh?.length ?? 0,
    );
    const cutoff = +now;
    const rows: EnergyData[] = [];
    for (let slot = 0; slot < slotCount; slot++) {
        const t = dayStart + slot * SLOT_MS;
        if (t > cutoff) break;
        const solarWh = day.solarWh?.[slot];
        const loadWh = day.loadWh?.[slot];
        const gridWh = day.gridWh?.[slot];
        const batteryWh = day.batteryWh?.[slot];
        if (solarWh == null || loadWh == null || gridWh == null || batteryWh == null) continue;
        rows.push({
            timestamp: new Date(t),
            site_id: '',
            tariff_id: 0,
            tariff_schedule_id: null,
            load_power: loadWh,
            solar_power: solarWh,
            grid_power: gridWh,
            battery_power: batteryWh,
            battery_soc: day.batterySoc?.[slot] ?? null,
        });
    }
    if (day.extraSamples?.length) {
        for (const extra of day.extraSamples) {
            const t = Date.parse(extra.timestamp);
            if (!Number.isFinite(t) || t > cutoff) continue;
            rows.push({
                timestamp: new Date(t),
                site_id: '',
                tariff_id: 0,
                tariff_schedule_id: null,
                load_power: extra.loadWh,
                solar_power: extra.solarWh,
                grid_power: extra.gridWh,
                battery_power: extra.batteryWh,
                battery_soc: extra.batterySoc,
            });
        }
        rows.sort((a, b) => +a.timestamp - +b.timestamp);
    }
    return rows;
}

/** Canonical today-so-far totals derived from `day`'s 5-minute slots up to `now`. */
export function todayTotalsFromDay(day: DayRecordJson | null | undefined, now: Date): TodayTotals {
    return sumTodayRows(dayToEnergyRows(day, now));
}

export interface TodayPeriodUsage {
    touName?: string;
    tariff: { id: number };
    solarProduction: number;
    homeUsage: number;
    gridUsage: number;
}

/** Today's solar, home, and grid Wh grouped by TOU period up to `now`. */
export function todayPeriodsFromDay(
    day: DayRecordJson | null | undefined,
    schedule: Schedule | null,
    now: Date,
): TodayPeriodUsage[] {
    const rows = dayToEnergyRows(day, now);
    if (rows.length === 0) return [];
    const byName = new Map<string, TodayPeriodUsage>();
    for (const row of rows) {
        const tp = schedule ? schedule.getTariffPeriod(row.timestamp) : null;
        const touName = tp ? (tp.schedule.name || 'Standard') : 'Unknown';
        const tariffId = tp ? tp.tariff.id : 0;
        let entry = byName.get(touName);
        if (!entry) {
            entry = { touName, tariff: { id: tariffId }, solarProduction: 0, homeUsage: 0, gridUsage: 0 };
            byName.set(touName, entry);
        }
        entry.solarProduction += row.solar_power;
        entry.homeUsage += row.load_power;
        entry.gridUsage += row.grid_power;
    }
    return Array.from(byName.values());
}

export interface LatestSlotPower {
    timestamp: Date;
    solarPower: number;
    loadPower: number;
    gridPower: number;
    batteryPower: number;
    batterySoc: number | null;
}

/** Latest non-null 5-minute slot in `day` at or before `now`, converted to average watts in LIVE sign convention (`batteryPower` + = discharge). */
export function latestSlotPower(day: DayRecordJson | null | undefined, now?: Date): LatestSlotPower | null {
    if (!day) return null;
    const dayStart = Date.parse(day.dayStart);
    if (!Number.isFinite(dayStart)) return null;
    const slotCount = Math.max(
        day.solarWh?.length ?? 0,
        day.loadWh?.length ?? 0,
        day.gridWh?.length ?? 0,
        day.batteryWh?.length ?? 0,
    );
    const cutoff = now !== undefined ? +now : Infinity;
    let best: LatestSlotPower | null = null;
    for (let slot = slotCount - 1; slot >= 0; slot--) {
        const t = dayStart + slot * SLOT_MS;
        if (t > cutoff) continue;
        const solarWh = day.solarWh?.[slot];
        const loadWh = day.loadWh?.[slot];
        const gridWh = day.gridWh?.[slot];
        const batteryWh = day.batteryWh?.[slot];
        if (solarWh == null || loadWh == null || gridWh == null || batteryWh == null) continue;
        best = {
            timestamp: new Date(t),
            solarPower: energyToAveragePower(solarWh),
            loadPower: energyToAveragePower(loadWh),
            gridPower: energyToAveragePower(gridWh),
            // Stored batteryWh is + = charge; negate to match LIVE (+ = discharge).
            batteryPower: 0 - energyToAveragePower(batteryWh),
            batterySoc: day.batterySoc?.[slot] ?? null,
        };
        break;
    }
    if (day.extraSamples?.length) {
        for (const extra of day.extraSamples) {
            const t = Date.parse(extra.timestamp);
            if (!Number.isFinite(t) || t > cutoff) continue;
            if (best && t <= +best.timestamp) continue;
            best = {
                timestamp: new Date(t),
                solarPower: energyToAveragePower(extra.solarWh),
                loadPower: energyToAveragePower(extra.loadWh),
                gridPower: energyToAveragePower(extra.gridWh),
                batteryPower: 0 - energyToAveragePower(extra.batteryWh),
                batterySoc: extra.batterySoc,
            };
        }
    }
    return best;
}
