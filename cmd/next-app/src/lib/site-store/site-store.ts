import type { DayRecordJson } from '../day-records';
import type { Tariff } from '../db-types';
import {
    formatYmdInTimeZone,
    requestTodayRefresh,
    type TodayHistoryStatus,
    type TodayRefreshOutcome,
    type TodayRefreshRequest,
} from '../data-sync-client';
import type { MobileBillSummary, MobileLivePowerContract } from '../mobile-dashboard-contract';
import { fetchSitePower, SiteLiveDataFetchError } from '../site-live-data-client';
import { startVisiblePolling, type VisibilitySource } from '../use-visible-polling';
import { activePeriodKey, type PriorCycleBalances } from './derive';

/**
 * The web SiteStore: one client-side owner per site of the primitives the
 * header strip (and any `/site/[id]` view) reads — live `power`, `today`'s
 * day record, `tariffs` and prior-cycle balances. Server-rendered data
 * hydrates it (`SiteStoreProvider` in `/site/[id]/layout.tsx`); while any view
 * retains it, it polls `GET /power?cached=1` every minute and keeps `today`
 * current through `POST /days/today/refresh` with `knownEtag`, pausing while
 * the tab is hidden. Stores live in a module registry so components outside
 * the layout (the global header) share the same instance.
 *
 * Never create or hydrate a store on the server: the registry is module
 * state and would be shared between requests.
 */

export const POWER_POLL_INTERVAL_MS = 60 * 1000;
export const TODAY_REFRESH_INTERVAL_MS = 5 * 60 * 1000;
/**
 * How long a today refresh waits for the streamed render on a cold load, so
 * its first request carries the rendered `knownEtag` and can come back
 * `unchanged`. Pages outside `/site/[id]` never hydrate and wait this long once.
 */
export const HYDRATION_WAIT_MS = 3 * 1000;

export interface SiteStoreSite {
    id: string;
    name: string;
    timezone: string;
    billingStartDay: number;
    sankeyRenderer?: string | null;
}

/** What the server render hands the store. */
export interface SiteStoreInitialData {
    site: SiteStoreSite;
    tariffs: Tariff[];
    priorCycle: PriorCycleBalances | null;
    today: DayRecordJson | null;
    /** Revision of `today` as `POST /days/today/refresh` reports it, when it was read consistently. */
    todayEtag: string | null;
    yesterday: DayRecordJson | null;
    /** The stored live reading when recent; never a fresh Tesla call during the render. */
    power: MobileLivePowerContract | null;
}

export type SitePowerError = 'unauthorized' | 'connection-required' | 'failed';
export type BillSummaryError = 'unauthorized' | 'failed';

export interface SiteStoreState {
    siteId: string;
    hydrated: boolean;
    site: SiteStoreSite | null;
    tariffs: Tariff[];
    priorCycle: PriorCycleBalances | null;
    today: DayRecordJson | null;
    todayEtag: string | null;
    /** The etag of the `today` the latest server render showed: the baseline for "did today move since the page rendered". */
    hydratedTodayEtag: string | null;
    yesterday: DayRecordJson | null;
    historyStatus: TodayHistoryStatus | null;
    power: MobileLivePowerContract | null;
    powerError: SitePowerError | null;
    /** Tesla needs reconnecting (409 from either endpoint); stored data stays. */
    connectionRequired: boolean;
    /** At least one power request has finished (successfully or not). */
    powerSettled: boolean;
    /** Server-authoritative cycle bill summary and load timing, hydrated on `/live` and revalidated on change. */
    billSummary: MobileBillSummary | null;
    billSummaryError: BillSummaryError | null;
    /** Epoch ms of the last change: the clock projections are derived at. */
    updatedAt: number;
}

export interface SiteStoreDeps {
    fetch: typeof fetch;
    now: () => number;
    visibility: () => VisibilitySource | undefined;
    /** Starts the visible-only ticker; returns a stop function. */
    startPolling: (source: VisibilitySource | undefined, fire: () => void, intervalMs: number, immediate: boolean) => () => void;
    hydrationWaitMs: number;
}

