import { describe, expect, it } from 'vitest';
import {
    checkMinimumIosAppVersion,
    compareIosAppVersions,
    DEFAULT_IOS_APP_STORE_URL,
    IOS_APP_VERSION_HEADER,
    parseIosAppVersion,
    resolveIosAppStoreUrl,
} from './ios-app-version';

describe('ios-app-version', () => {
    it('exports the expected lowercase header name', () => {
        expect(IOS_APP_VERSION_HEADER).toBe('x-pwusage-app-version');
    });

    describe('parseIosAppVersion', () => {
        it('parses major, major.minor, major.minor.patch, and optional +build', () => {
            expect(parseIosAppVersion('2')).toEqual({ major: 2, minor: 0, patch: 0, build: null });
            expect(parseIosAppVersion('1.2')).toEqual({ major: 1, minor: 2, patch: 0, build: null });
            expect(parseIosAppVersion('1.2.3')).toEqual({ major: 1, minor: 2, patch: 3, build: null });
            expect(parseIosAppVersion('1.0.0+12')).toEqual({ major: 1, minor: 0, patch: 0, build: 12 });
            expect(parseIosAppVersion('  1.4+99  ')).toEqual({ major: 1, minor: 4, patch: 0, build: 99 });
        });

        it('rejects blank, non-numeric, or malformed values', () => {
            expect(parseIosAppVersion(null)).toBeNull();
            expect(parseIosAppVersion(undefined)).toBeNull();
            expect(parseIosAppVersion('')).toBeNull();
            expect(parseIosAppVersion('   ')).toBeNull();
            expect(parseIosAppVersion('v1.0.0')).toBeNull();
            expect(parseIosAppVersion('1.0.0-beta')).toBeNull();
            expect(parseIosAppVersion('1.0.0+')).toBeNull();
            expect(parseIosAppVersion('1.0.0+abc')).toBeNull();
            expect(parseIosAppVersion('1.2.3.4')).toBeNull();
        });
    });

    describe('compareIosAppVersions', () => {
        it('orders by major, minor, patch, then build', () => {
            const v = (s: string) => {
                const parsed = parseIosAppVersion(s);
                if (!parsed) throw new Error(`Failed to parse ${s}`);
                return parsed;
            };

            expect(compareIosAppVersions(v('1.0.0'), v('2.0.0'))).toBeLessThan(0);
            expect(compareIosAppVersions(v('1.2.0'), v('1.10.0'))).toBeLessThan(0);
            expect(compareIosAppVersions(v('1.2.1'), v('1.2.2'))).toBeLessThan(0);
            expect(compareIosAppVersions(v('1.2.0+5'), v('1.2.0+12'))).toBeLessThan(0);
            expect(compareIosAppVersions(v('1.2.0'), v('1.2.0+1'))).toBeLessThan(0);
            expect(compareIosAppVersions(v('1.2.0+1'), v('1.2.0'))).toBeGreaterThan(0);
            expect(compareIosAppVersions(v('1.2'), v('1.2.0'))).toBe(0);
            expect(compareIosAppVersions(v('1.2.0+12'), v('1.2.0+12'))).toBe(0);
        });
    });

    describe('checkMinimumIosAppVersion', () => {
        it('returns required: false when minVersion is unset, blank, or invalid', () => {
            expect(checkMinimumIosAppVersion('1.0.0', undefined)).toEqual({ required: false });
            expect(checkMinimumIosAppVersion('1.0.0', '')).toEqual({ required: false });
            expect(checkMinimumIosAppVersion('1.0.0', '   ')).toEqual({ required: false });
            expect(checkMinimumIosAppVersion('1.0.0', 'not-a-version')).toEqual({ required: false });
        });

        it('returns required: false when header is absent or invalid (non-iOS clients)', () => {
            expect(checkMinimumIosAppVersion(null, '1.2.0')).toEqual({ required: false });
            expect(checkMinimumIosAppVersion('', '1.2.0')).toEqual({ required: false });
            expect(checkMinimumIosAppVersion('garbage', '1.2.0')).toEqual({ required: false });
        });

        it('returns required: true when header version is strictly less than minVersion', () => {
            expect(checkMinimumIosAppVersion('1.0.0', '1.1.0')).toEqual({
                required: true,
                minVersion: '1.1.0',
            });
            expect(checkMinimumIosAppVersion('1.1.0+10', ' 1.1.0+12 ')).toEqual({
                required: true,
                minVersion: '1.1.0+12',
            });
            expect(checkMinimumIosAppVersion('1.1', '1.1.1')).toEqual({
                required: true,
                minVersion: '1.1.1',
            });
            expect(checkMinimumIosAppVersion('1.1.0', '1.1.0+1')).toEqual({
                required: true,
                minVersion: '1.1.0+1',
            });
        });

        it('returns required: false when header version meets or exceeds minVersion', () => {
            expect(checkMinimumIosAppVersion('1.1.0', '1.1.0')).toEqual({ required: false });
            expect(checkMinimumIosAppVersion('1.1.0+5', '1.1.0')).toEqual({ required: false });
            expect(checkMinimumIosAppVersion('1.1.0+12', '1.1.0+12')).toEqual({ required: false });
            expect(checkMinimumIosAppVersion('1.1.0+13', '1.1.0+12')).toEqual({ required: false });
            expect(checkMinimumIosAppVersion('2.0.0', '1.9.9+999')).toEqual({ required: false });
        });
    });

    describe('resolveIosAppStoreUrl', () => {
        it('uses configured URL when non-empty and falls back to TestFlight otherwise', () => {
            expect(resolveIosAppStoreUrl(undefined)).toBe(DEFAULT_IOS_APP_STORE_URL);
            expect(resolveIosAppStoreUrl('   ')).toBe(DEFAULT_IOS_APP_STORE_URL);
            expect(resolveIosAppStoreUrl(' https://apps.apple.com/app/id123 ')).toBe(
                'https://apps.apple.com/app/id123',
            );
        });
    });
});
