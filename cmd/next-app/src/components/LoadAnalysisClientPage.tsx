'use client';

import React, { useState, useEffect } from 'react';
import NILMChart, { type HistoryPowerPoint } from '@/components/NILMChart';
import { DateNavigator, DateNavigatorButton, DateNavigatorContent, DateNavigatorLabel } from '@/components/ui/DateNavigator';
import { Card, CardContent, CardHeader, CardTitle } from '@/components/ui/Card';
import { Alert, AlertDescription } from '@/components/ui/Alert';
import { Spinner } from '@/components/ui/Spinner';
import { useSearchParams, useRouter, usePathname } from 'next/navigation';
import { todayDateStrInTimeZone } from '@/lib/format-utils';
import { useDeferredCommit } from '@/lib/use-deferred-commit';
import { HISTORY_CHANGED_EVENT, changedDaysTouchDate, type HistoryChangedDetail } from '@/lib/data-sync-client';
import { historyDaysUrl, historyPickerMinDate, neighbourHistoryDaysUrls } from '@/lib/history-days-urls';
import { energyToAveragePower } from '@/lib/energy-utils';
import type { DayEnergyTotals, DayRecordJson } from '@/lib/day-records';

interface LoadAnalysisClientPageProps {
    siteId: string;
    siteName: string;
    defaultDate?: string;
    siteTimezone: string;
    /** First date the picker offers (YYYY-MM-DD): the site's install day. */
    earliestDate: string;
    displayMode: 'SITE' | 'BROWSER';
}

interface SiteDaysResponse {
    version: number;
    timeZone: string;
    days: DayRecordJson[];
    nextFrom: string | null;
    /** First site-local day that can hold data; Tesla has nothing before it. */
    historyStart?: string;
}

const SLOT_MS = 5 * 60 * 1000;

function mapDayRecordToPowerPoints(day: DayRecordJson | undefined): HistoryPowerPoint[] {
    if (!day) return [];
    const startMs = Date.parse(day.dayStart);
    if (!Number.isFinite(startMs)) return [];
    const loadWh = day.loadWh ?? [];
    const solarWh = day.solarWh ?? [];
    const gridWh = day.gridWh ?? [];
    const batteryWh = day.batteryWh ?? [];
    const batterySoc = day.batterySoc ?? [];
    const slotCount = Math.max(loadWh.length, solarWh.length, gridWh.length, batteryWh.length);
    const points: HistoryPowerPoint[] = [];

    for (let i = 0; i < slotCount; i++) {
        const load = loadWh[i] ?? null;
        const solar = solarWh[i] ?? null;
        const grid = gridWh[i] ?? null;
        const battery = batteryWh[i] ?? null;
        if (load === null && solar === null && grid === null && battery === null) continue;
        points.push({
            timestamp: new Date(startMs + i * SLOT_MS).toISOString(),
            powerWatts: energyToAveragePower(load ?? 0, 5),
            solarWatts: energyToAveragePower(solar ?? 0, 5),
            gridWatts: energyToAveragePower(grid ?? 0, 5),
            batteryWatts: energyToAveragePower(battery ?? 0, 5),
            batterySoc: batterySoc[i] ?? null,
        });
    }

    return points;
}

function roundTenths(value: number): number {
    return Math.round(value * 10) / 10;
}

function browserDayBoundsMs(date: string): { startMs: number; endMs: number } | null {
    const parts = date.split('-').map(Number);
    if (parts.length !== 3 || parts.some(Number.isNaN)) return null;
    const [y, m, d] = parts;
    return {
        startMs: new Date(y, m - 1, d, 0, 0, 0, 0).getTime(),
        endMs: new Date(y, m - 1, d + 1, 0, 0, 0, 0).getTime(),
    };
}

