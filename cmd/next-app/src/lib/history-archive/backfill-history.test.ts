import { describe, expect, it, vi } from 'vitest';
import { Temporal } from '@js-temporal/polyfill';
import { formatSiteDate, parseSiteLocalDateToMidnight } from '../date-utils';
import type { EnsureDataResult } from '../importer';
import type { DateWindow } from '../importer/import-planner';
import type { TeslaClient } from '../tesla-client';
import { TeslaRateLimitError } from '../tesla-client';
import {
  BACKLOG_MAX_DAYS, EMPTY_RUN_STOP_DAYS, MAX_REVISITS, SITE_MAX_TESLA_DAYS, START_OFFSET_DAYS, runBackfillPass,
  type BackfillProgress, type BackfillSite, type BackfillStore, type BackfillTesla,
} from './backfill-history';

const mocks = vi.hoisted(() => ({ logEvent: vi.fn() }));
vi.mock('../observability', () => ({ logEvent: mocks.logEvent }));

const tz = 'America/Chicago';
const NOW = new Date('2026-12-01T18:00:00Z'); // 2026-12-01 site-local
const midnight = (day: string) => parseSiteLocalDateToMidnight(day, tz);
const addDays = (day: string, n: number) => Temporal.PlainDate.from(day).add({ days: n }).toString();
const client = {} as TeslaClient;

function site(overrides: Partial<BackfillSite> = {}): BackfillSite {
  return {
    siteId: 'site', timezone: tz, installed: midnight('2026-06-01'), backfillFrom: null,
    connectionUserId: 'user', checkedFrom: null, startedFrom: null, failures: 0, revisits: 0, ...overrides,
  };
}

function fakeStore(sites: BackfillSite[], overrides: Partial<BackfillStore> = {}) {
  const saved: Array<{ siteId: string } & BackfillProgress> = [];
  const store: BackfillStore = {
    isDevDatabase: vi.fn(async () => false),
    databaseBytes: vi.fn(async () => 50 * 1024 * 1024),
    inlineBacklogDays: vi.fn(async () => 0),
    findSites: vi.fn(async () => sites),
    oldestDataDay: vi.fn(async () => midnight('2026-09-01')),
    // Default: every day in the range holds a record Tesla answered as empty.
    dayCounts: vi.fn(async (_siteId: string, start: Date, end: Date) => {
      const n = Math.round((+end - +start) / 86_400_000);
      return { records: n, empty: n };
    }),
    saveProgress: vi.fn(async (siteId: string, progress: BackfillProgress) => { saved.push({ siteId, ...progress }); }),
    recordHistoryStart: vi.fn(async () => {}),
    setUserRetryAfter: vi.fn(async () => {}),
    ...overrides,
  };
  return { store, saved };
}

const result = (processed: number, total: number, complete = processed === total): EnsureDataResult =>
  ({ complete, rows: [], processedWindows: processed, totalWindows: total, changedDays: [] });

function fakeTesla(overrides: Partial<BackfillTesla> = {}): BackfillTesla {
  return {
    plan: vi.fn(async (): Promise<DateWindow[]> => []),
    createClient: vi.fn(async () => client),
    fill: vi.fn(async () => result(0, 0)),
    ...overrides,
  };
}

/** A fixed clock unless `stepMs` is given. */
function clock(stepMs = 0) {
  let t = NOW.getTime();
  return () => { const d = new Date(t); t += stepMs; return d; };
}

const run = (store: BackfillStore, tesla: BackfillTesla, now = clock(), maxDbBytes = 220 * 1024 * 1024) =>
  runBackfillPass({ store, tesla, now, maxDbBytes }, { siteIds: null, budgetMs: 35_000 });

describe('runBackfillPass gates', () => {
  it('does nothing on a dev-marked database', async () => {
    const { store } = fakeStore([site()], { isDevDatabase: vi.fn(async () => true) });
    const tesla = fakeTesla();
    const summary = await run(store, tesla);
    expect(summary.stopped).toBe('dev-database');
    expect(store.findSites).not.toHaveBeenCalled();
    expect(tesla.createClient).not.toHaveBeenCalled();
  });

  it('stops when the database is over its size cap', async () => {
    const { store } = fakeStore([site()], { databaseBytes: vi.fn(async () => 221 * 1024 * 1024) });
    const summary = await run(store, fakeTesla());
    expect(summary.stopped).toBe('db-size');
    expect(store.findSites).not.toHaveBeenCalled();
  });

  it('waits while too many settled days are still inline', async () => {
    const { store } = fakeStore([site()], { inlineBacklogDays: vi.fn(async () => BACKLOG_MAX_DAYS + 1) });
    const summary = await run(store, fakeTesla());
    expect(summary.stopped).toBe('archive-backlog');
    expect(store.findSites).not.toHaveBeenCalled();
  });
});

