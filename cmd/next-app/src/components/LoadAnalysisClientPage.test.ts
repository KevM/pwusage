import { describe, expect, it } from 'vitest';
import { emptyMessageForDay } from './LoadAnalysisClientPage';

describe('emptyMessageForDay', () => {
    it('says Tesla has no history for a missing day before the history start', () => {
        expect(emptyMessageForDay('missing', '2023-11-20', '2023-11-29'))
            .toBe('Tesla has no history for this day. History for this system starts Nov 29, 2023.');
    });

    it('still says a missing day on or after the history start has not been imported', () => {
        expect(emptyMessageForDay('missing', '2023-11-29', '2023-11-29')).toBe('History for this day has not been imported yet.');
        expect(emptyMessageForDay('missing', '2024-01-05', null)).toBe('History for this day has not been imported yet.');
    });

    it('keeps the empty and open messages', () => {
        expect(emptyMessageForDay('empty', '2023-11-20', '2023-11-29')).toBe('No energy readings were recorded by Tesla for this day.');
        expect(emptyMessageForDay('open', '2026-12-01', '2023-11-29')).toBe('Waiting for today’s first energy readings.');
    });
});
