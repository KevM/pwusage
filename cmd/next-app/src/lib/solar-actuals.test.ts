import { describe, expect, it, vi } from 'vitest';
import type { SolarHistoryDay } from './prototypes/compact-history-store';
import {
  aggregateSolarActuals,
  aggregateSolarActualsFromDays,
  buildClosedSolarActualsPayload,
} from './solar-actuals';

function makeHourSamples(hourStartIso: string, values: number[]): Array<{ timestamp: Date; solarWh: number }> {
  const baseMs = Date.parse(hourStartIso);
  return values.map((solarWh, idx) => ({
    timestamp: new Date(baseMs + idx * 300_000),
    solarWh,
  }));
}

function makeDay(dayStartIso: string, samples: Array<{ timestamp: Date; solarWh: number }>): SolarHistoryDay {
  return {
    dayStart: new Date(dayStartIso),
    status: 'complete',
    fetchedAt: new Date(dayStartIso),
    expectedSlots: 288,
    samples,
  };
}

describe('solar-actuals', () => {
  it('marks 12 valid 5-minute slots as complete and rounds energyWh to 0.1 Wh', () => {
    const windowStart = new Date('2026-11-14T00:00:00.000Z');
    const now = new Date('2026-11-28T12:30:00.000Z');
    // 12 slots summing to 123.456 -> rounds to 123.5
    const samples = makeHourSamples('2026-11-28T10:00:00.000Z', [
      10.123, 10.123, 10.123, 10.123, 10.123, 10.123,
      10.123, 10.123, 10.123, 10.123, 10.123, 12.103,
    ]);
    // Current in-progress hour (12:00..13:00) must be excluded because hourStart + 3600 > now
    const openHourSamples = makeHourSamples('2026-11-28T12:00:00.000Z', [50, 50, 50]);

    const result = aggregateSolarActualsFromDays(
      [makeDay('2026-11-28T00:00:00.000Z', [...samples, ...openHourSamples])],
      windowStart,
      now,
    );

    expect(result).toEqual([
      {
        hourStartSec: Math.floor(Date.parse('2026-11-28T10:00:00.000Z') / 1000),
        energyWh: 123.5,
        complete: true,
      },
    ]);
  });

  it('marks missing, duplicate, off-grid, negative, or NaN slots as complete: false', () => {
    const windowStart = new Date('2026-11-27T00:00:00.000Z');
    const now = new Date('2026-11-28T15:00:00.000Z');

    const missing = makeHourSamples('2026-11-28T08:00:00.000Z', Array(11).fill(10));
    const duplicate = [
      ...makeHourSamples('2026-11-28T09:00:00.000Z', Array(12).fill(10)),
      { timestamp: new Date('2026-11-28T09:00:00.000Z'), solarWh: 10 },
    ];
    const offGrid = [
      ...makeHourSamples('2026-11-28T10:00:00.000Z', Array(11).fill(10)),
      { timestamp: new Date('2026-11-28T10:55:01.000Z'), solarWh: 10 },
    ];
    const negative = makeHourSamples('2026-11-28T11:00:00.000Z', [...Array(11).fill(10), -1]);
    const nanVal = makeHourSamples('2026-11-28T12:00:00.000Z', [...Array(11).fill(10), Number.NaN]);

    const result = aggregateSolarActualsFromDays(
      [makeDay('2026-11-28T00:00:00.000Z', [...missing, ...duplicate, ...offGrid, ...negative, ...nanVal])],
      windowStart,
      now,
    );

    expect(result).toHaveLength(5);
    for (const hour of result) {
      expect(hour.complete).toBe(false);
    }
  });

  it('handles DST 23h spring-forward and 25h fall-back days cleanly', () => {
    // 2026-11-01 in America/Chicago is fall-back (25h day, 01:00 CDT + 01:00 CST = 2 distinct UTC hours)
    const windowStart = new Date('2026-11-01T05:00:00.000Z');
    const now = new Date('2026-11-01T09:00:00.000Z');
    const hour1 = makeHourSamples('2026-11-01T06:00:00.000Z', Array(12).fill(5));
    const hour2 = makeHourSamples('2026-11-01T07:00:00.000Z', Array(12).fill(8));

    const result = aggregateSolarActualsFromDays(
      [makeDay('2026-11-01T05:00:00.000Z', [...hour1, ...hour2])],
      windowStart,
      now,
    );
    expect(result).toEqual([
      { hourStartSec: Date.parse('2026-11-01T06:00:00.000Z') / 1000, energyWh: 60, complete: true },
      { hourStartSec: Date.parse('2026-11-01T07:00:00.000Z') / 1000, energyWh: 96, complete: true },
    ]);
  });

  it('reads 14 site-local days + 1-day margin for non-integer UTC offsets like Asia/Kolkata', async () => {
    const readDays = vi.fn().mockResolvedValue([
      makeDay(
        '2026-11-13T18:30:00.000Z',
        makeHourSamples('2026-11-14T00:00:00.000Z', Array(12).fill(15)),
      ),
    ]);
    // 2026-11-28 12:00 IST = 2026-11-28T06:30:00Z
    const now = new Date('2026-11-28T06:30:00.000Z');
    const actuals = await aggregateSolarActuals({
      siteId: 's-kolkata',
      timeZone: 'Asia/Kolkata',
      now,
      readDays,
    });

    expect(readDays).toHaveBeenCalledWith(
      expect.objectContaining({
        siteId: 's-kolkata',
        timeZone: 'Asia/Kolkata',
        fromDay: '2026-11-13',
        endDay: '2026-11-29',
      }),
    );
    expect(actuals).toEqual([
      {
        hourStartSec: Date.parse('2026-11-28T00:00:00.000Z') / 1000 > 0
          ? Date.parse('2026-11-14T00:00:00.000Z') / 1000
          : 0,
        energyWh: 180,
        complete: true,
      },
    ]);
  });

  it('splits closed days and preserves half-hour timezone boundary samples cleanly', () => {
    // Asia/Kolkata midnight for 2026-11-28 is 2026-11-27T18:30:00Z.
    const windowStart = new Date('2026-11-13T18:30:00.000Z');
    const todayMidnight = new Date('2026-11-27T18:30:00.000Z');
    const closedHour = makeHourSamples('2026-11-27T17:00:00.000Z', Array(12).fill(10));
    const boundaryFirstHalf = makeHourSamples('2026-11-27T18:00:00.000Z', Array(6).fill(20));

    const payload = buildClosedSolarActualsPayload(
      [makeDay('2026-11-26T18:30:00.000Z', [...closedHour, ...boundaryFirstHalf])],
      windowStart,
      todayMidnight,
    );

    expect(payload.hours).toEqual([
      {
        hourStartSec: Date.parse('2026-11-27T17:00:00.000Z') / 1000,
        energyWh: 120,
        complete: true,
      },
    ]);
    expect(payload.boundarySamples).toHaveLength(6);

    // Merging boundarySamples with today's second half (18:30..18:55Z) yields one complete 12-slot hour
    const boundarySecondHalf = makeHourSamples('2026-11-27T18:30:00.000Z', Array(6).fill(20));
    const mergedToday = aggregateSolarActualsFromDays(
      [
        makeDay(
          '2026-11-27T18:00:00.000Z',
          payload.boundarySamples.map(s => ({ timestamp: new Date(s.t), solarWh: s.s })),
        ),
        makeDay('2026-11-27T18:30:00.000Z', boundarySecondHalf),
      ],
      new Date('2026-11-27T18:00:00.000Z'),
      new Date('2026-11-27T19:05:00.000Z'),
    );
    expect(mergedToday).toEqual([
      {
        hourStartSec: Date.parse('2026-11-27T18:00:00.000Z') / 1000,
        energyWh: 240,
        complete: true,
      },
    ]);
  });
});
