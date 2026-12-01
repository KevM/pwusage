import { describe, expect, it, vi } from 'vitest';
import type { Pool } from 'pg';
import { IoDeadlineError, withIoDeadline } from '../io-deadline';
import { ArchiveBusyError } from './archive-month';
import { CHECKSUM_CONVERT_LIMIT, COMPACT_ROW_LIMIT, runArchivePass, YEAR_FILE_LIMIT, YEAR_FILE_MIN_REMAINING_MS, type ArchivePassFns } from './run-archive-pass';

const cand = (siteId: string, month = 1) => ({
  siteId, timezone: 'UTC', monthStart: new Date(Date.UTC(2025, month - 1, 1)), monthEnd: new Date(Date.UTC(2025, month, 1)),
});

function setup(overrides: Partial<ArchivePassFns> = {}, clock = { t: 0 }) {
  const fns = {
    sweepTombstones: vi.fn().mockResolvedValue({ deleted: 2, skipped: 0 }),
    compactDayRows: vi.fn().mockResolvedValue(0),
    convertDayChecksums: vi.fn().mockResolvedValue(0),
    findReauthRefetchDays: vi.fn().mockResolvedValue([]),
    refetchReauthDays: vi.fn().mockResolvedValue('ready'),
    findArchiveCandidates: vi.fn().mockResolvedValue([]),
    healMonthBeforeArchive: vi.fn().mockResolvedValue('ready'),
    archiveMonth: vi.fn().mockResolvedValue({ key: 'k', attached: 1, skipped: 0 }),
    findRollupCandidates: vi.fn().mockResolvedValue([]),
    rollUpYear: vi.fn().mockResolvedValue({ key: 'k', attached: 1, skipped: 0 }),
    findYearFileCandidates: vi.fn().mockResolvedValue([]),
    buildYearFile: vi.fn().mockResolvedValue({ status: 'written', key: 'k', bytes: 1, days: 1, removed: 0 }),
    ...overrides,
  };
  const deps = {
    pool: {} as Pool, objects: { bucket: 'b' } as never, heal: {} as never, prefix: 'p/',
    now: () => new Date(clock.t), fns: fns as unknown as ArchivePassFns,
  };
  return { fns, deps, clock };
}
const opts = { siteIds: null, rollup: false, budgetMs: 40_000 };

