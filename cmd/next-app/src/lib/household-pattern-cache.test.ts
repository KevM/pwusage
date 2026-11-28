import { beforeEach, describe, expect, it, vi } from 'vitest';
import {
    clearHouseholdPatternCache,
    getCachedHouseholdPatternEntry,
    type HouseholdPattern,
} from './household-pattern-cache';
import { invalidateClosedDayDerivedCaches } from './settled-solar-archive-cache';

vi.mock('next/cache', () => ({ revalidateTag: vi.fn(), unstable_cache: (fn: unknown) => fn }));

const historyEnd = new Date('2026-11-28T08:00:00Z');
const pattern = (availability: 'available' | 'unavailable') =>
    ({ availability, slots: [] }) as unknown as HouseholdPattern;

describe('household pattern in-memory cache', () => {
    beforeEach(() => clearHouseholdPatternCache());

    it('reuses an available pattern for the same history window', async () => {
        const load = vi.fn().mockResolvedValue(pattern('available'));
        await getCachedHouseholdPatternEntry('s1', historyEnd, new Date(), load);
        await getCachedHouseholdPatternEntry('s1', historyEnd, new Date(), load);
        expect(load).toHaveBeenCalledTimes(1);
    });

    it('does not pin an unavailable pattern, so history imported later is picked up', async () => {
        const load = vi.fn()
            .mockResolvedValueOnce(pattern('unavailable'))
            .mockResolvedValueOnce(pattern('available'));
        await getCachedHouseholdPatternEntry('s1', historyEnd, new Date(), load);
        const second = await getCachedHouseholdPatternEntry('s1', historyEnd, new Date(), load);
        expect(load).toHaveBeenCalledTimes(2);
        expect(second.pattern.availability).toBe('available');
    });

    it('drops only that site\'s entry when its closed-day history is written', async () => {
        const load = vi.fn().mockResolvedValue(pattern('available'));
        await getCachedHouseholdPatternEntry('s1', historyEnd, new Date(), load);
        await getCachedHouseholdPatternEntry('s2', historyEnd, new Date(), load);

        invalidateClosedDayDerivedCaches('s1');

        await getCachedHouseholdPatternEntry('s1', historyEnd, new Date(), load);
        await getCachedHouseholdPatternEntry('s2', historyEnd, new Date(), load);
        expect(load).toHaveBeenCalledTimes(3);
    });
});
