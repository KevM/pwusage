import { describe, expect, it } from 'vitest';

import { evaluateHold, holdBaselineW, type PowerSample } from './battery-hold-detection';
import type { BatteryHold } from './db';

const PARK = new Date('2026-05-24T18:00:00Z');

function hold(overrides: Partial<BatteryHold> = {}): BatteryHold {
  return {
    id: 1, site_id: 's', status: 'active', mode: 'auto',
    original_reserve: 20, target_reserve: 100,
    parked_soc: 90, baseline_load_w: 500,
    restore_reason: null, created_at: PARK, restored_at: null,
    safety_expires_at: new Date('2026-05-25T10:00:00Z'),
    acknowledged_at: null,
    cancelled_observed_reserve: null,
    ...overrides,
  };
}

// power samples every 5 min starting at startMs (default PARK)
function series(watts: number[], startMs = PARK.getTime()): PowerSample[] {
  return watts.map((w, i) => ({
    timestamp: new Date(startMs + i * 5 * 60 * 1000).toISOString(),
    powerWatts: w,
  }));
}

describe('evaluateHold', () => {
  it('restores on safety timeout regardless of load', () => {
    const now = new Date('2026-05-25T10:00:01Z'); // past safety_expires_at
    expect(evaluateHold(hold(), series([8000, 8000]), now)).toEqual({ restore: true, reason: 'safety_timeout' });
  });

  it('restores when a closed load event sits near the park time', () => {
    // 3 baseline samples before park, then a 3-sample 8kW charging block, then 3 baseline samples after
    const startMs = PARK.getTime() - 15 * 60 * 1000;
    const data = series([500, 500, 500, 8000, 8000, 8000, 500, 500, 500], startMs);
    const now = new Date(startMs + 8 * 5 * 60 * 1000);
    expect(evaluateHold(hold(), data, now)).toEqual({ restore: true, reason: 'load_ended' });
  });

  it('keeps holding right after park before the load ramps (no false restore)', () => {
    const now = new Date(PARK.getTime() + 10 * 60 * 1000);
    // load never rose above baseline+1000 -> nothing to wait to end
    expect(evaluateHold(hold(), series([500, 480, 510]), now)).toBeNull();
  });

  it('fallback: restores when load rose then returned to baseline (no pre-park baseline)', () => {
    // 8 samples at +0..+35 min: high early, back near baseline for the last ~15 min.
    // baseline 500, tol = max(400, 100) = 400, so <=900 counts as "returned".
    const data = series([500, 8000, 8000, 8000, 550, 520, 510, 505]);
    const now = new Date(PARK.getTime() + 35 * 60 * 1000); // == last sample timestamp
    expect(evaluateHold(hold(), data, now)).toEqual({ restore: true, reason: 'load_ended' });
  });

  it('keeps holding while the load is still elevated', () => {
    const data = series([500, 8000, 8000, 8000]); // +0..+15 min, last sample still high
    const now = new Date(PARK.getTime() + 15 * 60 * 1000);
    expect(evaluateHold(hold(), data, now)).toBeNull();
  });

  it('timer mode restores exactly at safety_expires_at regardless of load', () => {
    const h = hold({ mode: 'timer', safety_expires_at: new Date(PARK.getTime() + 4 * 60 * 60 * 1000) });
    const now = new Date(PARK.getTime() + 4 * 60 * 60 * 1000); // == expiry
    expect(evaluateHold(h, series([8000, 8000]), now)).toEqual({ restore: true, reason: 'timer_elapsed' });
  });

  it('timer mode keeps holding before expiry regardless of load', () => {
    const h = hold({ mode: 'timer', safety_expires_at: new Date(PARK.getTime() + 4 * 60 * 60 * 1000) });
    const now = new Date(PARK.getTime() + 60 * 60 * 1000); // 1h in
    expect(evaluateHold(h, series([500, 500]), now)).toBeNull();
  });
});

describe('load decision freshness', () => {
  it('does not restore from an old closed event after telemetry stops', () => {
    const startMs = PARK.getTime() - 15 * 60 * 1000;
    const data = series([500, 500, 500, 8000, 8000, 8000, 500, 500, 500], startMs);
    expect(evaluateHold(hold(), data, new Date(PARK.getTime() + 90 * 60000))).toBeNull();
  });

  it('ignores future and non-finite samples before evaluating load end', () => {
    const now = new Date(PARK.getTime() + 10 * 60000);
    // Samples at +0, +5, +10 are still high; future samples at +15..+25 and NaN must be ignored
    const data = [
      ...series([500, 8000, 8000, 500, 500, 500]),
      { timestamp: now.toISOString(), powerWatts: NaN },
    ];
    expect(evaluateHold(hold(), data, now)).toBeNull();
  });
});

describe('on-schedule checks', () => {
  // A check at hh:mm:04 sees history only through the previous five-minute slot:
  // the slot starting at the check is still in progress.
  it('fallback restores once three settled samples sit back at baseline', () => {
    const data = series([500, 8000, 8000, 8000, 550, 520, 510]); // +0..+30 min
    const now = new Date(PARK.getTime() + 35 * 60 * 1000 + 4000);
    expect(evaluateHold(hold(), data, now)).toEqual({ restore: true, reason: 'load_ended' });
  });
});

describe('a load already running at park', () => {
  // Quiet house (~600 W) for an hour, then an EV draws ~8.8 kW from 70 minutes before park.
  // The hold's own baseline was the live load at park, so it includes the EV.
  const preStart = PARK.getTime() - 120 * 60 * 1000;
  const pre = series([...Array(10).fill(600), ...Array(14).fill(8800)], preStart);
  const running = hold({ baseline_load_w: 8723 });

  it('uses the quiet load before park as the baseline', () => {
    expect(holdBaselineW(running, pre)).toBe(600);
  });

  it('keeps the live baseline when history before park is missing or no quieter', () => {
    expect(holdBaselineW(running, [])).toBe(8723);
    expect(holdBaselineW(hold(), pre)).toBe(500);
  });

  it('keeps holding while the pre-existing load is still running', () => {
    const data = [...pre, ...series([8800, 8800, 8800, 8800, 8800, 8800, 8800])];
    expect(evaluateHold(running, data, new Date(PARK.getTime() + 35 * 60 * 1000 + 4000))).toBeNull();
  });

  it('restores when the pre-existing load stops', () => {
    const data = [...pre, ...series([8800, 8800, 8800, 8800, 600, 650, 620])];
    expect(evaluateHold(running, data, new Date(PARK.getTime() + 35 * 60 * 1000 + 4000)))
      .toEqual({ restore: true, reason: 'load_ended' });
  });
});