describe('runBackfillPass walk', () => {
  it('starts a new site at the heal-gaps window and walks covered history without Tesla', async () => {
    const { store, saved } = fakeStore([site({ installed: midnight('2026-09-01') })]);
    const tesla = fakeTesla();
    const summary = await run(store, tesla);
    const start = addDays('2026-12-01', -START_OFFSET_DAYS);
    expect(tesla.plan).toHaveBeenNthCalledWith(1, expect.objectContaining({ id: 'site' }), midnight(addDays(start, -31)), midnight(start));
    expect(tesla.createClient).not.toHaveBeenCalled();
    // Reached install: finished, and install already holds data so no boundary is recorded.
    expect(saved.at(-1)).toMatchObject({ siteId: 'site', checkedFrom: '2026-09-01', finished: true, outcome: 'finished' });
    expect(store.recordHistoryStart).not.toHaveBeenCalled();
    expect(summary).toMatchObject({ sitesTouched: 1, sitesFinished: 1, daysFilled: 0, stopped: 'done' });
  });

  it('fetches missing days and moves on once a slice is complete', async () => {
    const { store, saved } = fakeStore([site({ checkedFrom: '2026-08-01', installed: midnight('2026-06-01') })],
      { oldestDataDay: vi.fn(async () => midnight('2026-06-01')) });
    const missing = [{ start: midnight('2026-07-20'), end: midnight('2026-07-21') }];
    const tesla = fakeTesla({
      plan: vi.fn(async (_s, start: Date) => (+start === +midnight('2026-07-01') ? missing : [])),
      fill: vi.fn(async () => result(1, 1)),
    });
    const summary = await run(store, tesla);
    expect(tesla.fill).toHaveBeenCalledWith(client, 'site', midnight('2026-07-01'), midnight('2026-08-01'),
      expect.objectContaining({ maxWindows: SITE_MAX_TESLA_DAYS }));
    expect(summary.daysFilled).toBe(1);
    expect(saved.at(-1)).toMatchObject({ checkedFrom: '2026-06-01', finished: true, failures: 0 });
  });

  it('caps Tesla days per site and resumes from the same cursor', async () => {
    const { store, saved } = fakeStore([site({ checkedFrom: '2026-08-01' })]);
    const tesla = fakeTesla({
      plan: vi.fn(async () => Array.from({ length: 20 }, (_, i) => ({ start: midnight(addDays('2026-07-01', i)), end: midnight(addDays('2026-07-02', i)) }))),
      fill: vi.fn(async () => result(SITE_MAX_TESLA_DAYS, 20, false)),
    });
    const summary = await run(store, tesla);
    expect(tesla.fill).toHaveBeenCalledTimes(1);
    expect(summary.daysFilled).toBe(SITE_MAX_TESLA_DAYS);
    expect(saved.at(-1)).toMatchObject({ checkedFrom: '2026-08-01', finished: false, failures: 0, outcome: 'partial' });
  });

  it('records the first-real-data boundary when the walk reaches install', async () => {
    const { store, saved } = fakeStore([site({ checkedFrom: '2026-06-20', installed: midnight('2026-06-01') })],
      { oldestDataDay: vi.fn(async () => midnight('2026-06-15')) });
    await run(store, fakeTesla());
    expect(store.recordHistoryStart).toHaveBeenCalledWith('site', midnight('2026-06-15'));
    expect(saved.at(-1)).toMatchObject({ finished: true });
  });

  it('starts from a recorded backfill boundary instead of install', async () => {
    const { store, saved } = fakeStore([site({ checkedFrom: '2026-06-20', backfillFrom: midnight('2026-06-10') })],
      { oldestDataDay: vi.fn(async () => midnight('2026-06-10')) });
    const tesla = fakeTesla();
    await run(store, tesla);
    expect(tesla.plan).toHaveBeenCalledWith(expect.anything(), midnight('2026-06-10'), midnight('2026-06-20'));
    expect(saved.at(-1)).toMatchObject({ checkedFrom: '2026-06-10', finished: true });
  });

  it('stops after a long empty run below the oldest data and records that day as the start', async () => {
    const oldest = '2024-03-01';
    const { store, saved } = fakeStore([site({ checkedFrom: oldest, installed: midnight('2016-04-07') })],
      { oldestDataDay: vi.fn(async () => midnight(oldest)) });
    const tesla = fakeTesla();
    await run(store, tesla);
    expect(store.recordHistoryStart).toHaveBeenCalledWith('site', midnight(oldest));
    const last = saved.at(-1)!;
    expect(last).toMatchObject({ finished: true, outcome: 'finished' });
    const walked = Temporal.PlainDate.from(last.checkedFrom).until(oldest).days;
    expect(walked).toBeGreaterThanOrEqual(EMPTY_RUN_STOP_DAYS);
    expect(walked).toBeLessThan(EMPTY_RUN_STOP_DAYS + 31);
  });
});

