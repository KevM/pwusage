import { describe, expect, it } from 'vitest';
import {
    DAY_RECORDS_FINAL_CACHE_CONTROL, DAY_RECORDS_REVALIDATE_CACHE_CONTROL, dayRecordsCacheControl, dayRecordsEtag,
    ifNoneMatchMatches, todayRefreshEtag, versionsMatchRows, type DayRecordsEtagInput, type TodayRefreshEtagInput,
} from './day-records-http-cache';
import type { DayVersion } from './prototypes/compact-history-store';

const version = (day: number, overrides: Partial<DayVersion> = {}): DayVersion => ({
    dayStart: new Date(Date.UTC(2026, 9, day, 5)),
    status: 'complete',
    fetchedAt: new Date(Date.UTC(2026, 9, day + 1, 12)),
    expectedSlots: 288,
    revision: `rev-${day}`,
    payloadChecksum: `sum-${day}`,
    settledEmpty: false,
    ...overrides,
});

const input = (overrides: Partial<DayRecordsEtagInput> = {}): DayRecordsEtagInput => ({
    siteId: 'site-1', timeZone: 'America/Chicago', from: '2026-10-01', through: '2026-10-02', nextFrom: null,
    versions: [version(1), version(2)],
    ...overrides,
});

describe('dayRecordsEtag', () => {
    it('is a strong, quoted tag that stays the same for the same data', () => {
        const tag = dayRecordsEtag(input());
        expect(tag).toMatch(/^"[A-Za-z0-9_-]+"$/);
        expect(dayRecordsEtag(input({ versions: [version(1), version(2)] }))).toBe(tag);
    });

    it.each<[string, Partial<DayRecordsEtagInput>]>([
        ['a payload checksum', { versions: [version(1), version(2, { payloadChecksum: 'other' })] }],
        ['a revision', { versions: [version(1), version(2, { revision: 'rev-new' })] }],
        ['a fetch time', { versions: [version(1), version(2, { fetchedAt: new Date(Date.UTC(2026, 9, 9)) })] }],
        ['a status', { versions: [version(1), version(2, { status: 'gapped' })] }],
        ['an empty day settling', { versions: [version(1), version(2, { status: 'empty', settledEmpty: true })] }],
        ['the slot count', { versions: [version(1), version(2, { expectedSlots: 276 })] }],
        ['a day appearing', { versions: [version(1)] }],
        ['the site', { siteId: 'site-2' }],
        ['the timezone', { timeZone: 'America/Denver' }],
        ['the range start', { from: '2026-09-30' }],
        ['the range end (missing days)', { through: '2026-10-03' }],
        ['the next page', { nextFrom: '2026-10-03' }],
        ['the history start', { historyStart: '2026-10-02' }],
    ])('changes with %s', (_name, overrides) => {
        expect(dayRecordsEtag(input(overrides))).not.toBe(dayRecordsEtag(input()));
    });
});

describe('todayRefreshEtag', () => {
    const todayInput = (overrides: Partial<TodayRefreshEtagInput> = {}): TodayRefreshEtagInput => ({
        siteId: 'site-1', timeZone: 'America/Chicago', day: '2026-10-02',
        versions: [version(2, { status: 'open' })],
        ...overrides,
    });

    it('is stable when only fetchedAt advances on unchanged content', () => {
        const initial = todayRefreshEtag(todayInput());
        expect(initial).toMatch(/^"[A-Za-z0-9_-]+"$/);
        const refetched = todayRefreshEtag(todayInput({
            versions: [version(2, { status: 'open', fetchedAt: new Date(Date.UTC(2026, 9, 9)) })],
        }));
        expect(refetched).toBe(initial);
    });

    it.each<[string, Partial<TodayRefreshEtagInput>]>([
        ['a payload checksum', { versions: [version(2, { status: 'open', payloadChecksum: 'other' })] }],
        ['a revision', { versions: [version(2, { status: 'open', revision: 'rev-new' })] }],
        ['a status', { versions: [version(2, { status: 'complete' })] }],
        ['an empty day settling', { versions: [version(2, { status: 'empty', settledEmpty: true })] }],
        ['the slot count', { versions: [version(2, { status: 'open', expectedSlots: 276 })] }],
        ['missing day vs present day', { versions: [] }],
        ['the site', { siteId: 'site-2' }],
        ['the timezone', { timeZone: 'America/Denver' }],
        ['the site-local day', { day: '2026-10-03' }],
    ])('changes with %s', (_name, overrides) => {
        expect(todayRefreshEtag(todayInput(overrides))).not.toBe(todayRefreshEtag(todayInput()));
    });
});

describe('dayRecordsCacheControl', () => {
    const today = '2026-10-27';

    it('lets a client keep an all-final past range for a day, private only', () => {
        expect(DAY_RECORDS_FINAL_CACHE_CONTROL).toBe('private, max-age=86400');
        expect(dayRecordsCacheControl({ from: '2026-10-01', through: '2026-10-02', today, versions: [version(1), version(2)] }))
            .toBe(DAY_RECORDS_FINAL_CACHE_CONTROL);
    });

    it('treats a settled empty day as final', () => {
        expect(dayRecordsCacheControl({
            from: '2026-10-01', through: '2026-10-02', today,
            versions: [version(1), version(2, { status: 'empty', settledEmpty: true })],
        })).toBe(DAY_RECORDS_FINAL_CACHE_CONTROL);
    });

    it.each<[string, { from: string; through: string; versions: DayVersion[] }]>([
        ['an open day', { from: '2026-10-01', through: '2026-10-02', versions: [version(1), version(2, { status: 'open' })] }],
        ['an unsettled empty day', { from: '2026-10-01', through: '2026-10-02', versions: [version(1), version(2, { status: 'empty' })] }],
        ['a missing day', { from: '2026-10-01', through: '2026-10-03', versions: [version(1), version(2)] }],
        ['today', { from: '2026-10-26', through: '2026-10-27', versions: [version(26), version(27)] }],
    ])('asks the client to revalidate every time for %s', (_name, range) => {
        expect(DAY_RECORDS_REVALIDATE_CACHE_CONTROL).toBe('private, no-cache');
        expect(dayRecordsCacheControl({ ...range, today })).toBe(DAY_RECORDS_REVALIDATE_CACHE_CONTROL);
    });
});

describe('ifNoneMatchMatches', () => {
    const tag = '"abc"';
    it.each([
        ['"abc"', true], ['"x", "abc"', true], ['W/"abc"', true], ['*', true],
        ['"abd"', false], ['abc', false], [null, false], ['', false],
    ])('%s → %s', (header, expected) => {
        expect(ifNoneMatchMatches(header, tag)).toBe(expected);
    });
});

describe('versionsMatchRows', () => {
    const row = (v: DayVersion) => ({ dayStart: v.dayStart, status: v.status, fetchedAt: v.fetchedAt, expectedSlots: v.expectedSlots });

    it('accepts rows that are the versioned days', () => {
        expect(versionsMatchRows([version(1), version(2)], [row(version(1)), row(version(2))])).toBe(true);
    });

    it.each<[string, ReturnType<typeof row>[]]>([
        ['a row refetched after the version read', [row(version(1)), row(version(2, { fetchedAt: new Date(0) }))]],
        ['a different status', [row(version(1)), row(version(2, { status: 'open' }))]],
        ['an extra row', [row(version(1)), row(version(2)), row(version(3))]],
        ['a missing row', [row(version(1))]],
    ])('rejects %s', (_name, rows) => {
        expect(versionsMatchRows([version(1), version(2)], rows)).toBe(false);
    });
});
