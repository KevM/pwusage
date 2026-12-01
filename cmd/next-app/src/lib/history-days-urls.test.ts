import { describe, expect, it } from 'vitest';
import { HISTORY_EARLIEST_DATE, historyDaysUrl, historyEarliestDate, historyPickerMinDate, neighbourHistoryDaysUrls } from './history-days-urls';

describe('historyDaysUrl', () => {
    it('reads the one site-local day in site mode', () => {
        expect(historyDaysUrl('s 1', '2026-10-10', 'SITE')).toBe('/api/site/s%201/days?from=2026-10-10&to=2026-10-10');
    });

    it('reads the day either side in browser mode, so the browser-local day is covered', () => {
        expect(historyDaysUrl('s1', '2026-10-10', 'BROWSER')).toBe('/api/site/s1/days?from=2026-10-09&to=2026-10-11');
    });
});

describe('neighbourHistoryDaysUrls', () => {
    const today = '2026-10-27';

    it('prefetches the previous and next day, with the same URLs a navigation reads', () => {
        expect(neighbourHistoryDaysUrls('s1', '2026-10-10', 'SITE', today)).toEqual([
            historyDaysUrl('s1', '2026-10-09', 'SITE'),
            historyDaysUrl('s1', '2026-10-11', 'SITE'),
        ]);
    });

    it('skips a neighbour whose range reaches today: it is never cacheable', () => {
        expect(neighbourHistoryDaysUrls('s1', '2026-10-26', 'SITE', today)).toEqual([historyDaysUrl('s1', '2026-10-25', 'SITE')]);
        expect(neighbourHistoryDaysUrls('s1', '2026-10-27', 'SITE', today)).toEqual([historyDaysUrl('s1', '2026-10-26', 'SITE')]);
        // Browser mode reads a day further each way.
        expect(neighbourHistoryDaysUrls('s1', '2026-10-25', 'BROWSER', today)).toEqual([historyDaysUrl('s1', '2026-10-24', 'BROWSER')]);
        expect(neighbourHistoryDaysUrls('s1', '2026-10-27', 'BROWSER', today)).toEqual([]);
    });

    it('never prefetches before the earliest date', () => {
        expect(neighbourHistoryDaysUrls('s1', '2015-01-01', 'SITE', today)).toEqual([historyDaysUrl('s1', '2015-01-02', 'SITE')]);
        expect(neighbourHistoryDaysUrls('s1', '2023-11-14', 'SITE', today, '2023-11-14')).toEqual([historyDaysUrl('s1', '2023-11-15', 'SITE')]);
    });
});

describe('historyPickerMinDate', () => {
    it('is the install day in site mode', () => {
        expect(historyPickerMinDate('2023-11-14', 'SITE')).toBe('2023-11-14');
    });

    it('allows the day before in browser mode: a browser behind the site sees the first readings a day earlier', () => {
        expect(historyPickerMinDate('2023-11-14', 'BROWSER')).toBe('2023-11-13');
    });
});

describe('historyEarliestDate', () => {
    it('is the site-local install day', () => {
        // 2023-11-15 03:00 UTC is still Nov 14 in Chicago.
        expect(historyEarliestDate(new Date('2023-11-15T03:00:00Z'), 'America/Chicago')).toBe('2023-11-14');
    });

    it('falls back to the earliest Powerwall date without an install date', () => {
        expect(historyEarliestDate(null, 'America/Chicago')).toBe(HISTORY_EARLIEST_DATE);
    });
});
