'use client';

import { useEffect, useRef, useState } from 'react';
import type { TransientMapStop } from '@/lib/ev-calendar/calendar-sync-service';
import type { LatLng } from '@/lib/ev-calendar/trip-chainer';

interface MapKitCoordinate {
    latitude: number;
    longitude: number;
}

interface MapKitAnnotation {
    coordinate: MapKitCoordinate;
}

interface MapKitMapInstance {
    addAnnotations(annotations: MapKitAnnotation[]): void;
    removeAnnotations(annotations: MapKitAnnotation[]): void;
    showItems(items: MapKitAnnotation[], options?: { animate?: boolean; padding?: unknown }): void;
    destroy(): void;
}

interface MapKitGlobal {
    init(options: { authorizationCallback: (done: (token: string) => void) => void }): void;
    Coordinate: new (latitude: number, longitude: number) => MapKitCoordinate;
    MarkerAnnotation: new (
        coordinate: MapKitCoordinate,
        options?: { title?: string; subtitle?: string; color?: string; glyphText?: string },
    ) => MapKitAnnotation;
    Padding: new (top: number, right: number, bottom: number, left: number) => unknown;
    Map: new (element: HTMLElement, options?: { showsCompass?: string; showsZoomControl?: boolean }) => MapKitMapInstance;
}

declare global {
    interface Window {
        mapkit?: MapKitGlobal;
        __pwusageMapKitInitialized?: boolean;
    }
}

interface EvTripsMapKitViewProps {
    siteId: string;
    selectedDate: string;
    home: LatLng | null;
    stops: readonly TransientMapStop[];
    onMapStatusChange?: (ready: boolean) => void;
}

const MAPKIT_SCRIPT_URL = 'https://cdn.apple-mapkit.com/mk/5.x.x/mapkit.js';

let mapKitScriptPromise: Promise<MapKitGlobal | null> | null = null;

function loadMapKitScript(): Promise<MapKitGlobal | null> {
    if (typeof window === 'undefined') return Promise.resolve(null);
    if (window.mapkit) return Promise.resolve(window.mapkit);
    if (mapKitScriptPromise) return mapKitScriptPromise;

    mapKitScriptPromise = new Promise(resolve => {
        const existing = document.querySelector<HTMLScriptElement>(`script[src="${MAPKIT_SCRIPT_URL}"]`);
        if (existing) {
            existing.addEventListener('load', () => resolve(window.mapkit ?? null), { once: true });
            existing.addEventListener('error', () => resolve(null), { once: true });
            return;
        }
        const script = document.createElement('script');
        script.src = MAPKIT_SCRIPT_URL;
        script.async = true;
        script.crossOrigin = 'anonymous';
        script.dataset.libraries = 'map,annotations';
        script.onload = () => resolve(window.mapkit ?? null);
        script.onerror = () => resolve(null);
        document.head.appendChild(script);
    });
    return mapKitScriptPromise;
}

export function EvTripsMapKitView({
    siteId,
    selectedDate,
    home,
    stops,
    onMapStatusChange,
}: EvTripsMapKitViewProps) {
    const containerRef = useRef<HTMLDivElement | null>(null);
    const mapRef = useRef<MapKitMapInstance | null>(null);
    const [status, setStatus] = useState<'loading' | 'ready' | 'unavailable'>('loading');

    useEffect(() => {
        let cancelled = false;

        async function setupMap() {
            setStatus('loading');
            try {
                const tokenRes = await fetch(`/api/site/${encodeURIComponent(siteId)}/ev-calendar/mapkit-token`, {
                    cache: 'no-store',
                });
                if (!tokenRes.ok) {
                    if (!cancelled) {
                        setStatus('unavailable');
                        onMapStatusChange?.(false);
                    }
                    return;
                }
                const { token } = (await tokenRes.json()) as { token: string | null };
                if (!token) {
                    if (!cancelled) {
                        setStatus('unavailable');
                        onMapStatusChange?.(false);
                    }
                    return;
                }

                const mk = await loadMapKitScript();
                if (!mk || cancelled || !containerRef.current) {
                    if (!cancelled) {
                        setStatus('unavailable');
                        onMapStatusChange?.(false);
                    }
                    return;
                }

                if (!window.__pwusageMapKitInitialized) {
                    mk.init({
                        authorizationCallback: done => done(token),
                    });
                    window.__pwusageMapKitInitialized = true;
                }

                if (!mapRef.current) {
                    mapRef.current = new mk.Map(containerRef.current, {
                        showsZoomControl: true,
                    });
                }

                const map = mapRef.current;
                const annotations: MapKitAnnotation[] = [];
                if (home) {
                    annotations.push(
                        new mk.MarkerAnnotation(new mk.Coordinate(home.latitude, home.longitude), {
                            title: 'Home',
                            color: '#0284c7',
                            glyphText: 'H',
                        }),
                    );
                }
                for (let index = 0; index < stops.length; index += 1) {
                    const stop = stops[index];
                    annotations.push(
                        new mk.MarkerAnnotation(new mk.Coordinate(stop.latitude, stop.longitude), {
                            title: stop.title,
                            color: '#16a34a',
                            glyphText: String(index + 1),
                        }),
                    );
                }

                if (annotations.length > 0) {
                    map.addAnnotations(annotations);
                    map.showItems(annotations, {
                        animate: false,
                        padding: new mk.Padding(24, 24, 24, 24),
                    });
                }

                if (!cancelled) {
                    setStatus('ready');
                    onMapStatusChange?.(true);
                }
            } catch {
                if (!cancelled) {
                    setStatus('unavailable');
                    onMapStatusChange?.(false);
                }
            }
        }

        void setupMap();
        return () => {
            cancelled = true;
            if (mapRef.current) {
                mapRef.current.destroy();
                mapRef.current = null;
            }
        };
    }, [siteId, selectedDate, home, stops, onMapStatusChange]);

    return (
        <div className="space-y-1.5">
            <div
                ref={containerRef}
                aria-label={`Planned stops map for ${selectedDate}`}
                className="relative h-56 w-full overflow-hidden rounded-xl border border-slate-200 bg-slate-100 dark:border-slate-700 dark:bg-slate-900"
            >
                {status !== 'ready' ? (
                    <div className="flex h-full items-center justify-center px-4 text-center text-xs text-slate-600 dark:text-slate-300">
                        {status === 'loading'
                            ? 'Loading Apple Map of planned stops…'
                            : 'Apple Map preview is unavailable without Apple Maps keys configured.'}
                    </div>
                ) : null}
            </div>
            <p className="text-[11px] text-slate-500 dark:text-slate-400">
                Planned stops for {selectedDate} via Apple Maps. Coordinates stay in memory and are never saved.
            </p>
        </div>
    );
}
