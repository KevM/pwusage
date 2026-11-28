import { unstable_cache } from 'next/cache';
import { addDaysInSiteTimezone, formatSiteDate, getSiteMidnight } from './date-utils';
import { pool } from './db';
import { CompactHistoryStore, type SolarHistoryDay } from './prototypes/compact-history-store';
import {
  isNextCacheUnavailableError,
  readSolarDaysWithSettledCache,
  solarActualsClosedTag,
  solarArchiveSiteTag,
} from './settled-solar-archive-cache';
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

interface ClosedSolarActualsPayload {
  hours: SolarActualsHourDTO[];
  boundarySamples: Array<{ t: number; s: number }>;
}

const HOUR_MS = 3_600_000;
const CLOSED_ACTUALS_REVALIDATE_SECONDS = 60 * 60 * 26;

export function buildClosedSolarActualsPayload(
  days: SolarHistoryDay[],
  windowStart: Date,
  todayMidnight: Date,
): ClosedSolarActualsPayload {
  const todayMs = todayMidnight.getTime();
  const boundaryHourStartMs = Math.floor(todayMs / HOUR_MS) * HOUR_MS;
  const hours = aggregateSolarActualsFromDays(days, windowStart, todayMidnight);

  const boundarySamples: Array<{ t: number; s: number }> = [];
  if (boundaryHourStartMs < todayMs) {
    for (const day of days) {
      for (const sample of day.samples) {
        const ms = sample.timestamp.getTime();
        if (Number.isFinite(ms) && ms >= boundaryHourStartMs && ms < todayMs) {
          boundarySamples.push({ t: ms, s: sample.solarWh });
        }
      }
    }
  }

  return { hours, boundarySamples };
}

async function loadClosedSolarActualsDirect(
  siteId: string,
  timeZone: string,
  fromDay: string,
  todayDay: string,
  windowStartMs: number,
  todayMidnightMs: number,
): Promise<ClosedSolarActualsPayload> {
  const days = await readSolarDaysWithSettledCache({
    siteId,
    timeZone,
    fromDay,
    endDay: todayDay,
    now: new Date(todayMidnightMs),
  });
  return buildClosedSolarActualsPayload(days, new Date(windowStartMs), new Date(todayMidnightMs));
}

async function readClosedSolarActualsCached(
  siteId: string,
  timeZone: string,
  fromDay: string,
  todayDay: string,
  windowStartMs: number,
  todayMidnightMs: number,
): Promise<ClosedSolarActualsPayload> {
  const loader = unstable_cache(
    async () =>
      loadClosedSolarActualsDirect(
        siteId,
        timeZone,
        fromDay,
        todayDay,
        windowStartMs,
        todayMidnightMs,
      ),
    ['solar-actuals-closed', siteId, timeZone, fromDay, todayDay],
    {
      tags: [solarArchiveSiteTag(siteId), solarActualsClosedTag(siteId)],
      revalidate: CLOSED_ACTUALS_REVALIDATE_SECONDS,
    },
  );
  try {
    return await loader();
  } catch (error) {
    if (!isNextCacheUnavailableError(error)) throw error;
    return loadClosedSolarActualsDirect(
      siteId,
      timeZone,
      fromDay,
      todayDay,
      windowStartMs,
      todayMidnightMs,
    );
  }
}

/**
 * Aggregates 5-minute `EnergyDayArchive` solar samples for the last 14 site-local days
 * (with a 1-day margin for non-integer UTC offsets) through today's open day into
 * elapsed UTC hourly actuals matching `SolarHistoryStore.hourlyActuals`.
 *
 * Completed days before site-local midnight are cached in Vercel Data Cache per
 * `(siteId, todayDay)` (invalidated on past-day archive writes), so repeat forecast
 * refreshes only query today's single open archive row from Postgres.
 */
export async function aggregateSolarActuals(params: AggregateSolarActualsParams): Promise<SolarActualsHourDTO[]> {
  const { siteId, timeZone } = params;
  const now = params.now ?? new Date();
  const todayMidnight = getSiteMidnight(now, timeZone);
  const windowStart = addDaysInSiteTimezone(todayMidnight, -SOLAR_ACTUALS_DAYS, timeZone);
  const fromDay = formatSiteDate(addDaysInSiteTimezone(windowStart, -1, timeZone), timeZone);
  const todayDay = formatSiteDate(todayMidnight, timeZone);
  const tomorrowMidnight = addDaysInSiteTimezone(todayMidnight, 1, timeZone);
  const endDay = formatSiteDate(tomorrowMidnight, timeZone);

  if (params.readDays) {
    const days = await params.readDays({ siteId, timeZone, fromDay, endDay, now });
    return aggregateSolarActualsFromDays(days, windowStart, now);
  }

  const [closed, todayDays] = await Promise.all([
    readClosedSolarActualsCached(
      siteId,
      timeZone,
      fromDay,
      todayDay,
      windowStart.getTime(),
      todayMidnight.getTime(),
    ),
    new CompactHistoryStore(pool).readSolarDays(siteId, todayMidnight, tomorrowMidnight, null, 2),
  ]);

  const boundaryHourStartMs = Math.floor(todayMidnight.getTime() / HOUR_MS) * HOUR_MS;
  const combinedTodayDays: SolarHistoryDay[] =
    closed.boundarySamples.length > 0
      ? [
          {
            dayStart: new Date(boundaryHourStartMs),
            status: 'complete',
            fetchedAt: null,
            expectedSlots: 12,
            samples: closed.boundarySamples.map(sample => ({
              timestamp: new Date(sample.t),
              solarWh: sample.s,
            })),
          },
          ...todayDays,
        ]
      : todayDays;

  const todayWindowStart = new Date(Math.max(windowStart.getTime(), boundaryHourStartMs));
  const todayHours = aggregateSolarActualsFromDays(combinedTodayDays, todayWindowStart, now);

  return [...closed.hours, ...todayHours];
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
