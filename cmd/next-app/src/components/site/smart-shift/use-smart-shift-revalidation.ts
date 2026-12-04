'use client';

import { useCallback, useEffect, useRef } from 'react';
import { useRouter } from 'next/navigation';
import { HISTORY_CHANGED_EVENT, type HistoryChangedDetail } from '@/lib/data-sync-client';
import { isValidSiteId } from '@/lib/site-live-data-client';
import { getSiteStore, type SiteStore } from '@/lib/site-store/site-store';
import { useSiteStoreState } from '@/lib/site-store/use-site-store';
import type { SmartShiftScreenPresentation } from '@/lib/smart-shift-presentation';
import type { SmartShiftViewModel } from '@/lib/smart-shift-service';
import { useVisiblePolling } from '@/lib/use-visible-polling';

export const SMART_SHIFT_STALE_MS = 15 * 60 * 1000;
export const SMART_SHIFT_STALE_CHECK_INTERVAL_MS = 60 * 1000;

export interface UseSmartShiftRevalidationOptions {
    siteId: string;
    model: SmartShiftViewModel | null;
    selectedJobId: string | null;
    /** True while an explicit job/car mutation or debounced edit is pending. */
    isBusy: boolean;
    onModel: (
        model: SmartShiftViewModel,
        presentation: SmartShiftScreenPresentation,
        requestedJobId: string | null,
    ) => void;
    now?: () => number;
    fetchImpl?: typeof fetch;
    onUnauthorized?: () => void;
}

function browserStore(siteId: string): SiteStore | null {
    return typeof window === 'undefined' || !isValidSiteId(siteId) ? null : getSiteStore(siteId);
}

function timeOf(iso: string | null | undefined): number {
    const ms = iso ? Date.parse(iso) : NaN;
    return Number.isFinite(ms) ? ms : -Infinity;
}

function modelReferenceMs(model: SmartShiftViewModel | null): number {
    if (!model) return -Infinity;
    return Math.max(timeOf(model.energyDataThrough), timeOf(model.calculatedAt));
}

/**
 * Revalidates the server-evaluated Smart Shift model in place via
 * `GET /api/site/[id]/smart-shift` when `SiteStore` sees fresher today data,
 * `DataSyncer` fills past history (`HISTORY_CHANGED_EVENT`), or the model
 * grows stale while visible (covering TOU boundaries and visibility regain).
 */