describe('runBackfillPass failures', () => {
  const missingSite = () => site({ checkedFrom: '2026-08-01' });
  const oneMissing = vi.fn(async () => [{ start: midnight('2026-07-20'), end: midnight('2026-07-21') }]);

  it('leaves the cursor alone when the import lock is busy', async () => {
    const { store, saved } = fakeStore([missingSite()]);
    await run(store, fakeTesla({ plan: oneMissing, fill: vi.fn(async () => result(0, 0, false)) }));
    expect(saved.at(-1)).toMatchObject({ checkedFrom: '2026-08-01', outcome: 'busy', failures: 0, finished: false });
  });

  it('pauses a site with no Tesla tokens for a day', async () => {
    const { store, saved } = fakeStore([missingSite()]);
    await run(store, fakeTesla({ plan: oneMissing, createClient: vi.fn(async () => null) }));
    expect(saved.at(-1)).toMatchObject({ outcome: 'no-tokens', checkedFrom: '2026-08-01' });
    expect(+saved.at(-1)!.nextAttemptAt!).toBe(+NOW + 24 * 3600_000);
  });

  it('backs off a failing slice, then skips it on the third failure', async () => {
    const failing = fakeTesla({ plan: oneMissing, fill: vi.fn(async () => { throw new Error('Tesla 500'); }) });
    const first = fakeStore([missingSite()]);
    await run(first.store, failing);
    expect(first.saved.at(-1)).toMatchObject({ outcome: 'failed', failures: 1, checkedFrom: '2026-08-01' });
    expect(first.saved.at(-1)!.nextAttemptAt).not.toBeNull();

    const third = fakeStore([site({ checkedFrom: '2026-08-01', failures: 2 })]);
    await run(third.store, failing);
    expect(third.saved[0]).toMatchObject({ outcome: 'skipped-stuck', failures: 0, checkedFrom: '2026-07-01' });
  });

  it('logs a slice failure so the failure is visible in Axiom', async () => {
    mocks.logEvent.mockClear();
    const failing = fakeTesla({ plan: oneMissing, fill: vi.fn(async () => { throw new Error('Tesla 500'); }) });
    const { store } = fakeStore([missingSite()]);
    await run(store, failing);
    expect(mocks.logEvent).toHaveBeenCalledWith('warn', 'cron.backfill-history.site-failed',
      expect.objectContaining({ siteId: 'site', error: expect.any(Error) }));
  });

  it('does not log a slice failure that is actually the I/O deadline', async () => {
    mocks.logEvent.mockClear();
    const { IoDeadlineError } = await import('../io-deadline');
    const { store } = fakeStore([missingSite()]);
    const failing = fakeTesla({ plan: oneMissing, fill: vi.fn(async () => { throw new IoDeadlineError(); }) });
    await run(store, failing);
    expect(mocks.logEvent).not.toHaveBeenCalled();
  });

  it('pauses the account on a 429 and skips its other sites this run', async () => {
    const retryAt = new Date(+NOW + 600_000);
    const { store, saved } = fakeStore([
      missingSite(), site({ siteId: 'site-2', checkedFrom: '2026-08-01' }), site({ siteId: 'other', connectionUserId: 'u2', checkedFrom: '2026-08-01' }),
    ]);
    const fill = vi.fn(async (_c: TeslaClient, siteId: string) => {
      if (siteId === 'site') throw new TeslaRateLimitError(retryAt, 'header');
      return result(1, 1);
    });
    const summary = await run(store, fakeTesla({ plan: oneMissing, fill }));
    expect(store.setUserRetryAfter).toHaveBeenCalledWith('user', retryAt);
    expect(fill).not.toHaveBeenCalledWith(client, 'site-2', expect.anything(), expect.anything(), expect.anything());
    expect(fill).toHaveBeenCalledWith(client, 'other', expect.anything(), expect.anything(), expect.anything());
    expect(saved.find(s => s.siteId === 'site')).toMatchObject({ outcome: 'rate-limited', checkedFrom: '2026-08-01' });
    expect(summary.sites.map(s => s.siteId)).toEqual(['site', 'other']);
  });

  it('records an unexpected site error, backs it off and carries on with the next site', async () => {
    const { store, saved } = fakeStore([missingSite(), site({ siteId: 'site-2', connectionUserId: 'u2', checkedFrom: '2026-08-01' })]);
    const plan = vi.fn(async (s: { id: string }) => {
      if (s.id === 'site') throw new Error('coverage query timed out');
      return [];
    });
    const summary = await run(store, fakeTesla({ plan }));
    expect(saved.find(s => s.siteId === 'site')).toMatchObject({ outcome: 'failed', failures: 1, checkedFrom: '2026-08-01' });
    expect(saved.find(s => s.siteId === 'site')!.nextAttemptAt).not.toBeNull();
    expect(summary.sites.map(s => [s.siteId, s.outcome])).toEqual([['site', 'failed'], ['site-2', 'finished']]);
  });

  it('stops the run at the I/O deadline instead of counting failures', async () => {
    const { IoDeadlineError } = await import('../io-deadline');
    const { store } = fakeStore([missingSite()]);
    await expect(run(store, fakeTesla({ plan: vi.fn(async () => { throw new IoDeadlineError(); }) })))
      .rejects.toBeInstanceOf(IoDeadlineError);
  });

  it('stops starting sites when the run budget is spent', async () => {
    const { store } = fakeStore([missingSite(), site({ siteId: 'site-2', checkedFrom: '2026-08-01' })]);
    let t = NOW.getTime();
    // The first site's Tesla fill takes 33 s of the 35 s budget.
    const fill = vi.fn(async () => { t += 33_000; return result(1, 1); });
    const summary = await run(store, fakeTesla({ plan: oneMissing, fill }), () => new Date(t));
    expect(summary.stopped).toBe('budget');
    expect(summary.sites.map(s => s.siteId)).toEqual(['site']);
  });
});

