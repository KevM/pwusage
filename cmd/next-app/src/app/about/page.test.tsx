import { renderToStaticMarkup } from 'react-dom/server';
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';
import AboutPage from './page';
import { buildSampleBillModel } from './sample-bill-model';

const NOW = new Date('2026-12-18T18:00:00Z');
let html = '';

beforeAll(() => {
    vi.useFakeTimers();
    vi.setSystemTime(NOW);
    html = renderToStaticMarkup(<AboutPage />);
});

afterAll(() => {
    vi.useRealTimers();
});

describe('About page', () => {
    it('shows a live sample bill instead of the old screenshot', () => {
        const cost = buildSampleBillModel(NOW).estimatedCostSoFar ?? 0;
        expect(html).toContain('aria-label="Sample estimated bill"');
        expect(html).toContain(`$${cost.toFixed(2)}`);
        expect(html).not.toContain('estimated-bill-v2');
    });

    it('shows the four scenario frames instead of the old infographic', () => {
        for (const frame of ['grid-midday', 'grid-evening', 'battery-midday', 'battery-evening']) {
            expect(html).toContain(`%2Fabout%2F${frame}.webp`);
        }
        expect(html).not.toContain('energy-arbitrage');
    });

    it('prices the example as a midday export bought back at Peak', () => {
        for (const amount of ['$0.055', '$0.31', '$27.50', '$155.00', '$127.50']) {
            expect(html).toContain(amount);
        }
        expect(html).not.toContain('$53.00');
    });

    it('lists the current features', () => {
        for (const feature of ['Smart Shift', 'Battery Saver', 'Your bill, so far', 'Savings and payback', 'Solar health']) {
            expect(html).toContain(feature);
        }
        expect(html).toMatch(/calendar/i);
    });

    it('links the apps that use your data', () => {
        for (const href of ['/ios', '/trmnl', '/mcp']) {
            expect(html).toContain(`href="${href}"`);
        }
    });

    it('introduces terms in the prose instead of a glossary', () => {
        expect(html).not.toContain('Glossary');
        expect(html).toContain('energy arbitrage');
        expect(html).not.toMatch(/On-Peak/);
    });
});
