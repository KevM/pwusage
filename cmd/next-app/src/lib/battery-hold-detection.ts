import type { BatteryHold } from './db';

export interface PowerSample {
  timestamp: Date | string;
  powerWatts: number;
}

export interface RestoreDecision {
  restore: true;
  reason: 'load_ended' | 'no_load_detected' | 'safety_timeout' | 'timer_elapsed';
}

// A detected event whose start is within this window of the park counts as "the load".
const PARK_MATCH_WINDOW_MS = 20 * 60 * 1000;
// The load must have risen at least this far above baseline to count as an active load.
const RISE_THRESHOLD_W = 1000;
// Sustained return-to-baseline window for the fallback.
const FALLBACK_SUSTAINED_MS = 15 * 60 * 1000;
const MIN_FALLBACK_SAMPLES = 3;
const BASELINE_TOLERANCE_W = 400;
const BASELINE_TOLERANCE_FRAC = 0.2;
// The edge detector keeps its original context before park, so older events cannot match.
const EDGE_CONTEXT_BEFORE_PARK_MS = 30 * 60 * 1000;
/** History read before park, to find the home's quiet load when a job is already running at park. */
export const PRE_PARK_LOOKBACK_MS = 2 * 60 * 60 * 1000;
const MIN_PRE_PARK_SAMPLES = 3;
// A low percentile, so a load running for most of the lookback still leaves the quiet level.
const QUIET_PERCENTILE = 0.1;

function ts(p: PowerSample): number {
  return p.timestamp instanceof Date ? p.timestamp.getTime() : new Date(p.timestamp).getTime();
}

/**
 * Sliding-window gradient edge detector that returns start timestamps (ms) of
 * *closed* load events (rising edge matched by a falling edge or return to baseline).
 */
function detectClosedLoadStarts(data: PowerSample[], thresholdPower: number): number[] {
  const windowSize = 3;
  if (data.length < windowSize * 2 + 1) return [];

  const getAvg = (start: number, end: number) => {
    let sum = 0;
    let count = 0;
    for (let i = start; i < end; i++) {
      if (i >= 0 && i < data.length) {
        sum += data[i].powerWatts;
        count++;
      }
    }
    return count > 0 ? sum / count : 0;
  };

  const gradients: { index: number; val: number; preMean: number; postMean: number }[] = [];
  for (let i = windowSize; i <= data.length - windowSize; i++) {
    const preMean = getAvg(i - windowSize, i);
    const postMean = getAvg(i, i + windowSize);
    gradients.push({ index: i, val: postMean - preMean, preMean, postMean });
  }

  const closedStarts: number[] = [];
  const activeLoads: Array<{ startMs: number; magnitude: number; baseline: number }> = [];

  for (let k = 0; k < gradients.length; k++) {
    const grad = gradients[k];
    const val = grad.val;
    const absVal = Math.abs(val);

    // 1. Return-to-baseline check for active loads
    for (let j = activeLoads.length - 1; j >= 0; j--) {
      const load = activeLoads[j];
      const tolerance = Math.max(BASELINE_TOLERANCE_W, load.magnitude * BASELINE_TOLERANCE_FRAC);
      if (grad.postMean <= load.baseline + tolerance) {
        let endIdx = grad.index;
        for (let f = 0; f <= windowSize * 3; f++) {
          const testIdx = grad.index + f;
          if (testIdx >= data.length) break;
          endIdx = testIdx;
          if (data[testIdx].powerWatts <= load.baseline + 200) break;
        }
        const durationMinutes = (ts(data[endIdx]) - load.startMs) / 60_000;
        if (durationMinutes < 10) continue;
        closedStarts.push(load.startMs);
        activeLoads.splice(j, 1);
      }
    }

    // 2. Gradient peak edge detection
    if (absVal < thresholdPower) continue;
    if (k > 0 && Math.abs(gradients[k - 1].val) > absVal) continue;
    if (k < gradients.length - 1 && Math.abs(gradients[k + 1].val) > absVal) continue;

    if (val > 0) {
      let startIdx = grad.index;
      for (let b = 1; b <= windowSize * 3; b++) {
        const testIdx = grad.index - b;
        if (testIdx < 0) break;
        if (data[testIdx].powerWatts <= grad.preMean + 200) {
          startIdx = testIdx + 1;
          break;
        }
        startIdx = testIdx;
      }
      activeLoads.push({ startMs: ts(data[startIdx]), magnitude: val, baseline: grad.preMean });
    } else {
      const dropMag = Math.abs(val);
      let matchIndex = -1;
      for (let j = activeLoads.length - 1; j >= 0; j--) {
        const load = activeLoads[j];
        if (Math.abs(load.magnitude - dropMag) / load.magnitude < 0.4) {
          matchIndex = j;
          break;
        }
      }
      if (matchIndex !== -1) {
        closedStarts.push(activeLoads[matchIndex].startMs);
        activeLoads.splice(matchIndex, 1);
      }
    }
  }

  return closedStarts;
}

