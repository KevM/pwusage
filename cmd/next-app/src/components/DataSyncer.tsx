'use client';

import { startTransition, useEffect, useRef, useState } from 'react';
import { useRouter } from 'next/navigation';
import {
    HISTORY_CHANGED_EVENT,
    hotZone,
    refreshTodayViaLiveData,
    runDataSync,
    type DataSyncDeps,
    type HistoryChangedDetail,
} from '@/lib/data-sync-client';

interface DataSyncerProps {
    siteId: string;
    siteTimezone?: string;
    start: Date;
    end: Date;
    viewDate?: Date; // The date the user is currently looking at
}

export function DataSyncer({ siteId, siteTimezone, start, end, viewDate }: DataSyncerProps) {
    const router = useRouter();
    const [status, setStatus] = useState<'idle' | 'checking' | 'active'>('idle');
    const [message, setMessage] = useState<string>('');

    // Track unique sync requests to prevent duplicates
    const [lastSyncKey, setLastSyncKey] = useState<string | null>(null);
    const lastTodayTimestamp = useRef<{ current: string | null }>({ current: null });

    // Stabilize dependencies
    const startIso = start.toISOString();
    const endIso = end.toISOString();
    const viewDateIso = viewDate ? viewDate.toDateString() : 'no-view-date';

    useEffect(() => {
        const abortController = new AbortController();
        const signal = abortController.signal;

        // Rehydrate
        const startDate = new Date(startIso);
        const endDate = new Date(endIso);
        const currentViewDate = viewDateIso === 'no-view-date' ? undefined : new Date(viewDateIso);

        const deps: DataSyncDeps = {
            siteId,
            siteTimezone,
            fetch: (input, init) => fetch(input, init),
            signal,
            onStatus: (next, text) => {
                setStatus(next);
                if (text !== undefined) setMessage(text);
            },
            onIdle: () => setStatus('idle'),
            // Only when stored history actually changed: the Bill is
            // server-rendered (router.refresh); History fetches its chart on
            // the client, so it listens for the event instead.
            onHistoryChanged: (changedDays) => {
                startTransition(() => router.refresh());
                window.dispatchEvent(new CustomEvent<HistoryChangedDetail>(HISTORY_CHANGED_EVENT, {
                    detail: { siteId, changedDays },
                }));
            },
        };

        const now = new Date();
        const targetDate = currentViewDate || now;
        const isToday = targetDate.toDateString() === now.toDateString();
        const rangeIncludesToday = isToday || endDate.getTime() >= new Date(now.getFullYear(), now.getMonth(), now.getDate()).getTime();

        const fullKey = `${siteId}|${siteTimezone ?? ''}|${startDate.toISOString()}|${endDate.toISOString()}|${hotZone(currentViewDate, now).center.toDateString()}`;
        if (lastSyncKey !== fullKey) {
            const pastSync = runDataSync(deps, { start: startDate, end: endDate, viewDate: currentViewDate });
            const todaySync = rangeIncludesToday
                ? refreshTodayViaLiveData(deps, lastTodayTimestamp.current)
                : Promise.resolve(false);
            void Promise.all([pastSync, todaySync]).then(([fullCompleted]) => {
                if (!signal.aborted && fullCompleted) setLastSyncKey(fullKey);
            });
        }

        // Auto-refresh for current day via lightweight live-data poll
        let intervalId: ReturnType<typeof setInterval> | undefined;
        if (isToday) {
            intervalId = setInterval(() => {
                void refreshTodayViaLiveData(deps, lastTodayTimestamp.current);
            }, 60 * 60 * 1000); // 1 hour
        }

        return () => {
            abortController.abort();
            if (intervalId) clearInterval(intervalId);
        };
        // Dependencies are now primitives
    }, [siteId, siteTimezone, startIso, endIso, viewDateIso, lastSyncKey, router]);

    if (status === 'idle') return null;

    return (
        <div className="fixed bottom-4 right-4 bg-blue-600/90 text-white px-4 py-3 rounded-lg shadow-lg text-sm font-medium backdrop-blur-sm z-50 flex items-center gap-3">
            <div className="w-4 h-4 border-2 border-white/30 border-t-white rounded-full animate-spin"></div>
            <div>
                {status === 'checking' && "Checking data..."}
                {status === 'active' && (message || "Syncing...")}
            </div>
        </div>
    );
}