const defaultDeps = (): SiteStoreDeps => ({
    fetch: (input, init) => fetch(input, init),
    now: () => Date.now(),
    visibility: () => (typeof document === 'undefined' ? undefined : document),
    startPolling: startVisiblePolling,
    hydrationWaitMs: HYDRATION_WAIT_MS,
});

function emptyState(siteId: string, now: number): SiteStoreState {
    return {
        siteId,
        hydrated: false,
        site: null,
        tariffs: [],
        priorCycle: null,
        today: null,
        todayEtag: null,
        hydratedTodayEtag: null,
        yesterday: null,
        historyStatus: null,
        power: null,
        powerError: null,
        connectionRequired: false,
        powerSettled: false,
        billSummary: null,
        billSummaryError: null,
        updatedAt: now,
    };
}

function timeOf(iso: string | null | undefined): number {
    const ms = iso ? Date.parse(iso) : NaN;
    return Number.isFinite(ms) ? ms : -Infinity;
}

/** Whether `next` is at least as fresh as `current` (later day, or same day fetched no earlier). */
function dayIsNewerOrSame(next: DayRecordJson, current: DayRecordJson | null): boolean {
    if (!current) return true;
    if (next.day !== current.day) return next.day > current.day;
    return timeOf(next.fetchedAt) >= timeOf(current.fetchedAt);
}

export class SiteStore {
    private state: SiteStoreState;
    private readonly listeners = new Set<() => void>();
    private retainCount = 0;
    private billSummaryRetainCount = 0;
    private stopPolling: (() => void) | null = null;
    private stopVisibilityListener: (() => void) | null = null;
    private wasHidden = false;
    private visibilityRegainedPending = false;
    private powerFetchedAt: number | null = null;
    private todayCheckedAt: number | null = null;
    private rolloverRefreshDay: string | null = null;
    private powerInFlight: Promise<void> | null = null;
    private todayInFlight: Promise<TodayRefreshOutcome> | null = null;
    private billSummaryInFlight: Promise<void> | null = null;
    private billSummaryAttemptedAt: number | null = null;
    private billSummaryTodayEtag: string | null = null;
    private billSummaryPeriodKey: string | null = null;
    private billSummarySiteDay: string | null = null;
    private billSummaryBaselineSet = false;
    private hydrationWaitOver = false;
    private hydrationGate: { promise: Promise<void>; release: () => void } | null = null;
    private readonly deps: SiteStoreDeps;

    constructor(siteId: string, deps: Partial<SiteStoreDeps> = {}) {
        this.deps = { ...defaultDeps(), ...deps };
        this.state = emptyState(siteId, this.deps.now());
    }

    getState = (): SiteStoreState => this.state;

    subscribe = (listener: () => void): (() => void) => {
        this.listeners.add(listener);
        return () => { this.listeners.delete(listener); };
    };

    notify(): void {
        for (const listener of [...this.listeners]) listener();
    }

    private update(patch: Partial<SiteStoreState>, notify = true): void {
        this.state = { ...this.state, ...patch, updatedAt: this.deps.now() };
        if (notify) this.notify();
    }

    /**
     * Merge a server render's data. Configuration (site, tariffs, cycle
     * balances) is replaced; `today`, `yesterday` and `power` are kept when
     * the store already holds something fresher (a later poll, or a render
     * that streamed before a newer one).
     */
    hydrate(initial: SiteStoreInitialData, options: { notify?: boolean } = {}): void {
        const wasHydrated = this.state.hydrated;
        const patch: Partial<SiteStoreState> = {
            hydrated: true,
            site: initial.site,
            tariffs: initial.tariffs,
            priorCycle: initial.priorCycle,
            hydratedTodayEtag: initial.todayEtag,
        };
        if (initial.today && dayIsNewerOrSame(initial.today, this.state.today)) {
            const sameRecord = this.state.today?.day === initial.today.day
                && this.state.today?.fetchedAt === initial.today.fetchedAt;
            patch.today = initial.today;
            patch.todayEtag = initial.todayEtag ?? (sameRecord ? this.state.todayEtag : null);
            if (this.state.today && this.state.today.day < initial.today.day) patch.yesterday = this.state.today;
        }
        if (initial.yesterday && dayIsNewerOrSame(initial.yesterday, patch.yesterday ?? this.state.yesterday)) {
            patch.yesterday = initial.yesterday;
        }
        if (initial.power && timeOf(initial.power.sources.liveStatusAt) > timeOf(this.state.power?.sources.liveStatusAt)) {
            patch.power = initial.power;
        }
        this.update(patch, options.notify ?? true);
        if (!wasHydrated && this.state.billSummary !== null) {
            this.syncBillSummaryBaseline();
        }
        this.endHydrationWait();
    }