/**
 * The load an Auto hold measures a job against. The hold stores the live load
 * read at park, which already includes a job that started first (an EV that
 * began charging before Battery Saver was turned on). History before park shows
 * the home's quiet load; the lower of the two is the baseline, so a job already
 * running at park counts as the job and its end is seen.
 */
export function holdBaselineW(hold: BatteryHold, samples: PowerSample[]): number {
  const parkedAt = hold.created_at.getTime();
  const before = samples
    .filter(p => Number.isFinite(p.powerWatts) && ts(p) < parkedAt && ts(p) >= parkedAt - PRE_PARK_LOOKBACK_MS)
    .map(p => p.powerWatts)
    .sort((a, b) => a - b);
  if (before.length < MIN_PRE_PARK_SAMPLES) return hold.baseline_load_w;
  return Math.min(hold.baseline_load_w, before[Math.floor(before.length * QUIET_PERCENTILE)]);
}

/**
 * Decide whether an active hold should be restored. Pure: no I/O.
 * Primary signal checks for a closed load event near the park time (rising edge
 * matched by a falling edge or return to baseline). A fallback covers a missed
 * edge: the load rose well above baseline and has since returned.
 * Safety timeout is the ultimate backstop.
 */
export function evaluateHold(hold: BatteryHold, recentPower: PowerSample[], now: Date): RestoreDecision | null {
  // Timer mode: a strict N-hour hold. Only the clock matters.
  if (hold.mode === 'timer') {
    return now.getTime() >= hold.safety_expires_at.getTime()
      ? { restore: true, reason: 'timer_elapsed' }
      : null;
  }

  if (now.getTime() >= hold.safety_expires_at.getTime()) {
    return { restore: true, reason: 'safety_timeout' };
  }

  // Telemetry can be stale even when a refresh returned successfully (or failed).
  // Filter invalid/future samples before both primary and fallback decisions.
  recentPower = recentPower.filter(p => Number.isFinite(p.powerWatts) && Number.isFinite(ts(p)) && ts(p) <= now.getTime());
  const latestMs = Math.max(...recentPower.map(ts));
  if (!Number.isFinite(latestMs) || now.getTime() - latestMs > 20 * 60 * 1000) return null;

  const parkedAt = hold.created_at.getTime();
  const baseline = holdBaselineW(hold, recentPower);

  // Primary: a closed event that started around when we parked.
  const closedStarts = detectClosedLoadStarts(
    recentPower.filter(p => ts(p) >= parkedAt - EDGE_CONTEXT_BEFORE_PARK_MS), RISE_THRESHOLD_W);
  if (closedStarts.some(startMs => Math.abs(startMs - parkedAt) <= PARK_MATCH_WINDOW_MS)) {
    return { restore: true, reason: 'load_ended' };
  }

  // Fallback: only arm once the load actually rose above baseline since park.
  const sincePark = recentPower.filter(p => ts(p) >= parkedAt);
  const peak = sincePark.reduce((m, p) => Math.max(m, p.powerWatts), 0);
  if (peak < baseline + RISE_THRESHOLD_W) {
    return null; // never rose: nothing has ended; keep holding.
  }

  const tolerance = Math.max(BASELINE_TOLERANCE_W, baseline * BASELINE_TOLERANCE_FRAC);
  // Measured back from the newest sample, not from now: a check on the five-minute
  // mark never has the slot still in progress, so a window ending at now held one
  // sample too few and this fallback could never fire.
  const recent = sincePark.filter(p => ts(p) > latestMs - FALLBACK_SUSTAINED_MS);
  if (recent.length >= MIN_FALLBACK_SAMPLES && recent.every(p => p.powerWatts <= baseline + tolerance)) {
    return { restore: true, reason: 'load_ended' };
  }

  return null;
}