function mapDaysToHistoryView(
    days: DayRecordJson[],
    date: string,
    displayMode: 'SITE' | 'BROWSER',
): { points: HistoryPowerPoint[]; status: DayRecordJson['status'] | null; totals: DayEnergyTotals | null } {
    if (displayMode === 'SITE') {
        const day = days.find(d => d.day === date) ?? days[0];
        return {
            points: mapDayRecordToPowerPoints(day),
            status: day?.status ?? null,
            totals: day?.totals ?? null,
        };
    }

    const bounds = browserDayBoundsMs(date);
    if (!bounds) {
        return { points: [], status: null, totals: null };
    }

    const points: HistoryPowerPoint[] = [];
    let solarWh = 0;
    let loadWh = 0;
    let importWh = 0;
    let exportWh = 0;
    let chargeWh = 0;
    let dischargeWh = 0;

    for (const day of days) {
        const startMs = Date.parse(day.dayStart);
        if (!Number.isFinite(startMs)) continue;
        const loadArr = day.loadWh ?? [];
        const solarArr = day.solarWh ?? [];
        const gridArr = day.gridWh ?? [];
        const batteryArr = day.batteryWh ?? [];
        const socArr = day.batterySoc ?? [];
        const slotCount = Math.max(loadArr.length, solarArr.length, gridArr.length, batteryArr.length);

        for (let i = 0; i < slotCount; i++) {
            const slotMs = startMs + i * SLOT_MS;
            if (slotMs < bounds.startMs || slotMs >= bounds.endMs) continue;
            const load = loadArr[i] ?? null;
            const solar = solarArr[i] ?? null;
            const grid = gridArr[i] ?? null;
            const battery = batteryArr[i] ?? null;
            if (load === null && solar === null && grid === null && battery === null) continue;
            points.push({
                timestamp: new Date(slotMs).toISOString(),
                powerWatts: energyToAveragePower(load ?? 0, 5),
                solarWatts: energyToAveragePower(solar ?? 0, 5),
                gridWatts: energyToAveragePower(grid ?? 0, 5),
                batteryWatts: energyToAveragePower(battery ?? 0, 5),
                batterySoc: socArr[i] ?? null,
            });
            solarWh += solar ?? 0;
            loadWh += load ?? 0;
            if (grid !== null) {
                if (grid >= 0) importWh += grid;
                else exportWh += -grid;
            }
            if (battery !== null) {
                if (battery >= 0) chargeWh += battery;
                else dischargeWh += -battery;
            }
        }
    }

    points.sort((a, b) => new Date(a.timestamp).getTime() - new Date(b.timestamp).getTime());

    const centerDay = days.find(d => d.day === date) ?? days[0];
    const hasGapped = days.some(d => d.status === 'gapped');
    const status: DayRecordJson['status'] | null = hasGapped ? 'gapped' : (centerDay?.status ?? null);
    const totals: DayEnergyTotals | null = points.length > 0
        ? {
            solarWh: roundTenths(solarWh),
            loadWh: roundTenths(loadWh),
            importWh: roundTenths(importWh),
            exportWh: roundTenths(exportWh),
            chargeWh: roundTenths(chargeWh),
            dischargeWh: roundTenths(dischargeWh),
        }
        : (centerDay?.totals ?? null);

    return { points, status, totals };
}

/**
 * Warm the browser cache with a neighbouring date's read. The body is read to the end so the browser
 * stores the whole response; failures are ignored (the navigation simply fetches again).
 */
function prefetchDays(url: string): void {
    fetch(url)
        .then(res => (res.ok ? res.arrayBuffer() : null))
        .catch(() => undefined);
}

function formatYmd(ymd: string): string {
    const [y, m, d] = ymd.split('-').map(Number);
    return new Intl.DateTimeFormat('en-US', { month: 'short', day: 'numeric', year: 'numeric', timeZone: 'UTC' })
        .format(new Date(Date.UTC(y, m - 1, d)));
}

/** The chart's empty-state message for a day, given the site's history start (YYYY-MM-DD). */
export function emptyMessageForDay(status: DayRecordJson['status'] | null, date: string, historyStart: string | null): string {
    switch (status) {
        case 'empty':
            return 'No energy readings were recorded by Tesla for this day.';
        case 'missing':
            if (historyStart && date < historyStart) {
                return `Tesla has no history for this day. History for this system starts ${formatYmd(historyStart)}.`;
            }
            return 'History for this day has not been imported yet.';
        case 'open':
            return 'Waiting for today’s first energy readings.';
        default:
            return 'No graph data available to display.';
    }
}

function formatKwh(wh: number): string {
    return `${(wh / 1000).toFixed(1)} kWh`;
}