    /** Merge a server-rendered `/bill-summary` seed; keeps a fresher client fetch. */
    hydrateBillSummary(seed: MobileBillSummary, options: { notify?: boolean } = {}): void {
        const current = this.state.billSummary;
        if (!current || timeOf(seed.sources.calculatedAt) >= timeOf(current.sources.calculatedAt)) {
            this.update({ billSummary: seed, billSummaryError: null }, options.notify ?? true);
            this.syncBillSummaryBaseline();
        }
    }

    private syncBillSummaryBaseline(): void {
        const nowDate = new Date(this.deps.now());
        const tz = this.state.site?.timezone;
        this.billSummaryTodayEtag = this.state.todayEtag;
        this.billSummaryPeriodKey = activePeriodKey(this.state.tariffs, tz, nowDate);
        this.billSummarySiteDay = tz ? formatYmdInTimeZone(nowDate, tz) : null;
        this.billSummaryBaselineSet = true;
    }

    private isBillSummaryActive(): boolean {
        return this.billSummaryRetainCount > 0 || (this.retainCount === 0 && this.state.billSummary !== null);
    }

    private shouldRevalidateBillSummary(nowMs: number, visibilityRegained: boolean): boolean {
        if (this.state.billSummaryError === 'unauthorized') return false;
        if (!this.billSummaryBaselineSet && !this.state.billSummary) {
            if (this.billSummaryRetainCount === 0 || (!this.state.hydrated && !this.hydrationWaitOver)) {
                return false;
            }
            return visibilityRegained
                || this.billSummaryAttemptedAt === null
                || nowMs - this.billSummaryAttemptedAt >= POWER_POLL_INTERVAL_MS - 1000;
        }
        if (visibilityRegained) return true;
        if (this.state.todayEtag !== null && this.state.todayEtag !== this.billSummaryTodayEtag) {
            return true;
        }
        const tz = this.state.site?.timezone;
        const nowDate = new Date(nowMs);
        if (tz) {
            const currentDay = formatYmdInTimeZone(nowDate, tz);
            if (this.billSummarySiteDay !== null && currentDay !== this.billSummarySiteDay) {
                return true;
            }
            const currentPeriod = activePeriodKey(this.state.tariffs, tz, nowDate);
            if (this.billSummaryPeriodKey !== null && currentPeriod !== this.billSummaryPeriodKey) {
                return true;
            }
        }
        const cycleEnd = this.state.billSummary?.currentBill.cycleEnd;
        if (cycleEnd) {
            const cycleEndMs = Date.parse(cycleEnd);
            if (Number.isFinite(cycleEndMs) && nowMs >= cycleEndMs) {
                return true;
            }
        }
        return false;
    }

    private maybeRevalidateBillSummary(nowMs = this.deps.now(), visibilityRegained = false): void {
        if (!this.isBillSummaryActive()) return;
        if (this.shouldRevalidateBillSummary(nowMs, visibilityRegained)) {
            void this.refreshBillSummary();
        }
    }

    /** Stop holding today refreshes for a render (it arrived, brought nothing, or failed). */
    endHydrationWait(): void {
        this.hydrationWaitOver = true;
        this.hydrationGate?.release();
        this.hydrationGate = null;
    }

    private waitForHydration(): Promise<void> {
        if (this.state.hydrated || this.hydrationWaitOver) return Promise.resolve();
        if (!this.hydrationGate) {
            let resolve!: () => void;
            const promise = new Promise<void>(r => { resolve = r; });
            const timer = setTimeout(() => this.endHydrationWait(), this.deps.hydrationWaitMs);
            this.hydrationGate = { promise, release: () => { clearTimeout(timer); resolve(); } };
        }
        return this.hydrationGate.promise;
    }

