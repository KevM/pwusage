import { NextRequest, NextResponse } from 'next/server';
import { withIoDeadline } from '@/lib/io-deadline';
import { errorFields, flushLogEvents, logEvent, observeRoute, setLogContext } from '@/lib/observability';
import { refreshDueSolarForecasts } from '@/lib/solar-forecast-service';

export const dynamic = 'force-dynamic';
export const runtime = 'nodejs';
export const maxDuration = 60;

const HARD_DEADLINE_MS = 50_000;

async function handleCron(request: NextRequest) {
  const cronSecret = process.env.CRON_SECRET;
  if (!cronSecret || request.headers.get('authorization') !== `Bearer ${cronSecret}`) {
    return NextResponse.json({ error: 'Unauthorized' }, { status: 401 });
  }

  try {
    logEvent('info', 'cron.solar-forecasts.started');
    flushLogEvents();
    const summary = await withIoDeadline(HARD_DEADLINE_MS, () =>
      refreshDueSolarForecasts({ maxTimeMs: 40_000, maxSites: 10 }),
    );
    setLogContext({ siteIds: summary.sites.map(site => site.siteId) });
    logEvent('info', 'cron.solar-forecasts.completed', {
      checked: summary.checked,
      refreshed: summary.refreshed,
      ...(summary.stopped ? { stopped: summary.stopped } : {}),
      sites: summary.sites,
    });
    flushLogEvents();
    return NextResponse.json({ success: true, ...summary });
  } catch (error) {
    logEvent('error', 'cron.solar-forecasts.failed', { error: errorFields(error) });
    flushLogEvents();
    return NextResponse.json({ error: 'Solar forecasts unavailable' }, { status: 503 });
  }
}

export const GET = observeRoute('/api/cron/solar-forecasts', handleCron);
export const POST = observeRoute('/api/cron/solar-forecasts', handleCron);
