import { NextRequest, NextResponse } from 'next/server';
import { getCurrentUser, verifySiteAccess } from '@/lib/auth-checks';
import { observeRoute } from '@/lib/observability';
import { readSolarAnalysis, recordSolarAnalysisDemand } from '@/lib/solar-analysis-repo';

export const dynamic = 'force-dynamic';

export function GET(req: NextRequest, context: { params: Promise<{ id: string }> }) {
    return observeRoute('/api/site/[id]/solar-analysis', async () => {
        const { id } = await context.params;
        const headers = { 'Cache-Control': 'private, no-store' };
        if (!(await getCurrentUser()) || !(await verifySiteAccess(id))) {
            return NextResponse.json({ error: 'Unauthorized' }, { status: 401, headers });
        }
        const [snapshot] = await Promise.all([readSolarAnalysis(id), recordSolarAnalysisDemand(id)]);
        return NextResponse.json({ snapshot }, { headers });
    })(req);
}