    /** Keep polling while at least one view holds the store; returns a release function. */
    retain(options: { billSummary?: boolean } = {}): () => void {
        this.retainCount += 1;
        if (options.billSummary) this.billSummaryRetainCount += 1;
        if (this.retainCount === 1) {
            const visibility = this.deps.visibility();
            this.wasHidden = Boolean(visibility && visibility.visibilityState !== 'visible');
            if (visibility) {
                const onVisibilityChange = () => {
                    if (visibility.visibilityState === 'visible') {
                        if (this.wasHidden) {
                            this.wasHidden = false;
                            this.visibilityRegainedPending = true;
                            if (this.isBillSummaryActive()) {
                                this.visibilityRegainedPending = false;
                                void this.refreshBillSummary();
                            }
                        }
                    } else {
                        this.wasHidden = true;
                    }
                };
                visibility.addEventListener('visibilitychange', onVisibilityChange);
                this.stopVisibilityListener = () => visibility.removeEventListener('visibilitychange', onVisibilityChange);
            }
            this.stopPolling = this.deps.startPolling(visibility, () => this.tick(), POWER_POLL_INTERVAL_MS, true);
        }
        let released = false;
        return () => {
            if (released) return;
            released = true;
            this.retainCount -= 1;
            if (options.billSummary) this.billSummaryRetainCount -= 1;
            if (this.retainCount === 0) {
                this.stopPolling?.();
                this.stopPolling = null;
                this.stopVisibilityListener?.();
                this.stopVisibilityListener = null;
            }
        };
    }

    /** One visible tick: refresh whatever is due. */
    tick(): void {
        const now = this.deps.now();
        if (this.powerFetchedAt === null || now - this.powerFetchedAt >= POWER_POLL_INTERVAL_MS - 1000) {
            void this.refreshPower();
        }
        const siteDay = this.state.site?.timezone
            ? formatYmdInTimeZone(new Date(now), this.state.site.timezone)
            : null;
        const rolledOver = Boolean(
            this.state.today
            && siteDay
            && this.state.today.day !== siteDay
            && this.rolloverRefreshDay !== siteDay,
        );
        if (rolledOver) {
            this.rolloverRefreshDay = siteDay;
        }
        if (rolledOver || this.todayCheckedAt === null || now - this.todayCheckedAt >= TODAY_REFRESH_INTERVAL_MS - 1000) {
            void this.refreshToday();
        }
        const visibilityRegained = this.visibilityRegainedPending;
        this.visibilityRegainedPending = false;
        this.maybeRevalidateBillSummary(now, visibilityRegained);
    }

    /** `GET /power?cached=1`: the 60-second cached reading, behind the server's live-refresh claim. */
    refreshPower(): Promise<void> {
        if (this.powerInFlight) return this.powerInFlight;
        this.powerFetchedAt = this.deps.now();
        this.powerInFlight = (async () => {
            try {
                const power = await fetchSitePower(this.state.siteId, { cached: true, fetch: this.deps.fetch });
                this.update({ power, powerError: null, connectionRequired: false, powerSettled: true });
            } catch (error) {
                if (error instanceof DOMException && error.name === 'AbortError') return;
                const status = error instanceof SiteLiveDataFetchError ? error.status : 0;
                const connectionRequired = status === 409
                    && (error as SiteLiveDataFetchError).code === 'TESLA_CONNECTION_REQUIRED';
                if (!connectionRequired && status !== 401) console.warn('Failed to refresh site power:', error);
                this.update({
                    powerError: status === 401 ? 'unauthorized' : connectionRequired ? 'connection-required' : 'failed',
                    connectionRequired: connectionRequired || this.state.connectionRequired,
                    powerSettled: true,
                });
            } finally {
                this.powerInFlight = null;
            }
        })();
        return this.powerInFlight;
    }