/**
 * A site whose day records persist between runs: `plan` returns the days without a record, `fill` asks
 * `tesla(day)` for each (newest first, up to the cap) and stores what it answers. Progress carries over.
 */
function world(opts: { install: string; startedFrom: string; stored: Record<string, 'data' | 'empty'>;
  tesla: (day: string, attempt: number) => 'data' | 'empty' | 'fail' }) {
  const days = new Map(Object.entries(opts.stored));
  const attempts = new Map<string, number>();
  let current = site({ installed: midnight(opts.install), checkedFrom: opts.startedFrom, startedFrom: opts.startedFrom });
  const dayKey = (d: Date) => formatSiteDate(d, tz);
  const between = (start: Date, end: Date) => {
    const out: string[] = [];
    for (let d = dayKey(start); d < dayKey(end); d = addDays(d, 1)) out.push(d);
    return out;
  };
  const { store, saved } = fakeStore([], {
    findSites: vi.fn(async () => (current.checkedFrom === 'done' ? [] : [current])),
    oldestDataDay: vi.fn(async () => {
      const data = [...days].filter(([, v]) => v === 'data').map(([k]) => k).sort();
      return data.length ? midnight(data[0]) : null;
    }),
    dayCounts: vi.fn(async (_siteId: string, start: Date, end: Date) => {
      const range = between(start, end);
      return { records: range.filter(d => days.has(d)).length, empty: range.filter(d => days.get(d) === 'empty').length };
    }),
  });
  vi.mocked(store.saveProgress).mockImplementation(async (siteId, p) => {
    saved.push({ siteId, ...p });
    current = { ...current, checkedFrom: p.finished ? 'done' : p.checkedFrom, startedFrom: p.startedFrom, failures: p.failures, revisits: p.revisits };
  });
  const tesla = fakeTesla({
    plan: vi.fn(async (_s, start: Date, end: Date) =>
      between(start, end).filter(d => !days.has(d)).map(d => ({ start: midnight(d), end: midnight(addDays(d, 1)) }))),
    fill: vi.fn(async (_c, _id, start: Date, end: Date, budget: { maxWindows: number }) => {
      const todo = between(start, end).filter(d => !days.has(d)).reverse().slice(0, budget.maxWindows);
      let ok = 0;
      for (const d of todo) {
        const n = (attempts.get(d) ?? 0) + 1;
        attempts.set(d, n);
        const answer = opts.tesla(d, n);
        if (answer === 'fail') continue;
        days.set(d, answer);
        ok++;
      }
      if (todo.length > 0 && ok === 0) throw new Error('All import windows failed');
      const total = between(start, end).filter(d => !days.has(d)).length + ok;
      return result(ok, total, ok === total);
    }),
  });
  return { store, saved, tesla, days, finished: () => current.checkedFrom === 'done' };
}

