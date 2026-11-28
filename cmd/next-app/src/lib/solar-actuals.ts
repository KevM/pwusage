import { addDaysInSiteTimezone, formatSiteDate, getSiteMidnight } from './date-utils';
import type { SolarHistoryDay } from './prototypes/compact-history-store';
import { readSolarDaysWithSettledCache } from './settled-solar-archive-cache';
import type { SolarActualsHourDTO } from './solar-forecast-wasm';

export const SOLAR_ACTUALS_DAYS = 14;

export interface AggregateSolarActualsParams {
  siteId: string;
  timeZone: string;
  now?: Date;
  readDays?: (params: {
    siteId: string;
    timeZone: string;
    fromDay: string;
    endDay: string;
    now: Date;
  }) => Promise<SolarHistoryDay[]>;
}

/**
 * Aggregates 5-minute `EnergyDayArchive` solar samples for the last 14 site-local days
 * (with a 1-day margin for non-integer UTC offsets) through today's open day into
 * elapsed UTC hourly actuals matching `SolarHistoryStore.hourlyActuals`.
 */
export async function aggregateSolarActuals(params: AggregateSolarActualsParams): Promise<SolarActualsHourDTO[]> {
  const { siteId, timeZone } = params;
  const now = params.now ?? new Date();
  const todayMidnight = getSiteMidnight(now, timeZone);
  const windowStart = addDaysInSiteTimezone(todayMidnight, -SOLAR_ACTUALS_DAYS, timeZone);
  const fromDay = formatSiteDate(addDaysInSiteTimezone(windowStart, -1, timeZone), timeZone);
  const endDay = formatSiteDate(addDaysInSiteTimezone(todayMidnight, 1, timeZone), timeZone);

  const readDays =
    params.readDays ??
    ((args) =>
      readSolarDaysWithSettledCache({
        siteId: args.siteId,
        timeZone: args.timeZone,
        fromDay: args.fromDay,
        endDay: args.endDay,
        now: args.now,
      }));

  const days = await readDays({ siteId, timeZone, fromDay, endDay, now });
  return aggregateSolarActualsFromDays(days, windowStart, now);
}

export function aggregateSolarActualsFromDays(
  days: SolarHistoryDay[],
  windowStart: Date,
  now: Date,
): SolarActualsHourDTO[] {
  const startMs = windowStart.getTime();
  const nowMs = now.getTime();
  const nowSec = Math.floor(nowMs / 1000);

  const buckets = new Map<number, { slots: Map<number, number>; invalid: boolean }>();

  for (const day of days) {
    for (const sample of day.samples) {
      const ms = sample.timestamp.getTime();
      if (!Number.isFinite(ms) || ms < startMs || ms > nowMs) {
        continue;
      }

      const tsSec = Math.floor(ms / 1000);
      const hourStartSec = Math.floor(tsSec / 3600) * 3600;
      if (hourStartSec + 3600 > nowSec) {
        continue;
      }

      let bucket = buckets.get(hourStartSec);
      if (!bucket) {
        bucket = { slots: new Map<number, number>(), invalid: false };
        buckets.set(hourStartSec, bucket);
      }

      const onFiveMinuteGrid = ms % 300_000 === 0;
      const validWh = Number.isFinite(sample.solarWh) && sample.solarWh >= 0;
      if (!onFiveMinuteGrid || !validWh || bucket.slots.has(tsSec)) {
        bucket.invalid = true;
        continue;
      }

      bucket.slots.set(tsSec, sample.solarWh);
    }
  }

  return Array.from(buckets.entries())
    .sort(([a], [b]) => a - b)
    .map(([hourStartSec, bucket]) => {
      let sum = 0;
      for (const wh of bucket.slots.values()) {
        sum += wh;
      }
      return {
        hourStartSec,
        energyWh: Math.round(sum * 10) / 10,
        complete: !bucket.invalid && bucket.slots.size === 12,
      };
    });
}
