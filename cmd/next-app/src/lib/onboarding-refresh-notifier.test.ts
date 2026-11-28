import { describe, expect, it, vi } from 'vitest';
import { createOnboardingRefreshNotifier, type OnboardingProgress } from './onboarding-refresh-notifier';

const progress = (oldestChecked: string, status: OnboardingProgress['status'] = 'active', daysWithData = 0): OnboardingProgress =>
    ({ oldestChecked, status, daysWithData });

function setup() {
    let clock = 0;
    const refresh = vi.fn();
    const notifier = createOnboardingRefreshNotifier({ minIntervalMs: 30_000, now: () => clock, refresh });
    return { notifier, refresh, advance: (ms: number) => { clock += ms; } };
}

describe('createOnboardingRefreshNotifier', () => {
    it('does not refresh for the first observation or when nothing changed', () => {
        const { notifier, refresh } = setup();
        notifier.observe(progress('2026-11-01'), { moreStepsSoon: true });
        notifier.observe(progress('2026-11-01'), { moreStepsSoon: false });
        expect(refresh).not.toHaveBeenCalled();
    });

    it('refreshes at most once per interval while steps keep importing history', () => {
        const { notifier, refresh, advance } = setup();
        notifier.observe(progress('2026-11-01'), { moreStepsSoon: true });
        advance(1_000);
        notifier.observe(progress('2026-10-25'), { moreStepsSoon: true });
        expect(refresh).toHaveBeenCalledTimes(1);
        advance(1_000);
        notifier.observe(progress('2026-10-18'), { moreStepsSoon: true });
        expect(refresh).toHaveBeenCalledTimes(1);
        advance(30_000);
        notifier.observe(progress('2026-10-11'), { moreStepsSoon: true });
        expect(refresh).toHaveBeenCalledTimes(2);
    });

    it('flushes a pending change as soon as stepping pauses or finishes', () => {
        const { notifier, refresh, advance } = setup();
        notifier.observe(progress('2026-11-01'), { moreStepsSoon: true });
        notifier.observe(progress('2026-10-25'), { moreStepsSoon: true });
        advance(1_000);
        notifier.observe(progress('2026-10-18'), { moreStepsSoon: true });
        expect(refresh).toHaveBeenCalledTimes(1);
        advance(1_000);
        notifier.observe(progress('2026-10-18', 'finished'), { moreStepsSoon: false });
        expect(refresh).toHaveBeenCalledTimes(2);
    });

    it('treats newly stored solar days as progress', () => {
        const { notifier, refresh } = setup();
        notifier.observe(progress('2026-11-01', 'active', 3), { moreStepsSoon: true });
        notifier.observe(progress('2026-11-01', 'active', 4), { moreStepsSoon: false });
        expect(refresh).toHaveBeenCalledTimes(1);
    });
});