describe('runBackfillPass first-real-data boundary', () => {
  const oldest = '2024-03-01';
  const stored = Object.fromEntries(Array.from({ length: 5 }, (_, i) => [addDays(oldest, i), 'data' as const]));
  const startedFrom = addDays(oldest, 5);

  it('never records a boundary or finishes cleanly when Tesla keeps failing below the oldest data', async () => {
    const w = world({ install: '2023-09-01', startedFrom, stored, tesla: () => 'fail' });
    for (let i = 0; i < 200 && !w.finished(); i++) await run(w.store, w.tesla);
    expect(w.finished()).toBe(true);
    expect(w.store.recordHistoryStart).not.toHaveBeenCalled();
    // Skipped slices never count as empty, so the walk goes to install and revisits before giving up.
    expect(w.saved.filter(s => s.outcome === 'revisit')).toHaveLength(MAX_REVISITS);
    expect(w.saved.filter(s => s.finished).map(s => s.outcome)).toEqual(['finished-unverified']);
  });

  it('does not stop on a long run of skipped slices below the oldest data', async () => {
    const w = world({ install: '2016-04-07', startedFrom, stored, tesla: () => 'fail' });
    for (let i = 0; i < 12; i++) await run(w.store, w.tesla);
    expect(w.saved.some(s => s.outcome === 'skipped-stuck')).toBe(true);
    expect(w.saved.some(s => s.finished)).toBe(false);
    expect(w.store.recordHistoryStart).not.toHaveBeenCalled();
  });

  it('stops after 60 days Tesla confirmed empty and records the oldest data as the start', async () => {
    const w = world({ install: '2016-04-07', startedFrom, stored, tesla: () => 'empty' });
    for (let i = 0; i < 20 && !w.finished(); i++) await run(w.store, w.tesla);
    expect(w.finished()).toBe(true);
    expect(w.store.recordHistoryStart).toHaveBeenCalledWith('site', midnight(oldest));
    expect(w.saved.at(-1)).toMatchObject({ outcome: 'finished' });
    expect(w.days.size).toBeLessThan(5 + EMPTY_RUN_STOP_DAYS + 31);
  });

  it('retries a skipped slice on a revisit and records the boundary once Tesla answers', async () => {
    // Pre-provisioning gap: install 2024-02-01, data from 03-01; the gap's days fail three times first.
    const w = world({ install: '2024-02-01', startedFrom, stored, tesla: (_d, attempt) => (attempt <= 3 ? 'fail' : 'empty') });
    for (let i = 0; i < 40 && !w.finished(); i++) await run(w.store, w.tesla);
    expect(w.saved.some(s => s.outcome === 'skipped-stuck')).toBe(true);
    expect(w.saved.some(s => s.outcome === 'revisit')).toBe(true);
    expect(w.store.recordHistoryStart).toHaveBeenCalledWith('site', midnight(oldest));
    expect(w.saved.at(-1)).toMatchObject({ outcome: 'finished', finished: true });
  });

  it.each([
    ['no tokens', { createClient: vi.fn(async () => null) }],
    ['a 429', { fill: vi.fn(async () => { throw new TeslaRateLimitError(new Date(+NOW + 60_000), 'header'); }) }],
  ])('never moves the cursor or finishes on %s', async (_name, overrides) => {
    const w = world({ install: '2016-04-07', startedFrom, stored, tesla: () => 'empty' });
    const tesla = { ...w.tesla, ...overrides };
    for (let i = 0; i < 10; i++) await run(w.store, tesla);
    expect(new Set(w.saved.map(s => s.checkedFrom))).toEqual(new Set([startedFrom]));
    expect(w.saved.some(s => s.finished)).toBe(false);
    expect(w.store.recordHistoryStart).not.toHaveBeenCalled();
  });
});
