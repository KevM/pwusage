'use client';

import React, { useState, useEffect } from 'react';
import NILMChart from '@/components/NILMChart';
import { PowerData } from '@/lib/nilm/types';
import { LoadEvent } from '@/lib/nilm/load-detection';
import { DateNavigator, DateNavigatorButton, DateNavigatorContent, DateNavigatorLabel } from '@/components/ui/DateNavigator';
import { Card, CardContent, CardHeader, CardTitle } from '@/components/ui/Card';
import { EmptyState } from '@/components/ui/EmptyState';
import { JobCard } from '@/components/JobCard';
import { Spinner } from '@/components/ui/Spinner';

import { useSearchParams, useRouter, usePathname } from 'next/navigation';
import { todayDateStrInTimeZone } from '@/lib/format-utils';

import TagModal from '@/components/TagModal';
import { HISTORY_CHANGED_EVENT, changedDaysTouchDate, type HistoryChangedDetail } from '@/lib/data-sync-client';

interface LoadAnalysisClientPageProps {
    siteId: string;
    siteName: string;
    defaultDate?: string;
    siteTimezone: string;
    displayMode: 'SITE' | 'BROWSER';
}

/** Before any Powerwall history; a smaller year is one still being typed. */
const EARLIEST_DATE = '2015-01-01';

