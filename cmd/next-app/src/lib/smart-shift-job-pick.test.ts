// @vitest-environment happy-dom

import { afterEach, describe, expect, it, vi } from 'vitest';
import {
    parseSmartShiftJobPick,
    pickSmartShiftJob,
    rememberSmartShiftJob,
    smartShiftJobCookieName,
} from './smart-shift-job-pick';

function cookieValue(name: string): string | undefined {
    const entry = document.cookie.split('; ').find(part => part.startsWith(`${name}=`));
    return entry?.slice(name.length + 1);
}

describe('pickSmartShiftJob', () => {
    it('returns the picked job when it exists', () => {
        expect(pickSmartShiftJob([{ id: 'a' }, { id: 'b' }], 'b')).toBe('b');
    });

    it('falls back to the first job when the pick is gone or missing', () => {
        expect(pickSmartShiftJob([{ id: 'a' }, { id: 'b' }], 'gone')).toBe('a');
        expect(pickSmartShiftJob([{ id: 'a' }], null)).toBe('a');
        expect(pickSmartShiftJob([{ id: 'a' }], undefined)).toBe('a');
    });

    it('returns null when there are no jobs', () => {
        expect(pickSmartShiftJob([], 'a')).toBeNull();
    });
});

describe('parseSmartShiftJobPick', () => {
    it('returns null for missing, empty or oversized values', () => {
        expect(parseSmartShiftJobPick(undefined)).toBeNull();
        expect(parseSmartShiftJobPick('')).toBeNull();
        expect(parseSmartShiftJobPick('x'.repeat(129))).toBeNull();
    });

    it('does not decode again: Next already decoded the value', () => {
        expect(parseSmartShiftJobPick('100%')).toBe('100%');
        expect(parseSmartShiftJobPick('a%20b')).toBe('a%20b');
    });
});

describe('smartShiftJobCookieName', () => {
    it('is distinct per site and encodes unsafe characters', () => {
        expect(smartShiftJobCookieName('1')).not.toBe(smartShiftJobCookieName('2'));
        expect(smartShiftJobCookieName('a b;c')).toBe('smart_shift_job_a%20b%3Bc');
        expect(smartShiftJobCookieName('ok_site-1')).toBe('smart_shift_job_ok_site-1');
    });
});

describe('rememberSmartShiftJob', () => {
    afterEach(() => {
        vi.restoreAllMocks();
    });

    it('writes a cookie that parses back to the job id, per site', () => {
        rememberSmartShiftJob('s1', 'job b');
        rememberSmartShiftJob('s2', 'other');
        // Next hands the server the decoded value.
        const decoded = (name: string) => decodeURIComponent(cookieValue(name) ?? '');
        expect(parseSmartShiftJobPick(decoded(smartShiftJobCookieName('s1')))).toBe('job b');
        expect(parseSmartShiftJobPick(decoded(smartShiftJobCookieName('s2')))).toBe('other');
    });

    it('does not throw when document.cookie throws', () => {
        vi.spyOn(document, 'cookie', 'set').mockImplementation(() => {
            throw new Error('blocked');
        });
        expect(() => rememberSmartShiftJob('s1', 'a')).not.toThrow();
    });
});
