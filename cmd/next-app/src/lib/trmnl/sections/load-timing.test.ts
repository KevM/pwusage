import { describe, it, expect } from 'vitest';
import { loadTimingSection } from './load-timing';
import type { RenderContext } from '../types';
import type { LayoutState } from '../layout-engine';
import type { LoadTimingView } from '../../load-timing';

function layout(overrides?: Partial<LayoutState>): LayoutState {
    return {
        hasLoadTimingSection: true,
        loadTimingMinHeight: 168,
        loadTimingCompactLevel: 0,
        showEstimatedBill: false,
        ...overrides
    } as unknown as LayoutState;
}

function view(overrides?: Partial<LoadTimingView>): LoadTimingView {
    const periods: LoadTimingView['periods'] = [
        { name: 'OFF_PEAK', marginalCost: 0.20, buyRate: 0.2, sellRate: 0.04, basis: 'buy', cycleNetExportKwh: -12, isActive: true, nextStartPhrase: null },
        { name: 'ON_PEAK', marginalCost: 0.08, buyRate: 0.4, sellRate: 0.08, basis: 'sell', cycleNetExportKwh: 9, isActive: false, nextStartPhrase: 'today at 4 PM' }
    ];
    return {
        hasTariff: true,
        hasCycleData: true,
        activeIsCheapest: false,
        periods,
        pricingPeriods: periods,
        nextCheaper: { name: 'ON_PEAK', marginalCost: 0.08, phrase: 'today at 4 PM' },
        nextCheaperPhrase: 'today at 4 PM',
        nextStartPhraseByKey: {},
        ...overrides
    };
}

function ctx(v: LoadTimingView | undefined): RenderContext {
    return { siteName: 'S', dateRange: 'r', tariffGroups: [], totalCost: 0, currency: '$', displayCost: '$0', costLabel: 'C', loadTiming: v } as RenderContext;
}

describe('loadTimingSection', () => {
    it('is disabled when layout has no load-timing section', () => {
        expect(loadTimingSection.isEnabled({ hasLoadTimingSection: false } as unknown as LayoutState)).toBe(false);
    });

    it('is enabled when layout has load-timing section', () => {
        expect(loadTimingSection.isEnabled(layout())).toBe(true);
    });

    it('marks the active period with a prominent ACTIVE NOW badge and bold name, no color', () => {
        const html = loadTimingSection.render(ctx(view()), layout());
        expect(html).toContain('ACTIVE NOW');
        expect(html).toContain('<strong>Off-Peak</strong>');
        expect(html).not.toMatch(/text-(green|red)/);
    });

    it('names the cycle balance as export cushion or import gap', () => {
        const html = loadTimingSection.render(ctx(view()), layout());
        expect(html).toContain('9 kWh export cushion');
        expect(html).toContain('12 kWh import gap');
    });

    it('renders the next-cheaper banner', () => {
        const html = loadTimingSection.render(ctx(view()), layout());
        expect(html).toContain('Cheaper');
        expect(html).toContain('today at 4 PM');
    });

    it('shows "You are in the cheapest rate period" when active is cheapest and no cheaper ahead', () => {
        const html = loadTimingSection.render(
            ctx(view({ nextCheaper: null, nextCheaperPhrase: null, activeIsCheapest: true })),
            layout()
        );
        expect(html).toContain('You are in the cheapest rate period');
    });

    it('renders a no-data message when cycle is empty', () => {
        const html = loadTimingSection.render(ctx(view({ hasCycleData: false, periods: [] })), layout());
        expect(html).toContain('No usage this billing cycle yet');
    });

    it('renders a configure-tariff message when no tariff', () => {
        const html = loadTimingSection.render(ctx(view({ hasTariff: false, hasCycleData: false, periods: [] })), layout());
        expect(html).toContain('Add your rate plan');
    });

    it('renders nothing when loadTiming is absent from context', () => {
        expect(loadTimingSection.render(ctx(undefined), layout())).toBe('');
    });
});
