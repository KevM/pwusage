import { afterEach, describe, expect, it, vi } from 'vitest';
import {
  archiveKeyPrefix,
  archiveSiteAllowlist,
  backfillMaxDbBytes,
  backfillSiteAllowlist,
  historyArchiveEnabled,
  historyBackfillEnabled,
  objectStoreFromEnv,
  yearRollupEnabled,
} from './config';

afterEach(() => vi.unstubAllEnvs());

const R2 = {
  R2_ACCOUNT_ID: 'acct',
  R2_ACCESS_KEY_ID: 'key',
  R2_SECRET_ACCESS_KEY: 'secret',
  R2_HISTORY_BUCKET: 'bucket',
};

describe('history-archive config', () => {
  it('objectStoreFromEnv is null when any R2 var is missing', () => {
    for (const missing of Object.keys(R2)) {
      for (const [k, v] of Object.entries(R2)) vi.stubEnv(k, k === missing ? '' : v);
      expect(objectStoreFromEnv()).toBeNull();
    }
  });

  it('objectStoreFromEnv builds a store when all R2 vars are set', () => {
    for (const [k, v] of Object.entries(R2)) vi.stubEnv(k, v);
    expect(objectStoreFromEnv()?.bucket).toBe('bucket');
  });

  it('objectStoreFromEnv reuses the store while the env is unchanged and rebuilds when it changes', () => {
    for (const [k, v] of Object.entries(R2)) vi.stubEnv(k, v);
    const first = objectStoreFromEnv();
    expect(objectStoreFromEnv()).toBe(first);
    vi.stubEnv('R2_HISTORY_BUCKET', 'other');
    const second = objectStoreFromEnv();
    expect(second).not.toBe(first);
    expect(second?.bucket).toBe('other');
    vi.stubEnv('R2_SECRET_ACCESS_KEY', 'rotated');
    expect(objectStoreFromEnv()).not.toBe(second);
  });

  it("archiveSiteAllowlist parses '1, 2' to ['1','2'] and unset to null", () => {
    vi.stubEnv('HISTORY_ARCHIVE_SITE_IDS', '1, 2');
    expect(archiveSiteAllowlist()).toEqual(['1', '2']);
    vi.stubEnv('HISTORY_ARCHIVE_SITE_IDS', '');
    expect(archiveSiteAllowlist()).toBeNull();
  });

  it('flags are true only for the exact string "true"', () => {
    expect(historyArchiveEnabled()).toBe(false);
    expect(yearRollupEnabled()).toBe(false);
    vi.stubEnv('HISTORY_ARCHIVE_ENABLED', 'true');
    vi.stubEnv('HISTORY_ARCHIVE_YEAR_ROLLUP', 'true');
    expect(historyArchiveEnabled()).toBe(true);
    expect(yearRollupEnabled()).toBe(true);
  });

  it('archiveKeyPrefix defaults to empty', () => {
    expect(archiveKeyPrefix()).toBe('');
    vi.stubEnv('HISTORY_ARCHIVE_KEY_PREFIX', 'dev/');
    expect(archiveKeyPrefix()).toBe('dev/');
  });

  it('history backfill is off unless HISTORY_BACKFILL_ENABLED is exactly "true"', () => {
    expect(historyBackfillEnabled()).toBe(false);
    vi.stubEnv('HISTORY_BACKFILL_ENABLED', 'yes');
    expect(historyBackfillEnabled()).toBe(false);
    vi.stubEnv('HISTORY_BACKFILL_ENABLED', 'true');
    expect(historyBackfillEnabled()).toBe(true);
  });

  it('backfillSiteAllowlist parses HISTORY_BACKFILL_SITE_IDS', () => {
    expect(backfillSiteAllowlist()).toBeNull();
    vi.stubEnv('HISTORY_BACKFILL_SITE_IDS', ' a ,b,');
    expect(backfillSiteAllowlist()).toEqual(['a', 'b']);
  });

  it('backfillMaxDbBytes defaults to 220 MB and ignores bad values', () => {
    expect(backfillMaxDbBytes()).toBe(220 * 1024 * 1024);
    vi.stubEnv('HISTORY_BACKFILL_MAX_DB_MB', '150');
    expect(backfillMaxDbBytes()).toBe(150 * 1024 * 1024);
    vi.stubEnv('HISTORY_BACKFILL_MAX_DB_MB', 'lots');
    expect(backfillMaxDbBytes()).toBe(220 * 1024 * 1024);
    vi.stubEnv('HISTORY_BACKFILL_MAX_DB_MB', '0');
    expect(backfillMaxDbBytes()).toBe(220 * 1024 * 1024);
  });
});
