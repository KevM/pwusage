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
    const featureGrid = () => html.match(/<section aria-label="Features"[\s\S]*?<\/section>/)?.[0] ?? '';

    it('shows each feature as a card with a glanceable line', () => {
        const grid = featureGrid();
        for (const title of ['Smart Shift', 'Battery Saver', 'Your bill, so far', 'Savings and payback', 'Solar health and forecasts']) {
            expect(grid).toContain(`>${title}</h3>`);
        }
        expect(grid).toContain('Plug in at');
        expect(grid).toContain('Paid back about');
    });

    it('shows Smart Shift the way the app does: start time, saving and charge target', () => {
        const grid = featureGrid();
        expect(grid).toContain('Plug in at 11:00 PM');
        expect(grid).toContain('Save about $5.36');
        expect(grid).toContain('Charges to 80%');
    });

    it('shows Battery Saver as its Lock Screen Live Activity', () => {
        const grid = featureGrid();
        expect(grid).toContain('Saving your Powerwall at 80%');
        expect(grid).toContain('Cedar House');
        expect(grid).toContain('stroke-dasharray');
    });

    it('describes Battery Saver as sparing the Powerwall during a big job', () => {
        const grid = featureGrid();
        expect(grid).toContain('Spares your Powerwall during big jobs');
        expect(grid).toContain('instead of your Powerwall');
        expect(grid).not.toContain('rates spike');
    });

    it('prices the bill card from the live sample bill', () => {
        const cost = buildSampleBillModel(NOW).estimatedCostSoFar ?? 0;
        expect(featureGrid()).toContain(`$${cost.toFixed(2)}`);
    });

    it('leaves the full bill chart for the tour', () => {
        expect(html).not.toContain('Bill outlook');
        expect(html).not.toContain('Following your bill');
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

    it('calls out the iPhone and iPad app in its own box', () => {
        const callout = html.match(/<aside aria-label="iPhone and iPad app"[\s\S]*?<\/aside>/)?.[0] ?? '';
        expect(callout).toContain('href="/ios"');
        expect(callout).toContain('TestFlight');
        expect(callout).not.toContain('/trmnl');
    });

    it('shows the app Home screen in a phone frame inside the callout', () => {
        const callout = html.match(/<aside aria-label="iPhone and iPad app"[\s\S]*?<\/aside>/)?.[0] ?? '';
        expect(callout).toContain('%2Fios%2Fhome.png');
        expect(callout).toMatch(/alt="[^"]*Home screen[^"]*"/);
    });

    it('lists TRMNL and AI apps as integrations', () => {
        const integrations = html.match(/<section aria-label="Integrations"[\s\S]*?<\/section>/)?.[0] ?? '';
        expect(integrations).toContain('href="/trmnl"');
        expect(integrations).toContain('href="/mcp"');
        expect(integrations).not.toContain('href="/ios"');
    });

    it('introduces terms in the prose instead of a glossary', () => {
        expect(html).not.toContain('Glossary');
        expect(html).toContain('energy arbitrage');
        expect(html).not.toMatch(/On-Peak/);
    });
});
