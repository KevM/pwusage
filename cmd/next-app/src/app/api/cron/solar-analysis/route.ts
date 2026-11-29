import { NextRequest, NextResponse } from 'next/server';
import { withIoDeadline } from '@/lib/io-deadline';
import { observeRoute } from '@/lib/observability';
import { refreshNextSolarAnalysis } from '@/lib/solar-analysis-service';

export const dynamic = 'force-dynamic';
export const runtime = 'nodejs';
export const maxDuration = 60;

export const GET = observeRoute('/api/cron/solar-analysis', async (request: NextRequest) => {
    const secret = process.env.CRON_SECRET;
    if (!secret || request.headers.get('authorization') !== `Bearer ${secret}`) {
        return NextResponse.json({ error: 'Unauthorized' }, { status: 401 });
    }
    const refreshed = await withIoDeadline(45_000, () => refreshNextSolarAnalysis());
    return NextResponse.json({ refreshed });
});
