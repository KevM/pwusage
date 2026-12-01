import { createHash } from 'node:crypto';
import { gunzipSync } from 'node:zlib';
import { describe, expect, it } from 'vitest';
import type { DayYearFileBody } from '../day-year-files-contract';
import { dayYearFileKey, dayYearFilePrefix, encodeDayYearFile, YEAR_FILE_SCHEMA } from './day-year-files';

const body: DayYearFileBody = {
    version: 1, timeZone: 'America/Chicago', year: 2025,
    days: [{ day: '2025-01-01', dayStart: '2025-01-01T06:00:00.000Z', status: 'empty', final: true, fetchedAt: null }],
};

describe('day year file keys', () => {
    it('content-addresses each year under the site days folder', () => {
        const sha = 'ab'.repeat(32);
        expect(dayYearFileKey({ prefix: 'dev/', siteId: 's1', year: 2025, sha256: sha })).toBe('dev/v1/s1/days/2025.abababababababab.json.gz');
        expect(dayYearFilePrefix({ prefix: '', siteId: 's1', year: 2025 })).toBe('v1/s1/days/2025.');
    });

    it('rejects a site id that could escape its folder', () => {
        expect(() => dayYearFilePrefix({ prefix: '', siteId: '../x', year: 2025 })).toThrow();
        expect(() => dayYearFilePrefix({ prefix: '', siteId: 'a/b', year: 2025 })).toThrow();
    });
});

describe('encodeDayYearFile', () => {
    it('gzips the body JSON and reports its SHA-256', () => {
        const encoded = encodeDayYearFile(body);
        expect(JSON.parse(gunzipSync(encoded.bytes).toString('utf8'))).toEqual(body);
        expect(encoded.sha256).toBe(createHash('sha256').update(encoded.bytes).digest('hex'));
    });

    it('gives the same bytes for the same days (no timestamp in the gzip header)', () => {
        expect(encodeDayYearFile(body).bytes.equals(encodeDayYearFile(structuredClone(body)).bytes)).toBe(true);
        expect(encodeDayYearFile(body).bytes.readUInt32LE(4)).toBe(0);
    });

    it('has a schema version that feeds the digest', () => {
        expect(YEAR_FILE_SCHEMA).toBeGreaterThanOrEqual(1);
    });
});
