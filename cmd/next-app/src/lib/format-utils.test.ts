import { describe, expect, it } from 'vitest';

import { formatTouName } from './format-utils';

describe('formatTouName', () => {
    it('uses the word-list names for the standard rate periods', () => {
        expect(formatTouName('ON_PEAK')).toBe('Peak');
        expect(formatTouName('PARTIAL_PEAK')).toBe('Mid-Peak');
        expect(formatTouName('OFF_PEAK')).toBe('Off-Peak');
        expect(formatTouName('SUPER_OFF_PEAK')).toBe('Super Off-Peak');
    });

    it('title-cases other enum-style names and leaves free text alone', () => {
        expect(formatTouName('PEAK')).toBe('Peak');
        expect(formatTouName('WINTER_SHOULDER')).toBe('Winter-Shoulder');
        expect(formatTouName('Evening rate')).toBe('Evening rate');
        expect(formatTouName('')).toBe('');
    });
});
