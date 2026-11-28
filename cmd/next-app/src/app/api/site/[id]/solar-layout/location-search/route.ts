import { NextRequest, NextResponse } from 'next/server';
import { verifySiteAccess } from '@/lib/auth-checks';
import { searchLocations } from '@/lib/location-search';
import { observeRoute, setLogContext } from '@/lib/observability';

export const dynamic = 'force-dynamic';

const json = (body: unknown, status = 200) =>
  NextResponse.json(body, { status, headers: { 'Cache-Control': 'private, no-store, max-age=0' } });

export function GET(req: NextRequest, context: { params: Promise<{ id: string }> }) {
  return observeRoute('/api/site/[id]/solar-layout/location-search', async () => {
    const { id: siteId } = await context.params;
    setLogContext({ siteId });
    if (!(await verifySiteAccess(siteId))) {
      return json({ error: 'Unauthorized' }, 401);
    }

    const query = req.nextUrl.searchParams.get('q') ?? '';
    if (query.trim().length < 2) {
      return json({ results: [] }, 200);
    }

    try {
      const results = await searchLocations(query);
      return json({ results }, 200);
    } catch {
      return json({ error: 'Location search unavailable' }, 502);
    }
  })(req);
}