export default function LoadAnalysisClientPage({ siteId, defaultDate, siteTimezone, earliestDate, displayMode }: LoadAnalysisClientPageProps) {
    const router = useRouter();
    const pathname = usePathname();
    const searchParams = useSearchParams();

    const initialDate = searchParams.get('date') || defaultDate || todayDateStrInTimeZone(siteTimezone);

    const [date, setDate] = useState<string>(initialDate);
    const minDate = historyPickerMinDate(earliestDate, displayMode);

    // Sync state with URL using the render-phase pattern:
    // https://react.dev/reference/react/useState#storing-information-from-previous-renders
    const [syncedSearchDate, setSyncedSearchDate] = useState<string | null>(searchParams.get('date'));
    const currentSearchDate = searchParams.get('date');
    if (currentSearchDate !== syncedSearchDate) {
        setSyncedSearchDate(currentSearchDate);
        if (currentSearchDate && currentSearchDate !== date) {
            setDate(currentSearchDate);
        }
    }

    const updateUrl = (newDate: string) => {
        const params = new URLSearchParams(searchParams);
        params.set('date', newDate);
        router.push(`${pathname}?${params.toString()}`);
    };

    const [loadedKey, setLoadedKey] = useState<string | null>(null);
    const [data, setData] = useState<HistoryPowerPoint[]>([]);
    const [dayStatus, setDayStatus] = useState<DayRecordJson['status'] | null>(null);
    const [historyStart, setHistoryStart] = useState<string | null>(null);
    const [totals, setTotals] = useState<DayEnergyTotals | null>(null);
    const requestKey = `${siteId}|${date}|${displayMode}`;
    const loading = loadedKey !== requestKey;

    const displayDateStr = React.useMemo(() => {
        const [y, m, d] = date.split('-').map(Number);
        const dt = new Date(y, m - 1, d, 12, 0, 0);
        return new Intl.DateTimeFormat('en-US', {
            weekday: 'short', month: 'short', day: 'numeric', year: 'numeric',
            timeZone: displayMode === 'SITE' ? siteTimezone : undefined,
        }).format(dt);
    }, [date, siteTimezone, displayMode]);

    const isToday = React.useMemo(() => {
        const now = new Date();
        const todayStr = new Intl.DateTimeFormat('en-CA', {
            timeZone: displayMode === 'SITE' ? siteTimezone : undefined,
            year: 'numeric', month: '2-digit', day: '2-digit',
        }).format(now);
        return date === todayStr;
    }, [date, siteTimezone, displayMode]);

    const isDarkMode = React.useSyncExternalStore(
        (onStoreChange) => {
            const darkThemeMq = window.matchMedia('(prefers-color-scheme: dark)');
            darkThemeMq.addEventListener('change', onStoreChange);
            return () => darkThemeMq.removeEventListener('change', onStoreChange);
        },
        () => window.matchMedia('(prefers-color-scheme: dark)').matches,
        () => false,
    );

    // Re-reads after a sync or for today's live refresh: always revalidate, never reuse a cached copy.
    const fetchData = React.useCallback(async (showLoading = true) => {
        if (!siteId) return;
        if (showLoading) setLoadedKey(null);
        try {
            const url = historyDaysUrl(siteId, date, displayMode);
            const res = await fetch(url, { cache: 'no-cache' });
            if (!res.ok) throw new Error('Failed to fetch day records');
            const json = await res.json() as SiteDaysResponse;
            const view = mapDaysToHistoryView(json.days ?? [], date, displayMode);
            setData(view.points);
            setDayStatus(view.status);
            setHistoryStart(json.historyStart ?? null);
            setTotals(view.totals);
        } catch (err) {
            console.error(err);
        } finally {
            setLoadedKey(`${siteId}|${date}|${displayMode}`);
        }
    }, [siteId, date, displayMode]);

    useEffect(() => {
        if (!siteId) return;
        let cancelled = false;
        const url = historyDaysUrl(siteId, date, displayMode);
        fetch(url)
            .then((res) => {
                if (!res.ok) throw new Error('Failed to fetch day records');
                return res.json() as Promise<SiteDaysResponse>;
            })
            .then((json) => {
                if (cancelled) return;
                const view = mapDaysToHistoryView(json.days ?? [], date, displayMode);
                setData(view.points);
                setDayStatus(view.status);
                setHistoryStart(json.historyStart ?? null);
                setTotals(view.totals);
                setLoadedKey(`${siteId}|${date}|${displayMode}`);
                // Arrow navigation then reads finished neighbours from the browser cache.
                for (const neighbour of neighbourHistoryDaysUrls(siteId, date, displayMode, todayDateStrInTimeZone(siteTimezone), minDate)) {
                    prefetchDays(neighbour);
                }
            })
            .catch((err) => {
                if (cancelled) return;
                console.error(err);
                setLoadedKey(`${siteId}|${date}|${displayMode}`);
            });
        return () => {
            cancelled = true;
        };
    }, [siteId, date, displayMode, siteTimezone, minDate]);

    // The page's sync imported days near this one: re-read the chart. History
    // fetches on the client, so a server refresh alone would not update it.
    useEffect(() => {
        const onHistoryChanged = (event: Event) => {
            const detail = (event as CustomEvent<HistoryChangedDetail>).detail;
            if (detail?.siteId === siteId && changedDaysTouchDate(detail.changedDays, date)) fetchData(false);
        };
        window.addEventListener(HISTORY_CHANGED_EVENT, onHistoryChanged);
        return () => window.removeEventListener(HISTORY_CHANGED_EVENT, onHistoryChanged);
    }, [siteId, date, fetchData]);

    // Live Refresh for Today
    useEffect(() => {
        if (!isToday) return;

        const interval = setInterval(() => {
            fetchData(false);
        }, 300000); // 5 minutes

        return () => clearInterval(interval);
    }, [isToday, fetchData]);

    const dateField = useDeferredCommit(
        date,
        (next) => {
            setDate(next);
            updateUrl(next);
        },
        // A year still being typed reads as 0002, 0020, ...
        (next) => next >= minDate && next <= todayDateStrInTimeZone(siteTimezone),
    );

    const changeDate = (days: number) => {
        const d = new Date(date + 'T00:00:00');
        d.setDate(d.getDate() + days);
        const y = d.getFullYear();
        const m = String(d.getMonth() + 1).padStart(2, '0');
        const day = String(d.getDate()).padStart(2, '0');
        const newDate = `${y}-${m}-${day}`;
        setDate(newDate);
        updateUrl(newDate);
    };

    return (
        <div className="text-gray-900 dark:text-gray-100 font-sans transition-colors duration-300">
            <Card className="mb-8 overflow-hidden">
                <CardHeader className="bg-gray-50 dark:bg-gray-900/50 flex flex-col sm:flex-row gap-4 sm:justify-between sm:items-center">
                    <CardTitle>Usage History</CardTitle>

                    <div className="flex gap-2 items-center self-end sm:self-auto">
                        <DateNavigator>
                            <DateNavigatorButton
                                onClick={() => changeDate(-1)}
                                direction="prev"
                                disabled={loading || date <= minDate}
                            />

                            <DateNavigatorContent>
                                <DateNavigatorLabel className="decoration-blue-500 decoration-2 underline-offset-4 group-hover:underline">
                                    {displayDateStr}
                                    {isToday && ' (Today)'}
                                </DateNavigatorLabel>
                                {/* Invisible over the label until it has focus, so typing can be seen. */}
                                <input
                                    type="date"
                                    aria-label="Date"
                                    aria-describedby="history-date-hint"
                                    title="Click to pick a date, or type one and press Enter"
                                    className="absolute inset-0 w-full h-full cursor-pointer z-10 rounded bg-bg-base text-center text-sm text-foreground opacity-0 focus:opacity-100"
                                    min={minDate}
                                    max={todayDateStrInTimeZone(siteTimezone)}
                                    {...dateField}
                                    onClick={(e) => {
                                        try {
                                            e.currentTarget.showPicker();
                                        } catch {
                                            // Browsers without showPicker keep their own behavior.
                                        }
                                    }}
                                />
                                <span id="history-date-hint" className="sr-only">Type a date and press Enter to load it</span>
                            </DateNavigatorContent>

                            <DateNavigatorButton
                                onClick={() => changeDate(1)}
                                direction="next"
                                disabled={loading || isToday}
                            />
                        </DateNavigator>
                    </div>
                </CardHeader>

                <CardContent className="p-4 pt-4">
                    {!loading && dayStatus === 'gapped' && (
                        <Alert className="mb-4">
                            <AlertDescription>
                                Some 5-minute readings are missing for this day.
                            </AlertDescription>
                        </Alert>
                    )}

                    {!loading && totals && data.length > 0 && (
                        <div className="grid grid-cols-2 sm:grid-cols-4 gap-3 mb-4 text-xs">
                            <div className="rounded-lg border border-gray-200 dark:border-gray-800 px-3 py-2">
                                <div className="text-gray-600 dark:text-gray-400">Home</div>
                                <div className="font-semibold text-sm">{formatKwh(totals.loadWh)}</div>
                            </div>
                            <div className="rounded-lg border border-gray-200 dark:border-gray-800 px-3 py-2">
                                <div className="text-gray-600 dark:text-gray-400">Solar</div>
                                <div className="font-semibold text-sm">{formatKwh(totals.solarWh)}</div>
                            </div>
                            <div className="rounded-lg border border-gray-200 dark:border-gray-800 px-3 py-2">
                                <div className="text-gray-600 dark:text-gray-400">Grid in / out</div>
                                <div className="font-semibold text-sm">{formatKwh(totals.importWh)} / {formatKwh(totals.exportWh)}</div>
                            </div>
                            <div className="rounded-lg border border-gray-200 dark:border-gray-800 px-3 py-2">
                                <div className="text-gray-600 dark:text-gray-400">Battery in / out</div>
                                <div className="font-semibold text-sm">{formatKwh(totals.chargeWh)} / {formatKwh(totals.dischargeWh)}</div>
                            </div>
                        </div>
                    )}

                    {loading ? (
                        <div className="h-[500px] w-full flex items-center justify-center">
                            <div className="flex items-center gap-2 text-gray-500 dark:text-gray-400">
                                <Spinner />
                                <span>Loading High-Fidelity Data...</span>
                            </div>
                        </div>
                    ) : (
                        <NILMChart
                            data={data}
                            isDarkMode={isDarkMode}
                            siteTimezone={siteTimezone}
                            displayMode={displayMode}
                            emptyMessage={emptyMessageForDay(dayStatus, date, historyStart)}
                        />
                    )}
                </CardContent>
            </Card>
        </div>
    );
}
