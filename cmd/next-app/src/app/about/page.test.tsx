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
});
