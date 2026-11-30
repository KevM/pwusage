export const IOS_APP_VERSION_HEADER = 'x-pwusage-app-version';
export const DEFAULT_IOS_APP_STORE_URL = 'https://testflight.apple.com';

export interface ParsedIosAppVersion {
    readonly major: number;
    readonly minor: number;
    readonly patch: number;
    readonly build: number | null;
}

export type IosAppVersionCheckResult =
    | { readonly required: false }
    | { readonly required: true; readonly minVersion: string };

const IOS_APP_VERSION_PATTERN = /^(\d+)(?:\.(\d+))?(?:\.(\d+))?(?:\+(\d+))?$/;

export function parseIosAppVersion(raw: string | null | undefined): ParsedIosAppVersion | null {
    if (!raw) return null;
    const trimmed = raw.trim();
    if (!trimmed) return null;

    const match = IOS_APP_VERSION_PATTERN.exec(trimmed);
    if (!match) return null;

    const major = Number(match[1]);
    const minor = match[2] !== undefined ? Number(match[2]) : 0;
    const patch = match[3] !== undefined ? Number(match[3]) : 0;
    const build = match[4] !== undefined ? Number(match[4]) : null;

    if (
        !Number.isSafeInteger(major) ||
        !Number.isSafeInteger(minor) ||
        !Number.isSafeInteger(patch) ||
        (build !== null && !Number.isSafeInteger(build))
    ) {
        return null;
    }

    return { major, minor, patch, build };
}

export function compareIosAppVersions(a: ParsedIosAppVersion, b: ParsedIosAppVersion): number {
    if (a.major !== b.major) return a.major - b.major;
    if (a.minor !== b.minor) return a.minor - b.minor;
    if (a.patch !== b.patch) return a.patch - b.patch;
    return (a.build ?? 0) - (b.build ?? 0);
}

export function checkMinimumIosAppVersion(
    headerValue: string | null,
    minVersion: string | undefined,
): IosAppVersionCheckResult {
    const parsedMin = parseIosAppVersion(minVersion);
    if (!parsedMin || !minVersion) {
        return { required: false };
    }

    const parsedHeader = parseIosAppVersion(headerValue);
    if (!parsedHeader) {
        return { required: false };
    }

    if (compareIosAppVersions(parsedHeader, parsedMin) < 0) {
        return { required: true, minVersion: minVersion.trim() };
    }

    return { required: false };
}

export function resolveIosAppStoreUrl(configuredUrl: string | undefined): string {
    const trimmed = configuredUrl?.trim();
    return trimmed ? trimmed : DEFAULT_IOS_APP_STORE_URL;
}
