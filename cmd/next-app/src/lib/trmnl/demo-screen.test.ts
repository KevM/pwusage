import { describe, expect, it } from 'vitest';

import { renderTrmnlDemoDocument, renderTrmnlDemoMarkup } from './demo-screen';

describe('renderTrmnlDemoDocument', () => {
    const doc = renderTrmnlDemoDocument(new Date('2026-12-16T21:30:00Z'));

    it('wraps the demo screen in the same 800×480 preview document the /trmnl page shows', () => {
        expect(doc).toMatch(/^<!doctype html>/);
        expect(doc).toContain('plugins.css');
        expect(doc).toContain('width: 800px; height: 480px');
    });

    it('contains the demo home screen', () => {
        expect(doc).toContain('Demo Home');
    });
});

describe('TRMNL demo wording', () => {
    // 1:30 PM Pacific: Off-Peak is active, with an import gap; Peak has a smaller one.
    const screen = renderTrmnlDemoMarkup(new Date('2026-12-16T21:30:00Z'))
        .replace(/<[^>]+>/g, ' ')
        .replace(/\s+/g, ' ');

    it('names the billing-cycle balance with the word list, not bank terms', () => {
        expect(screen).toContain('260 kWh import gap');
        expect(screen).not.toMatch(/\bowed\b|\bbanked\b/);
    });

    it('calls the expensive period Peak', () => {
        expect(screen).toContain('Peak');
        expect(screen).not.toContain('On-Peak');
    });
});