export function useSmartShiftRevalidation({
    siteId,
    model,
    selectedJobId,
    isBusy,
    onModel,
    now,
    fetchImpl,
    onUnauthorized,
}: UseSmartShiftRevalidationOptions): void {
    const router = useRouter();
    const storeState = useSiteStoreState(siteId);

    const modelRef = useRef(model);
    const selectedJobIdRef = useRef(selectedJobId);
    const isBusyRef = useRef(isBusy);
    const onModelRef = useRef(onModel);
    const storeStateRef = useRef(storeState);
    const nowRef = useRef(now ?? (() => Date.now()));
    const fetchRef = useRef(fetchImpl);
    const onUnauthorizedRef = useRef(onUnauthorized);

    useEffect(() => {
        modelRef.current = model;
    }, [model]);
    useEffect(() => {
        selectedJobIdRef.current = selectedJobId;
    }, [selectedJobId]);
    useEffect(() => {
        isBusyRef.current = isBusy;
    }, [isBusy]);
    useEffect(() => {
        onModelRef.current = onModel;
    }, [onModel]);
    useEffect(() => {
        storeStateRef.current = storeState;
    }, [storeState]);
    useEffect(() => {
        nowRef.current = now ?? (() => Date.now());
    }, [now]);
    useEffect(() => {
        fetchRef.current = fetchImpl;
    }, [fetchImpl]);
    useEffect(() => {
        onUnauthorizedRef.current = onUnauthorized;
    }, [onUnauthorized]);

    const mountedRef = useRef(true);
    const seqRef = useRef(0);
    const activeAbortRef = useRef<AbortController | null>(null);
    const inFlightRef = useRef<Promise<void> | null>(null);
    const pendingTriggerRef = useRef(false);
    const pendingHistoryInvalidationRef = useRef(false);
    const unauthorizedRefreshedRef = useRef(false);
    const initializedBaselineRef = useRef(false);
    const handledEtagRef = useRef<string | null>(null);
    const handledFetchedAtRef = useRef<number>(-Infinity);
    const lastSuccessAtRef = useRef<number>(-Infinity);
    const triggerSelfRef = useRef<(options?: { fromHistoryEvent?: boolean }) => Promise<void>>(async () => {});

    const abortAndInvalidate = useCallback(() => {
        seqRef.current += 1;
        activeAbortRef.current?.abort();
        activeAbortRef.current = null;
        inFlightRef.current = null;
    }, []);

    useEffect(() => {
        mountedRef.current = true;
        return () => {
            mountedRef.current = false;
            abortAndInvalidate();
        };
    }, [abortAndInvalidate]);

    useEffect(() => {
        initializedBaselineRef.current = false;
        handledEtagRef.current = null;
        handledFetchedAtRef.current = -Infinity;
        pendingTriggerRef.current = false;
        pendingHistoryInvalidationRef.current = false;
        unauthorizedRefreshedRef.current = false;
        lastSuccessAtRef.current = -Infinity;
        abortAndInvalidate();
    }, [siteId, abortAndInvalidate]);

    const triggerRevalidation = useCallback((options?: { fromHistoryEvent?: boolean }): Promise<void> => {
        if (!mountedRef.current || unauthorizedRefreshedRef.current) {
            return Promise.resolve();
        }
        if (isBusyRef.current) {
            pendingTriggerRef.current = true;
            return Promise.resolve();
        }
        if (inFlightRef.current) {
            if (options?.fromHistoryEvent) {
                pendingHistoryInvalidationRef.current = true;
            }
            return inFlightRef.current;
        }
        pendingHistoryInvalidationRef.current = false;

        const jobId = selectedJobIdRef.current;
        const snapshot = browserStore(siteId)?.getState() ?? storeStateRef.current;
        const targetEtag = snapshot?.todayEtag ?? null;
        const targetFetchedAtMs = timeOf(snapshot?.today?.fetchedAt);

        const seq = ++seqRef.current;
        const controller = new AbortController();
        activeAbortRef.current = controller;

        const query = jobId ? `?jobId=${encodeURIComponent(jobId)}` : '';
        const url = `/api/site/${encodeURIComponent(siteId)}/smart-shift${query}`;
        const fetcher = fetchRef.current ?? ((input: RequestInfo | URL, init?: RequestInit) => fetch(input, init));

        const run = async () => {
            let succeeded = false;
            try {
                const res = await fetcher(url, {
                    cache: 'no-store',
                    signal: controller.signal,
                });
                if (controller.signal.aborted || seq !== seqRef.current || !mountedRef.current || isBusyRef.current) {
                    return;
                }
                if (res.status === 401) {
                    if (!unauthorizedRefreshedRef.current) {
                        unauthorizedRefreshedRef.current = true;
                        (onUnauthorizedRef.current ?? (() => router.refresh()))();
                    }
                    return;
                }
                if (!res.ok) {
                    return;
                }
                const data = (await res.json()) as {
                    model?: SmartShiftViewModel;
                    presentation?: SmartShiftScreenPresentation;
                };
                if (controller.signal.aborted || seq !== seqRef.current || !mountedRef.current || isBusyRef.current) {
                    return;
                }
                if (!data?.model || !data?.presentation) {
                    return;
                }
                succeeded = true;
                lastSuccessAtRef.current = nowRef.current();
                if (targetEtag !== null) {
                    handledEtagRef.current = targetEtag;
                }
                if (targetFetchedAtMs > handledFetchedAtRef.current) {
                    handledFetchedAtRef.current = targetFetchedAtMs;
                }
                onModelRef.current(data.model, data.presentation, jobId);
            } catch (err) {
                if (err instanceof DOMException && err.name === 'AbortError') return;
                // Transient errors keep the last good Smart Shift model on screen.
            } finally {
                if (activeAbortRef.current === controller) {
                    activeAbortRef.current = null;
                }
                if (inFlightRef.current === promise) {
                    inFlightRef.current = null;
                }
                if (succeeded && mountedRef.current && !isBusyRef.current && !unauthorizedRefreshedRef.current) {
                    const needsHistoryRefresh = pendingHistoryInvalidationRef.current;
                    pendingHistoryInvalidationRef.current = false;
                    const latest = browserStore(siteId)?.getState() ?? storeStateRef.current;
                    if (
                        needsHistoryRefresh ||
                        (latest?.hydrated && latest.todayEtag !== null && latest.todayEtag !== targetEtag)
                    ) {
                        void triggerSelfRef.current();
                    }
                }
            }
        };

        const promise = run();
        inFlightRef.current = promise;
        return promise;
    }, [siteId, router]);

    useEffect(() => {
        triggerSelfRef.current = triggerRevalidation;
    }, [triggerRevalidation]);

    // Pause/cancel background revalidation while user mutations or debounced car edits are active,
    // and catch up once idle if a trigger fired while busy.
    useEffect(() => {
        if (isBusy) {
            if (pendingHistoryInvalidationRef.current) {
                pendingHistoryInvalidationRef.current = false;
                pendingTriggerRef.current = true;
            }
            if (inFlightRef.current) {
                abortAndInvalidate();
            }
            return;
        }
        if (pendingTriggerRef.current) {
            pendingTriggerRef.current = false;
            void triggerRevalidation();
        }
    }, [isBusy, abortAndInvalidate, triggerRevalidation]);

    // Trigger 1: SiteStore today record or ETag advances past the current model.
    const hydrated = storeState?.hydrated ?? false;
    const todayEtag = storeState?.todayEtag ?? null;
    const hydratedTodayEtag = storeState?.hydratedTodayEtag ?? null;
    const todayFetchedAt = storeState?.today?.fetchedAt ?? null;

    useEffect(() => {
        if (!hydrated) return;
        const fetchedAtMs = timeOf(todayFetchedAt);
        const refMs = modelReferenceMs(modelRef.current);

        if (!initializedBaselineRef.current) {
            initializedBaselineRef.current = true;
            const fresherThanModel = fetchedAtMs > refMs;
            const etagMovedWithoutTimestamp =
                hydratedTodayEtag !== null &&
                todayEtag !== null &&
                todayEtag !== hydratedTodayEtag &&
                fetchedAtMs === -Infinity;
            if (fresherThanModel || etagMovedWithoutTimestamp) {
                void triggerRevalidation();
                return;
            }
            handledEtagRef.current = todayEtag;
            handledFetchedAtRef.current = fetchedAtMs;
            return;
        }

        const etagAdvanced = todayEtag !== null && todayEtag !== handledEtagRef.current;
        const fetchedAtAdvanced = fetchedAtMs > handledFetchedAtRef.current && fetchedAtMs > refMs;
        if (etagAdvanced || fetchedAtAdvanced) {
            void triggerRevalidation();
        }
    }, [hydrated, todayEtag, hydratedTodayEtag, todayFetchedAt, triggerRevalidation]);

    // Trigger 2: Background history fill changed stored days in the cycle.
    useEffect(() => {
        const onHistoryChanged = (event: Event) => {
            const detail = (event as CustomEvent<HistoryChangedDetail>).detail;
            if (detail?.siteId !== siteId) return;
            void triggerRevalidation({ fromHistoryEvent: true });
        };
        window.addEventListener(HISTORY_CHANGED_EVENT, onHistoryChanged);
        return () => window.removeEventListener(HISTORY_CHANGED_EVENT, onHistoryChanged);
    }, [siteId, triggerRevalidation]);

    // Trigger 3: Model became stale while visible (TOU boundaries / visibility regain).
    const checkStaleness = useCallback(() => {
        if (typeof document !== 'undefined' && document.visibilityState === 'hidden') return;
        const currentModel = modelRef.current;
        if (!currentModel) return;
        const effectiveAtMs = Math.max(timeOf(currentModel.calculatedAt), lastSuccessAtRef.current);
        if (!Number.isFinite(effectiveAtMs)) return;
        if (nowRef.current() - effectiveAtMs > SMART_SHIFT_STALE_MS) {
            void triggerRevalidation();
        }
    }, [triggerRevalidation]);

    useVisiblePolling(checkStaleness, SMART_SHIFT_STALE_CHECK_INTERVAL_MS, { immediate: false });
}