    /**
     * `POST /days/today/refresh` with the held etag. Concurrent callers (the
     * header poll and DataSyncer) share one request. `unchanged` keeps the
     * stored record; a record for a later site day moves `today` to `yesterday`.
     * Before the first hydration it waits (briefly) for the streamed render,
     * so a cold load sends the rendered etag instead of refetching the day.
     */
    refreshToday(request: Omit<TodayRefreshRequest, 'knownEtag'> = {}): Promise<TodayRefreshOutcome> {
        if (this.todayInFlight) return this.todayInFlight;
        this.todayCheckedAt = this.deps.now();
        this.todayInFlight = (async () => {
            try {
                await this.waitForHydration();
                const knownEtag = this.state.today ? this.state.todayEtag : null;
                const outcome = await requestTodayRefresh(this.deps.fetch, this.state.siteId, { ...request, knownEtag });
                if (outcome.kind === 'connection-required') {
                    this.update({ connectionRequired: true });
                } else if (outcome.kind === 'ok') {
                    const { response } = outcome;
                    const patch: Partial<SiteStoreState> = { historyStatus: response.status };
                    if (!response.unchanged && response.day) {
                        // A render may have hydrated a fresher record while
                        // this request was in flight: never roll it back.
                        const current = this.state.today;
                        if (dayIsNewerOrSame(response.day, current)) {
                            if (current && current.day < response.day.day) patch.yesterday = current;
                            patch.today = response.day;
                            patch.todayEtag = response.etag;
                        }
                    } else if (response.unchanged && this.state.todayEtag === knownEtag) {
                        // Only confirm the etag the request was about; a record
                        // hydrated meanwhile keeps its own.
                        patch.todayEtag = response.etag ?? this.state.todayEtag;
                    }
                    this.update(patch);
                    this.maybeRevalidateBillSummary();
                }
                return outcome;
            } finally {
                this.todayInFlight = null;
            }
        })();
        return this.todayInFlight;
    }

    /** `GET /bill-summary`: server-authoritative cycle bill & load timing; keeps last good value on failure. */
    refreshBillSummary(): Promise<void> {
        if (this.billSummaryInFlight) return this.billSummaryInFlight;
        this.billSummaryAttemptedAt = this.deps.now();
        this.billSummaryInFlight = (async () => {
            const snapshotEtag = this.state.todayEtag;
            const nowAtStart = new Date(this.deps.now());
            const tz = this.state.site?.timezone;
            const snapshotPeriod = activePeriodKey(this.state.tariffs, tz, nowAtStart);
            const snapshotDay = tz ? formatYmdInTimeZone(nowAtStart, tz) : null;
            try {
                const res = await this.deps.fetch(`/api/site/${encodeURIComponent(this.state.siteId)}/bill-summary`, {
                    cache: 'no-store',
                });
                if (res.status === 401) {
                    this.update({ billSummaryError: 'unauthorized' });
                    return;
                }
                if (!res.ok) {
                    if (res.status !== 404) {
                        console.warn(`Failed to refresh bill summary (${res.status})`);
                    }
                    this.update({ billSummaryError: 'failed' });
                    return;
                }
                const summary = await res.json() as MobileBillSummary;
                const current = this.state.billSummary;
                const patch: Partial<SiteStoreState> = { billSummaryError: null };
                if (!current || timeOf(summary.sources.calculatedAt) >= timeOf(current.sources.calculatedAt)) {
                    patch.billSummary = summary;
                }
                this.update(patch);
                this.billSummaryTodayEtag = snapshotEtag;
                this.billSummaryPeriodKey = snapshotPeriod;
                this.billSummarySiteDay = snapshotDay;
                this.billSummaryBaselineSet = true;
            } catch (error) {
                if (error instanceof DOMException && error.name === 'AbortError') return;
                console.warn('Failed to refresh bill summary:', error);
                this.update({ billSummaryError: 'failed' });
            } finally {
                this.billSummaryInFlight = null;
            }
        })();
        return this.billSummaryInFlight;
    }
}

const registry = new Map<string, SiteStore>();

/** The shared store for `siteId`. Browser only. */
export function getSiteStore(siteId: string): SiteStore {
    if (typeof window === 'undefined') {
        throw new Error('getSiteStore is browser-only; server renders read SiteStoreInitialData.');
    }
    let store = registry.get(siteId);
    if (!store) {
        store = new SiteStore(siteId);
        registry.set(siteId, store);
    }
    return store;
}

/** Test hook: forget every store. */
export function resetSiteStoresForTests(): void {
    registry.clear();
}
