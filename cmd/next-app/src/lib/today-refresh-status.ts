import type { MobileHistoryRefreshStatus } from './mobile-dashboard-contract';
import type { RefreshTodayResult } from './today-refresh';

export const MOBILE_ENERGY_STALE_AFTER_MS = 30 * 60 * 1000;
// One attempt per Tesla sample while history stays stale, including through an outage.
export const MOBILE_STALE_RETRY_INTERVAL_MS = 5 * 60 * 1000;
// Leaves room for the rest of the route inside the app's 20-second request timeout.
export const MOBILE_FORCED_IMPORT_TIMEOUT_MS = 10 * 1000;
// Tesla can take a while to publish the day's first sample. Past this, an empty day is overdue.
export const MOBILE_EMPTY_DAY_GRACE_MS = 60 * 60 * 1000;
// The 60-second lease plus the client's short checks. A successful import keeps
// its claim stamp, and a failed one restores the earlier stamp.
export const MOBILE_FOLLOWED_IMPORT_WINDOW_MS = 90 * 1000;

export function latestTodaySample(latest: Date | null | undefined, midnight: Date): Date | null {
    return latest && latest >= midnight ? latest : null;
}

export function resolveHistoryRefreshStatus(
    result: RefreshTodayResult['status'] | undefined,
    latest: Date | null,
    now: Date,
    midnight: Date,
): MobileHistoryRefreshStatus {
    switch (result) {
        case 'persisted': return 'changed';
        case 'in-flight': return 'pending';
        case 'throttled': return 'throttled';
        case 'error':
        case 'connection-required':
        case 'no-tokens': return 'failed';
        default:
            if (latest && +now - +latest <= MOBILE_ENERGY_STALE_AFTER_MS) return 'current';
            return !latest && +now - +midnight > MOBILE_EMPTY_DAY_GRACE_MS ? 'overdue' : 'awaiting-data';
    }
}
