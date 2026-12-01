import { describe, expect, it } from 'vitest';
import { siteHistoryStart } from './site-history-start';

describe('siteHistoryStart', () => {
    const tz = 'America/Chicago';
    it('is the site-local install day without a backfill boundary', () => {
        expect(siteHistoryStart(new Date('2023-11-14T03:00:00Z'), null, tz).toString()).toBe('2023-11-13');
    });
    it('is the later of install and the boundary', () => {
        const installed = new Date('2023-11-14T18:00:00Z');
        expect(siteHistoryStart(installed, new Date('2023-11-28T18:00:00Z'), tz).toString()).toBe('2023-11-28');
        expect(siteHistoryStart(installed, new Date('2023-01-01T18:00:00Z'), tz).toString()).toBe('2023-11-14');
    });
});
