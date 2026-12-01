import { Temporal } from '@js-temporal/polyfill';
import { formatSiteDate } from './date-utils';

/** The first site-local day that can hold data: installation, or the backfill boundary when it is later. */
export function siteHistoryStart(installed: Date, backfillFrom: Date | null, timeZone: string): Temporal.PlainDate {
    const install = Temporal.PlainDate.from(formatSiteDate(installed, timeZone));
    if (!backfillFrom) return install;
    const boundary = Temporal.PlainDate.from(formatSiteDate(backfillFrom, timeZone));
    return Temporal.PlainDate.compare(boundary, install) > 0 ? boundary : install;
}
