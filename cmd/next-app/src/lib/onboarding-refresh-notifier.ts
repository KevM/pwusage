import type { SiteHistoryOnboardingRow } from './history-onboarding-repo';

export type OnboardingProgress = Pick<SiteHistoryOnboardingRow, 'oldestChecked' | 'status' | 'daysWithData'>;

interface NotifierOptions {
    minIntervalMs: number;
    now: () => number;
    refresh: () => void;
}

/**
 * Refreshes server-rendered views (Bill Outlook, Smart Shift) as onboarding
 * imports history, which DataSyncer does not report: at most once per interval
 * while steps keep landing, and right away once stepping pauses or finishes so
 * the last change is never left unshown.
 */
export function createOnboardingRefreshNotifier({ minIntervalMs, now, refresh }: NotifierOptions) {
    let lastKey: string | null = null;
    let pending = false;
    let lastRefreshAt = Number.NEGATIVE_INFINITY;

    return {
        observe(progress: OnboardingProgress | null, { moreStepsSoon }: { moreStepsSoon: boolean }): void {
            if (progress) {
                const key = `${progress.oldestChecked}|${progress.daysWithData}|${progress.status}`;
                if (lastKey !== null && key !== lastKey) pending = true;
                lastKey = key;
            }
            if (!pending) return;
            if (moreStepsSoon && now() - lastRefreshAt < minIntervalMs) return;
            pending = false;
            lastRefreshAt = now();
            refresh();
        },
    };
}