describe('runArchivePass', () => {
  it('compacts one bounded batch of day rows after the sweep and counts it', async () => {
    const { fns, deps } = setup({ compactDayRows: vi.fn().mockResolvedValue(7) });
    const summary = await runArchivePass(deps, opts);
    expect(fns.compactDayRows).toHaveBeenCalledWith(deps.pool, { limit: COMPACT_ROW_LIMIT });
    expect(summary).toMatchObject({ rowsCompacted: 7, failed: 0 });
  });

  it('logs a failed compaction and carries on with the archive', async () => {
    const { fns, deps } = setup({
      compactDayRows: vi.fn().mockRejectedValue(new Error('lock timeout')),
      findArchiveCandidates: vi.fn().mockResolvedValue([cand('a')]),
    });
    const summary = await runArchivePass(deps, opts);
    expect(summary).toMatchObject({ rowsCompacted: 0, failed: 1, monthsArchived: 1 });
    expect(fns.archiveMonth).toHaveBeenCalledTimes(1);
  });

  it('converts one bounded batch of checksums to bytea right after the compaction and counts it', async () => {
    const order: string[] = [];
    const { fns, deps } = setup({
      compactDayRows: vi.fn().mockImplementation(async () => { order.push('compact'); return 0; }),
      convertDayChecksums: vi.fn().mockImplementation(async () => { order.push('convert'); return 11; }),
      findReauthRefetchDays: vi.fn().mockImplementation(async () => { order.push('reauth'); return []; }),
    });
    const summary = await runArchivePass(deps, opts);
    expect(fns.convertDayChecksums).toHaveBeenCalledWith(deps.pool, { limit: CHECKSUM_CONVERT_LIMIT });
    expect(order).toEqual(['compact', 'convert', 'reauth']);
    expect(summary).toMatchObject({ checksumsConverted: 11, failed: 0 });
  });

  it('logs a failed checksum conversion and carries on with the archive', async () => {
    const { fns, deps } = setup({
      convertDayChecksums: vi.fn().mockRejectedValue(new Error('lock timeout')),
      findArchiveCandidates: vi.fn().mockResolvedValue([cand('a')]),
    });
    const summary = await runArchivePass(deps, opts);
    expect(summary).toMatchObject({ checksumsConverted: 0, failed: 1, monthsArchived: 1 });
    expect(fns.archiveMonth).toHaveBeenCalledTimes(1);
  });

  it('stops starting work after the budget', async () => {
    const clock = { t: 0 };
    const { fns, deps } = setup({
      findArchiveCandidates: vi.fn().mockResolvedValue([cand('a'), cand('b'), cand('c')]),
      archiveMonth: vi.fn().mockImplementation(async () => { clock.t += 30_000; return { key: 'k', attached: 1, skipped: 0 }; }),
    }, clock);
    const summary = await runArchivePass(deps, opts);
    expect(fns.archiveMonth).toHaveBeenCalledTimes(2);
    expect(summary).toMatchObject({ monthsArchived: 2, stopped: 'budget', swept: 2 });
  });

  it('stops when healing runs out of budget', async () => {
    const { fns, deps } = setup({
      findArchiveCandidates: vi.fn().mockResolvedValue([cand('a'), cand('b')]),
      healMonthBeforeArchive: vi.fn().mockResolvedValue('budget'),
    });
    const summary = await runArchivePass(deps, opts);
    expect(fns.archiveMonth).not.toHaveBeenCalled();
    expect(summary.stopped).toBe('budget');
  });

  it('skips a month whose healing must retry and carries on with the rest', async () => {
    const { fns, deps } = setup({
      findArchiveCandidates: vi.fn().mockResolvedValue([cand('a'), cand('b')]),
      healMonthBeforeArchive: vi.fn().mockResolvedValueOnce('retry').mockResolvedValue('ready'),
      findRollupCandidates: vi.fn().mockResolvedValue([{ siteId: 'c', timezone: 'UTC', year: 2024 }]),
    });
    const summary = await runArchivePass(deps, { ...opts, rollup: true });
    expect(fns.archiveMonth).toHaveBeenCalledTimes(1);
    expect(fns.archiveMonth).toHaveBeenCalledWith(expect.anything(), expect.objectContaining({ siteId: 'b' }));
    expect(summary).toMatchObject({ monthsArchived: 1, skipped: 1, yearsRolledUp: 1, stopped: 'done' });
  });

  it('skips a re-auth site whose refetch must retry and carries on', async () => {
    const { deps } = setup({
      findReauthRefetchDays: vi.fn().mockResolvedValue([
        { siteId: 'a', days: [{ start: new Date(0), end: new Date(1) }] },
        { siteId: 'b', days: [{ start: new Date(0), end: new Date(1) }] },
      ]),
      refetchReauthDays: vi.fn().mockResolvedValueOnce('retry').mockResolvedValue('ready'),
    });
    expect(await runArchivePass(deps, opts)).toMatchObject({ reauthRefetched: 1, skipped: 1, stopped: 'done' });
  });

  it('skips roll-ups unless enabled', async () => {
    const { fns, deps } = setup({ findRollupCandidates: vi.fn().mockResolvedValue([{ siteId: 'a', timezone: 'UTC', year: 2024 }]) });
    expect((await runArchivePass(deps, opts)).yearsRolledUp).toBe(0);
    expect(fns.findRollupCandidates).not.toHaveBeenCalled();
    expect((await runArchivePass(deps, { ...opts, rollup: true })).yearsRolledUp).toBe(1);
  });

  it('does not start a year roll-up with less than 25 s of budget left', async () => {
    const clock = { t: 0 };
    const { fns, deps } = setup({
      findArchiveCandidates: vi.fn().mockResolvedValue([cand('a')]),
      archiveMonth: vi.fn().mockImplementation(async () => { clock.t += 16_000; return { key: 'k', attached: 1, skipped: 0 }; }),
      findRollupCandidates: vi.fn().mockResolvedValue([{ siteId: 'a', timezone: 'UTC', year: 2024 }]),
    }, clock);
    const summary = await runArchivePass(deps, { ...opts, rollup: true });
    expect(fns.rollUpYear).not.toHaveBeenCalled();
    expect(summary).toMatchObject({ monthsArchived: 1, yearsRolledUp: 0, stopped: 'budget' });
  });

  it('starts a year roll-up with exactly 25 s left', async () => {
    const clock = { t: 0 };
    const { fns, deps } = setup({
      findArchiveCandidates: vi.fn().mockResolvedValue([cand('a')]),
      archiveMonth: vi.fn().mockImplementation(async () => { clock.t += 15_000; return { key: 'k', attached: 1, skipped: 0 }; }),
      findRollupCandidates: vi.fn().mockResolvedValue([{ siteId: 'a', timezone: 'UTC', year: 2024 }]),
    }, clock);
    expect((await runArchivePass(deps, { ...opts, rollup: true })).yearsRolledUp).toBe(1);
    expect(fns.rollUpYear).toHaveBeenCalledTimes(1);
  });

  it('honours the site allowlist', async () => {
    const { fns, deps } = setup();
    await runArchivePass(deps, { siteIds: ['a'], rollup: true, budgetMs: 40_000 });
    expect(fns.findArchiveCandidates).toHaveBeenCalledWith(deps.pool, expect.any(Date), expect.objectContaining({ siteIds: ['a'] }));
    expect(fns.findReauthRefetchDays).toHaveBeenCalledWith(deps.pool, expect.objectContaining({ siteIds: ['a'] }));
    expect(fns.findRollupCandidates).toHaveBeenCalledWith(deps.pool, expect.any(Date), expect.objectContaining({ siteIds: ['a'] }));
  });

  it('refetches re-auth days it finds', async () => {
    const days = [{ start: new Date(0), end: new Date(1) }];
    const { fns, deps } = setup({ findReauthRefetchDays: vi.fn().mockResolvedValue([{ siteId: 'a', days }]) });
    const summary = await runArchivePass(deps, opts);
    expect(fns.refetchReauthDays).toHaveBeenCalledWith(deps.heal, 'a', days, expect.objectContaining({ maxTimeMs: 40_000 }));
    expect(summary.reauthRefetched).toBe(1);
  });

  it('counts a failing month and keeps going; busy counts as skipped', async () => {
    vi.spyOn(console, 'log').mockImplementation(() => undefined);
    vi.spyOn(console, 'error').mockImplementation(() => undefined);
    const { fns, deps } = setup({
      findArchiveCandidates: vi.fn().mockResolvedValue([cand('a'), cand('b'), cand('c')]),
      archiveMonth: vi.fn()
        .mockRejectedValueOnce(new Error('boom'))
        .mockRejectedValueOnce(new ArchiveBusyError('b'))
        .mockResolvedValueOnce({ key: 'k', attached: 1, skipped: 0 }),
    });
    const summary = await runArchivePass(deps, opts);
    expect(fns.archiveMonth).toHaveBeenCalledTimes(3);
    expect(summary).toMatchObject({ failed: 1, skipped: 1, monthsArchived: 1, stopped: 'done' });
  });

  it('rethrows an I/O deadline instead of counting it as a failed candidate', async () => {
    const { fns, deps } = setup({
      findArchiveCandidates: vi.fn().mockResolvedValue([cand('a'), cand('b')]),
      archiveMonth: vi.fn().mockRejectedValue(new IoDeadlineError()),
    });
    await expect(runArchivePass(deps, opts)).rejects.toBeInstanceOf(IoDeadlineError);
    expect(fns.archiveMonth).toHaveBeenCalledTimes(1);
  });

  it('rethrows any error once the caller deadline has aborted (wrapped SDK abort)', async () => {
    const { fns, deps } = setup({
      findArchiveCandidates: vi.fn().mockResolvedValue([cand('a'), cand('b')]),
      archiveMonth: vi.fn().mockRejectedValue(new Error('Failed to head k')),
    });
    const parent = new AbortController();
    parent.abort(new IoDeadlineError());
    await expect(withIoDeadline(1000, () => runArchivePass(deps, opts), parent.signal)).rejects.toBeInstanceOf(IoDeadlineError);
    expect(fns.archiveMonth).not.toHaveBeenCalled();
  });

  it('rethrows an I/O deadline from re-auth refetch and roll-up candidates too', async () => {
    const reauth = setup({
      findReauthRefetchDays: vi.fn().mockResolvedValue([{ siteId: 'a', days: [new Date(0)] }]),
      refetchReauthDays: vi.fn().mockRejectedValue(new IoDeadlineError()),
    });
    await expect(runArchivePass(reauth.deps, opts)).rejects.toBeInstanceOf(IoDeadlineError);
    const rollup = setup({
      findRollupCandidates: vi.fn().mockResolvedValue([{ siteId: 'a', timezone: 'UTC', year: 2024 }]),
      rollUpYear: vi.fn().mockRejectedValue(new IoDeadlineError()),
    });
    await expect(runArchivePass(rollup.deps, { ...opts, rollup: true })).rejects.toBeInstanceOf(IoDeadlineError);
  });

  describe('year day files', () => {
    const yc = (siteId: string, year = 2024) => ({ siteId, timezone: 'UTC', year, digest: 'd' });

    it('builds year files after months, with or without roll-ups, from this bucket', async () => {
      const { fns, deps } = setup({ findYearFileCandidates: vi.fn().mockResolvedValue([yc('a'), yc('b')]) });
      const summary = await runArchivePass(deps, opts);
      expect(summary).toMatchObject({ yearFilesBuilt: 2, stopped: 'done' });
      expect(fns.findYearFileCandidates).toHaveBeenCalledWith(deps.pool, expect.any(Date),
        { limit: YEAR_FILE_LIMIT, siteIds: null, bucket: 'b' });
      expect(fns.buildYearFile).toHaveBeenCalledWith(expect.objectContaining({ prefix: 'p/', objects: deps.objects }), yc('a'));
    });

    it('only starts a build with enough budget left', async () => {
      const clock = { t: 0 };
      const { fns, deps } = setup({
        findYearFileCandidates: vi.fn().mockResolvedValue([yc('a'), yc('b')]),
        buildYearFile: vi.fn().mockImplementation(async () => { clock.t += 40_000 - YEAR_FILE_MIN_REMAINING_MS + 1; return { status: 'written' }; }),
      }, clock);
      const summary = await runArchivePass(deps, opts);
      expect(fns.buildYearFile).toHaveBeenCalledTimes(1);
      expect(summary).toMatchObject({ yearFilesBuilt: 1, stopped: 'budget' });
    });

    it('counts a year that changed mid-build as skipped and a failing one as failed, and carries on', async () => {
      const { deps } = setup({
        findYearFileCandidates: vi.fn().mockResolvedValue([yc('a'), yc('b'), yc('c')]),
        buildYearFile: vi.fn().mockResolvedValueOnce({ status: 'changed' }).mockRejectedValueOnce(new Error('boom'))
          .mockResolvedValue({ status: 'written' }),
      });
      expect(await runArchivePass(deps, opts)).toMatchObject({ yearFilesBuilt: 1, skipped: 1, failed: 1, stopped: 'done' });
    });

    it('is not reached when month archiving used the budget', async () => {
      const clock = { t: 0 };
      const { fns, deps } = setup({
        findArchiveCandidates: vi.fn().mockResolvedValue([cand('a')]),
        archiveMonth: vi.fn().mockImplementation(async () => { clock.t += 40_000; return { key: 'k', attached: 1, skipped: 0 }; }),
        findYearFileCandidates: vi.fn().mockResolvedValue([yc('a')]),
      }, clock);
      expect((await runArchivePass(deps, opts)).stopped).toBe('budget');
      expect(fns.buildYearFile).not.toHaveBeenCalled();
    });
  });
});
