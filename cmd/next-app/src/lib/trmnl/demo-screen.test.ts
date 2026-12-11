import { describe, expect, it } from 'vitest';

import { renderTrmnlDemoDocument } from './demo-screen';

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
