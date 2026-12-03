import type { UsageData } from './energy-repo';

/**
 * Cycle-to-date surplus for one TOU period: the cached rollup of completed
 * days plus today's contribution. Negative means the period is in deficit.
 *
 * Returns null when neither source holds a single row — an absence of
 * measurements is not a confirmed zero surplus, and callers must render it as
 * unknown rather than as "avoid large loads".
 */
export function activePeriodSurplusKwh(
    priorCycle: readonly Pick<UsageData, 'touName' | 'gridUsage'>[],
    todayByPeriod: Map<string, number>,
    activePeriodName: string
): number | null {
    if (priorCycle.length === 0 && todayByPeriod.size === 0) return null;

    const prior = priorCycle
        .filter(u => (u.touName || 'Standard') === activePeriodName)
        .reduce((sum, u) => sum + -(u.gridUsage) / 1000, 0);

    return prior + (todayByPeriod.get(activePeriodName) ?? 0);
}
