import { renderToStaticMarkup } from 'react-dom/server';
import { describe, expect, it, vi } from 'vitest';
import type { SmartShiftVerdict } from '@/lib/smart-shift-presentation';
import { SmartShiftVerdictCard } from './SmartShiftVerdictCard';

const verdict = {
    title: 'Run the dryer at 9 PM',
    subtitle: 'Saves $0.40',
    isNow: false,
    claimsSaving: true,
    choices: [
        { id: 'recommended', label: '9 PM', price: '$0.30', caption: 'Off-peak' },
        { id: 'now', label: 'Now', price: '$0.70', caption: '' },
    ],
} as unknown as SmartShiftVerdict;

describe('SmartShiftVerdictCard', () => {
    it('offers start times as shared radios in a named fieldset, each its own Tab stop', () => {
        const html = renderToStaticMarkup(
            <SmartShiftVerdictCard verdict={verdict} selectedChoice="recommended" onSelectChoice={vi.fn()} />,
        );

        expect(html).toMatch(/<fieldset[^>]*>[\s\S]*<legend[^>]*>Start time options<\/legend>/);
        expect(html).not.toContain('role="radio"');
        const radios = [...html.matchAll(/<input[^>]*type="radio"[^>]*>/g)].map(m => m[0]);
        expect(radios).toHaveLength(2);
        expect(radios.every(r => r.includes('tabindex="0"'))).toBe(true);
        expect(radios.filter(r => /\bchecked=""/.test(r))).toHaveLength(1);
    });
});
