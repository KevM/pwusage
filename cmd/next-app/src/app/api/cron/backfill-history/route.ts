import { flushLogEvents, logEvent, observeRoute, setLogContext } from '@/lib/observability';
export const dynamic = 'force-dynamic';
export const runtime = 'nodejs';
// Hobby caps maxDuration at 60 s. The pass stops starting sites at 35 s; the
// I/O deadline cancels a Tesla fetch that is still running at 50 s.
export const maxDuration = 60;

import { NextRequest, NextResponse } from 'next/server';
import { pool } from '@/lib/db';
import { createBackfillStore, defaultBackfillTesla, runBackfillPass } from '@/lib/history-archive/backfill-history';
import { backfillMaxDbBytes, backfillSiteAllowlist, historyArchiveEnabled, historyBackfillEnabled, objectStoreFromEnv } from '@/lib/history-archive/config';
import { withIoDeadline } from '@/lib/io-deadline';

const HARD_DEADLINE_MS = 50_000;
const BUDGET_MS = 35_000;

/**
 * Walks site history back to install (src/lib/history-archive/backfill-history.ts). A no-op unless
 * HISTORY_BACKFILL_ENABLED is on and the archive can move the filled days to R2; the pass itself
 * refuses a dev-marked database.
 */
async function handleGET(request: NextRequest) {
  const cronSecret = process.env.CRON_SECRET;
  if (!cronSecret || request.headers.get('authorization') !== `Bearer ${cronSecret}`) {
    return NextResponse.json({ error: 'Unauthorized' }, { status: 401 });
  }
  if (!historyBackfillEnabled() || !historyArchiveEnabled() || !objectStoreFromEnv()) {
    return NextResponse.json({ success: true, stopped: 'disabled' });
  }
  try {
    logEvent('info', 'cron.backfill-history.started');
    flushLogEvents();
    const startedAt = Date.now();
    const summary = await withIoDeadline(HARD_DEADLINE_MS, () => runBackfillPass(
      { store: createBackfillStore(pool), tesla: defaultBackfillTesla(), now: () => new Date(), maxDbBytes: backfillMaxDbBytes() },
      { siteIds: backfillSiteAllowlist(), budgetMs: BUDGET_MS },
    ));
    setLogContext({ siteIds: summary.sites.map(s => s.siteId) });
    logEvent('info', 'cron.backfill-history.completed', { ...summary, durationMs: Date.now() - startedAt });
    return NextResponse.json({ success: true, ...summary });
  } catch (e) {
    logEvent('error', 'cron.backfill-history.failed', { error: e });
    return NextResponse.json({ error: 'History backfill unavailable' }, { status: 503 });
  }
}

export const GET = observeRoute('/api/cron/backfill-history', handleGET);
