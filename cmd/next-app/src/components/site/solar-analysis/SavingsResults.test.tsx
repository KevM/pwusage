import { renderToStaticMarkup } from 'react-dom/server';
import { expect, it } from 'vitest';
import type { SolarAnalysisSnapshot } from '@/lib/solar-analysis-contract';
import { SavingsResults } from './SavingsResults';

const figures = {
    costs: { recorded: 12, batteryFixed: 18, solarAlone: 25, noSolar: 42, solarAloneActual: 21, noSolarActual: 35 },
    daysWithData: 10,
    daysInPeriod: 12,
    estimatedDays: 2,
    coverageGaps: [{ cause: 'noData' as const, days: 2, ranges: [{ first: '2026-11-07', last: '2026-11-08' }] }],
};

const snapshot: SolarAnalysisSnapshot = {
    computedAt: '2026-11-29T22:00:00Z',
    historyFrom: null, historyThrough: null,
    weatherFrom: null, weatherThrough: null, weatherComplete: null,
    currency: 'USD',
    solarHealth: null, solarHealthUnavailable: null,
    savingsUnavailable: null,
    savings: { cycle: figures, lifetime: figures, year: figures },
};

it('shows both rate plans and shared coverage for the current billing cycle', () => {
    const html = renderToStaticMarkup(<SavingsResults snapshot={snapshot} timeZone="America/Chicago" surface="bill" />);
    expect(html).toContain('Current billing cycle');
    expect(html).toContain('Your rate plan');
    expect(html).toContain('Fixed comparison plan');
    expect(html).toContain('Solar + Powerwall');
    expect(html).toContain('10 of 12 days counted');
    expect(html).toContain('2 days used estimated rates');
    expect(html).toContain('2026-11-07 to 2026-11-08');
    expect(html).not.toContain('Payback');
});

it('shows lifetime coverage and Payback prerequisites on Solar System', () => {
    const html = renderToStaticMarkup(<SavingsResults snapshot={snapshot} timeZone="America/Chicago" surface="solar" />);
    expect(html).toContain('Lifetime');
    expect(html).toContain('Payback');
    expect(html).toContain('Enter System Costs and install dates');
});

it('explains pending repricing in place of the cost table', () => {
    const html = renderToStaticMarkup(<SavingsResults
        snapshot={{ ...snapshot, savings: null, savingsUnavailable: 'repricing' }}
        timeZone="America/Chicago"
        surface="solar"
    />);
    expect(html).toContain('after your energy history is repriced');
    expect(html).not.toContain('<table');
});
