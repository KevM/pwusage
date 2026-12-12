import { flushLogEvents, logEvent, observeRoute, setLogContext } from '@/lib/observability';
export const dynamic = 'force-dynamic';
export const runtime = 'nodejs';
// Hobby caps maxDuration at 60 s. The pass stops starting new work at 40 s; the
// I/O deadline cancels whatever is still running at 50 s.
export const maxDuration = 60;

import { NextRequest, NextResponse } from 'next/server';
import { pool } from '@/lib/db';
import { recordArchivePass } from '@/lib/history-archive/archive-schedule';
import { assertBucketMatchesDatabase } from '@/lib/history-archive/bucket-guard';
import { archiveKeyPrefix, archiveSiteAllowlist, historyArchiveEnabled, objectStoreFromEnv, yearRollupEnabled } from '@/lib/history-archive/config';
import { defaultHealDeps } from '@/lib/history-archive/heal-before-archive';
import { runArchivePass } from '@/lib/history-archive/run-archive-pass';
import { withIoDeadline } from '@/lib/io-deadline';

const HARD_DEADLINE_MS = 50_000;
const BUDGET_MS = 40_000;

async function handleGET(request: NextRequest) {
  const cronSecret = process.env.CRON_SECRET;
  if (!cronSecret || request.headers.get('authorization') !== `Bearer ${cronSecret}`) {
    return NextResponse.json({ error: 'Unauthorized' }, { status: 401 });
  }
  try {
    const objects = historyArchiveEnabled() ? objectStoreFromEnv() : null;
    if (!objects) return NextResponse.json({ success: true, stopped: 'disabled' });
    await assertBucketMatchesDatabase(pool, objects, archiveKeyPrefix());
    logEvent('info', 'cron.archive-history.started');
    flushLogEvents();
    const siteIds = archiveSiteAllowlist();
    const summary = await withIoDeadline(HARD_DEADLINE_MS, () => runArchivePass(
      { pool, objects, heal: defaultHealDeps(pool), prefix: archiveKeyPrefix(), now: () => new Date() },
      { siteIds, rollup: yearRollupEnabled(), budgetMs: BUDGET_MS },
    ));
    if (siteIds) setLogContext({ siteIds });
    logEvent('info', 'cron.archive-history.completed', { ...summary });
    // The hourly pg_cron gate (archive_history_due) skips the app until this says to run again or
    // the database shows new work. A failed write keeps the old time; the summary still stands.
    await recordArchivePass(pool, summary).catch(error => logEvent('warn', 'cron.archive-history.schedule-failed', { error }));
    return NextResponse.json({ success: true, ...summary });
  } catch (e) {
    logEvent('error', 'cron.archive-history.failed', { error: e });
    return NextResponse.json({ error: 'History archive unavailable' }, { status: 503 });
  }
}

export const GET = observeRoute('/api/cron/archive-history', handleGET);
