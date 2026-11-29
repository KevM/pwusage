import { NextRequest, NextResponse } from 'next/server';
import { verifySiteAccess } from '@/lib/auth-checks';
import { observeRoute, setLogContext } from '@/lib/observability';
import { SiteRepo } from '@/lib/site-repo';
import { SolarLayoutRepo } from '@/lib/solar-layout-repo';
import { composeSolarSystemBody, readSolarSystemRows, solarSystemEtag } from '@/lib/solar-system-body';

export const dynamic = 'force-dynamic';

const json = (body: unknown, status = 200) =>
  NextResponse.json(body, { status, headers: { 'Cache-Control': 'private, no-store, max-age=0' } });

const stripWeak = (tag: string) => (tag.startsWith('W/') ? tag.slice(2) : tag);

function matchesIfNoneMatch(header: string | null, etag: string): boolean {
  if (!header) return false;
  const current = stripWeak(etag);
  return header
    .split(',')
    .map(part => part.trim())
    .some(part => part === '*' || stripWeak(part) === current);
}

export function GET(req: NextRequest, context: { params: Promise<{ id: string }> }) {
  return observeRoute('/api/site/[id]/solar-system', async () => {
    const { id: siteId } = await context.params;
    setLogContext({ siteId });
    if (!(await verifySiteAccess(siteId))) {
      return json({ error: 'Unauthorized' }, 401);
    }

    const site = await new SiteRepo().getSite(siteId);
    if (!site) {
      return json({ error: 'Site not found' }, 404);
    }

    const ackReveal = req.nextUrl.searchParams.get('ackReveal') === '1';
    const rows = await readSolarSystemRows(site);
    if (ackReveal && rows.solarLayout?.revealOwed) {
      await new SolarLayoutRepo().acknowledgeReveal(siteId);
      rows.solarLayout = { ...rows.solarLayout, revealOwed: false };
    }

    const body = composeSolarSystemBody(site, rows);
    const etag = solarSystemEtag(body);
    const headers = { ETag: etag, 'Cache-Control': 'private, no-cache' };
    if (matchesIfNoneMatch(req.headers.get('if-none-match'), etag)) {
      return new NextResponse(null, { status: 304, headers });
    }
    return NextResponse.json(body, { status: 200, headers });
  })(req);
}