export default function LoadAnalysisClientPage({ siteId, defaultDate, siteTimezone, displayMode }: LoadAnalysisClientPageProps) {
    const router = useRouter();
    const pathname = usePathname();
    const searchParams = useSearchParams();

    const initialDate = searchParams.get('date') || defaultDate || todayDateStrInTimeZone(siteTimezone);

    // Initialize date from URL or Today
    const [date, setDate] = useState<string>(initialDate);

    // What the date field holds while someone types in it.
    const [dateDraft, setDateDraft] = useState(date);
    const [draftFor, setDraftFor] = useState(date);
    if (draftFor !== date) {
        setDraftFor(date);
        setDateDraft(date);
    }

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

    // Update date if URL changes? 
    // Usually standard pattern is: URL drives state. 
    // But here we want local state to drive URL or just sync?
    // Let's stick to local state initialized from URL for now. 
    // Changing date using `setDate` won't update URL unless we push router.
    // For now, let's just initialize. The user can refresh or click "Back" to reset.
    // Or we should update URL on change? 
    // The requirement was: "Analysis button next to the date selection...". 
    // If I select a date there and click Analysis, it opens this page with that date. 
    // That's satisfied by initialization.

    const [loading, setLoading] = useState(true);
    const [data, setData] = useState<PowerData[]>([]);
    const [events, setEvents] = useState<(LoadEvent & { tags?: string[] })[]>([]);
    const [tariffMap, setTariffMap] = useState<Record<number, string>>({});

    const [taggingEvent, setTaggingEvent] = useState<(LoadEvent & { tags?: string[] }) | null>(null);
    const [hoveredEvent] = useState<LoadEvent | null>(null);
    const [selectedEvent, setSelectedEvent] = useState<LoadEvent | null>(null);

    // Default tags requested by user
    const [availableTags, setAvailableTags] = useState<string[]>([
        'EV', 'Oven', 'Dryer', 'HVAC', 'Microwave'
    ]);

    const displayDateStr = React.useMemo(() => {
        const [y, m, d] = date.split('-').map(Number);
        const dt = new Date(y, m - 1, d, 12, 0, 0);
        return new Intl.DateTimeFormat('en-US', {
            weekday: 'short', month: 'short', day: 'numeric', year: 'numeric',
            timeZone: displayMode === 'SITE' ? siteTimezone : undefined
        }).format(dt);
    }, [date, siteTimezone, displayMode]);

    const isToday = React.useMemo(() => {
        const now = new Date();
        const todayStr = new Intl.DateTimeFormat('en-CA', {
            timeZone: displayMode === 'SITE' ? siteTimezone : undefined,
            year: 'numeric', month: '2-digit', day: '2-digit'
        }).format(now);
        return date === todayStr;
    }, [date, siteTimezone, displayMode]);

    // Theme Detection Hook
    const useThemeDetector = () => {
        const [isDarkTheme, setIsDarkTheme] = useState(false);

        useEffect(() => {
            const getCurrentTheme = () => typeof window !== 'undefined' ? window.matchMedia("(prefers-color-scheme: dark)").matches : false;
            setIsDarkTheme(getCurrentTheme());

            const darkThemeMq = window.matchMedia("(prefers-color-scheme: dark)");
            const mqListener = (e: MediaQueryListEvent) => {
                setIsDarkTheme(e.matches);
            };
            darkThemeMq.addEventListener("change", mqListener);
            return () => darkThemeMq.removeEventListener("change", mqListener);
        }, []);
        return isDarkTheme;
    };

    const isDarkMode = useThemeDetector();

    // Refs for scrolling
    const eventRefs = React.useRef<Record<number, HTMLDivElement | null>>({});

    const handleEventClick = (ev: LoadEvent) => {
        // Compare by startTime instead of object identity
        if (selectedEvent && new Date(selectedEvent.startTime).getTime() === new Date(ev.startTime).getTime()) {
            setSelectedEvent(null);
        } else {
            setSelectedEvent(ev);
        }
    };

    // Auto-scroll when an event is selected
    useEffect(() => {
        if (selectedEvent) {
            // Find matching index in current events list
            const index = events.findIndex(e => new Date(e.startTime).getTime() === new Date(selectedEvent.startTime).getTime());
            if (index >= 0 && eventRefs.current[index]) {
                eventRefs.current[index]?.scrollIntoView({ behavior: 'smooth', block: 'center' });
            }
        }
    }, [selectedEvent, events]);

    const fetchData = React.useCallback(async (showLoading = true) => {
        if (!siteId) return;
        if (showLoading) setLoading(true);
        try {
            // Determine target timezone
            const targetTz = displayMode === 'BROWSER' ? Intl.DateTimeFormat().resolvedOptions().timeZone : siteTimezone;
            const res = await fetch(`/api/site/${siteId}/analysis?date=${date}&tz=${targetTz}`);
            if (!res.ok) throw new Error('Failed to fetch data');
            const json = await res.json();
            setData(json.data);
            setEvents(json.events || []);
            setTariffMap(json.tariffs || {});
        } catch (err) {
            console.error(err);
        } finally {
            setLoading(false);
        }
    }, [siteId, date, displayMode, siteTimezone]);

    useEffect(() => {
        if (!siteId) return;
        let cancelled = false;
        const targetTz = displayMode === 'BROWSER' ? Intl.DateTimeFormat().resolvedOptions().timeZone : siteTimezone;
        fetch(`/api/site/${siteId}/analysis?date=${date}&tz=${targetTz}`)
            .then((res) => {
                if (!res.ok) throw new Error('Failed to fetch data');
                return res.json();
            })
            .then((json) => {
                if (cancelled) return;
                setData(json.data);
                setEvents(json.events || []);
                setTariffMap(json.tariffs || {});
                setLoading(false);
            })
            .catch((err) => {
                if (cancelled) return;
                console.error(err);
                setLoading(false);
            });
        return () => {
            cancelled = true;
        };
    }, [siteId, date, displayMode, siteTimezone]);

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

    const handleAddTag = async (tag: string) => {
        if (!taggingEvent) return;

        // Add to available tags if new
        if (!availableTags.includes(tag)) {
            setAvailableTags(prev => [...prev, tag]);
        }

        try {
            await fetch(`/api/site/${siteId}/analysis`, {
                method: 'POST',
                headers: { 'Content-Type': 'application/json' },
                body: JSON.stringify({
                    action: 'add_tag',
                    start_time: taggingEvent.startTime,
                    end_time: taggingEvent.endTime,
                    tag
                })
            });
            fetchData(); // Refresh to see tags
        } catch (e) {
            console.error(e);
        }
    };

    // const handleRemoveTag = async (e: React.MouseEvent, event: LoadEvent, tag: string) => { ... } // Unused

    // Date Navigation Helpers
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
            <TagModal
                isOpen={!!taggingEvent}
                onClose={() => setTaggingEvent(null)}
                onSave={handleAddTag}
                currentTags={taggingEvent?.tags}
                availableTags={availableTags}
            />

            {/* Header */}
            {/* Breadcrumbs removed as requested */}

            {/* Breadcrumbs removed as requested */}

            {/* Unified History Card */}
            <Card className="mb-8 overflow-hidden">
                {/* Header: Title & Controls */}
                <CardHeader className="bg-gray-50 dark:bg-gray-900/50 flex flex-col sm:flex-row gap-4 sm:justify-between sm:items-center">
                    <CardTitle>Usage History</CardTitle>

                    <div className="flex gap-2 items-center self-end sm:self-auto">
                        <DateNavigator>
                            <DateNavigatorButton
                                onClick={() => changeDate(-1)}
                                direction="prev"
                                disabled={loading}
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
                                    title="Click to pick a date"
                                    className="absolute inset-0 w-full h-full cursor-pointer z-10 rounded bg-bg-base text-center text-sm text-foreground opacity-0 focus:opacity-100"
                                    value={dateDraft}
                                    min={EARLIEST_DATE}
                                    max={todayDateStrInTimeZone(siteTimezone)}
                                    onChange={(e) => {
                                        const next = e.target.value;
                                        setDateDraft(next);
                                        if (next < EARLIEST_DATE || next > todayDateStrInTimeZone(siteTimezone)) return;
                                        setDate(next);
                                        updateUrl(next);
                                    }}
                                    onClick={(e) => {
                                        try {
                                            e.currentTarget.showPicker();
                                        } catch {
                                            // Browsers without showPicker keep their own behavior.
                                        }
                                    }}
                                />
                            </DateNavigatorContent>

                            <DateNavigatorButton
                                onClick={() => changeDate(1)}
                                direction="next"
                                disabled={loading || isToday}
                            />
                        </DateNavigator>
                    </div>
                </CardHeader>

                {/* Chart Body */}
                <CardContent className="p-4 pt-4">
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
                            events={events}
                            tariffs={tariffMap}
                            highlightedEvent={hoveredEvent}
                            selectedEvent={selectedEvent}
                            onEventClick={handleEventClick}
                            isDarkMode={isDarkMode}
                            siteTimezone={siteTimezone}
                            displayMode={displayMode}
                        />
                    )}
                </CardContent>
            </Card>

            {/* Event List (Card View) */}
            <Card className="overflow-hidden">
                <CardHeader className="bg-gray-50 dark:bg-gray-900/50 items-center text-center">
                    <CardTitle className="text-lg">Detected Jobs</CardTitle>
                </CardHeader>

                <CardContent className="pt-4">
                    <div className="grid grid-cols-1 sm:grid-cols-2 md:grid-cols-3 lg:grid-cols-4 xl:grid-cols-5 gap-4">
                        {events.length === 0 ? (
                            <div className="col-span-full">
                                <EmptyState
                                    title="No jobs detected"
                                    description="No large jobs were detected for this day."
                                />
                            </div>
                        ) : (
                            events.map((ev, i) => (
                                <JobCard
                                    key={i}
                                    ref={el => { eventRefs.current[i] = el }}
                                    job={ev}
                                    number={i + 1}
                                    selected={!!selectedEvent && new Date(selectedEvent.startTime).getTime() === new Date(ev.startTime).getTime()}
                                    onSelect={() => handleEventClick(ev)}
                                    onEditTags={() => setTaggingEvent(ev)}
                                />
                            ))
                        )}
                    </div>
                </CardContent>
            </Card>

        </div >
    );
}
