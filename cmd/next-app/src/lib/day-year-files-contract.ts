import type { DayRecordJson } from './day-records';

/*
 * Settled-year day files: the client half lives in
 * cmd/ios-app/Packages/PWUsageCore/Sources/PWUsageCore/SharedModels/SiteDayYearFiles.swift.
 * Change both in the same PR. Design: docs/superpowers/specs/2026-11-30-day-year-files-design.md.
 */

/** One year file's body before gzip: the stored days `/days` returns for that year, oldest first, no `missing` days. */
export interface DayYearFileBody {
    version: 1;
    timeZone: string;
    year: number;
    days: DayRecordJson[];
}

/** A year file a client may download now. */
export interface DayYearFileEntry {
    year: number;
    /** Changes whenever any day in the year changes; a client that merged this version can skip the file. */
    version: string;
    /** SHA-256 (hex) of the downloaded bytes, which are gzip. */
    sha256: string;
    bytes: number;
    /** Stored days in the file. */
    days: number;
    /** Presigned GET, valid until `expiresAt`. Send no credentials with it. */
    url: string;
}

/** `GET /api/site/[id]/days/years`. */
export interface DayYearFilesManifest {
    version: 1;
    timeZone: string;
    /** First site-local day that can hold data (installation or the backfill boundary). */
    historyStart: string;
    expiresAt: string;
    years: DayYearFileEntry[];
}
