'use client';

import Link from 'next/link';
import { Card, CardContent, CardHeader, CardTitle } from '@/components/ui/Card';
import type { EvCalendarForecastDTO } from '@/lib/ev-calendar/ev-calendar-forecast-service';
import {
    formatBillPlannedEvFunding,
    formatBillPlannedEvHeadline,
    formatCharge1Summary,
    formatCharge2Summary,
} from '@/lib/ev-calendar/forecast-presentation';

interface BillPlannedEvCalloutProps {
    siteId: string;
    forecast: EvCalendarForecastDTO;
}

/**
 * Headless Bill Outlook callout showing per-charge totals only (never per-trip distances,
 * addresses, or coordinates per DPLA Attachment 6 §2.4). Never adds on top of the headline
 * projected bill total, which already includes typical past EV charging in the 28-day baseline.
 */
export function BillPlannedEvCallout({ siteId, forecast }: BillPlannedEvCalloutProps) {
    if (!forecast.hasCalendars || !forecast.billSummary.hasPlannedCharges) {
        return null;
    }

    return (
        <Card>
            <CardHeader className="pb-2">
                <div className="flex flex-wrap items-center justify-between gap-2">
                    <CardTitle className="text-base">Planned EV Charging</CardTitle>
                    <Link
                        tabIndex={0}
                        href={`/site/${encodeURIComponent(siteId)}?view=smart-shift`}
                        className="text-xs font-medium text-blue-700 hover:underline dark:text-blue-300"
                    >
                        View in Smart Shift →
                    </Link>
                </div>
            </CardHeader>
            <CardContent className="space-y-2 text-sm">
                <p className="font-medium text-slate-900 dark:text-slate-100">
                    {formatBillPlannedEvHeadline(forecast.billSummary)}
                </p>
                <p className="text-slate-700 dark:text-slate-300">
                    {formatBillPlannedEvFunding(forecast.billSummary)}
                </p>
                <ul className="space-y-1 text-xs text-slate-600 dark:text-slate-300">
                    {forecast.vehicles.map(vehicle => (
                        <li key={vehicle.vehicleJobId}>
                            {vehicle.charge1 ? (
                                <span>
                                    {vehicle.vehicleName} · {formatCharge1Summary(
                                        vehicle.charge1,
                                        forecast.generatedAt,
                                        forecast.timeZone,
                                        forecast.currencyCode,
                                    )}
                                </span>
                            ) : null}
                            {vehicle.charge2 ? (
                                <span className="block text-slate-500 dark:text-slate-400">
                                    {vehicle.vehicleName} · {formatCharge2Summary(
                                        vehicle.charge2,
                                        forecast.generatedAt,
                                        forecast.timeZone,
                                    )}
                                </span>
                            ) : null}
                        </li>
                    ))}
                </ul>
                <p className="text-xs text-slate-500 dark:text-slate-400">
                    Shown separately from the projected bill above so regular home charging isn’t counted twice.
                </p>
            </CardContent>
        </Card>
    );
}
