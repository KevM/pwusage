'use client';

import { Suspense, use, useEffect, useMemo, useSyncExternalStore, type ReactNode } from 'react';
import { isValidSiteId } from '../site-live-data-client';
import { deriveSiteLiveView, type SiteLiveView } from './site-live-view';
import { getSiteStore, type SiteStore, type SiteStoreInitialData, type SiteStoreState } from './site-store';

const noopSubscribe = () => () => {};
const nullSnapshot = () => null;

function browserStore(siteId: string): SiteStore | null {
    return typeof window === 'undefined' || !isValidSiteId(siteId) ? null : getSiteStore(siteId);
}

function SiteStoreHydrator({ siteId, initial }: { siteId: string; initial: Promise<SiteStoreInitialData | null> }) {
    const data = use(initial);
    useEffect(() => {
        const store = browserStore(siteId);
        // Nothing to hydrate (no access, no site, a failed read): let held
        // today refreshes go now rather than after the wait times out.
        if (data) store?.hydrate(data);
        else store?.endHydrationWait();
    }, [siteId, data]);
    return null;
}

/**
 * Hydrates the shared SiteStore from the `/site/[id]` layout's server read.
 * Children render at once; the data streams in and hydrates the store when
 * it arrives (the global header, outside the layout, shares the same store).
 */
export function SiteStoreProvider({ siteId, initial, children }: {
    siteId: string;
    initial: Promise<SiteStoreInitialData | null>;
    children: ReactNode;
}) {
    return (
        <>
            {children}
            <Suspense fallback={null}>
                <SiteStoreHydrator siteId={siteId} initial={initial} />
            </Suspense>
        </>
    );
}

/**
 * The SiteStore's state for `siteId` (null during server render and
 * hydration). `poll` keeps power and today fresh while the component is
 * mounted and the tab is visible.
 */
export function useSiteStoreState(
    siteId: string,
    options: { poll?: boolean; billSummary?: boolean } = {},
): SiteStoreState | null {
    const store = browserStore(siteId);
    const state = useSyncExternalStore(
        store ? store.subscribe : noopSubscribe,
        store ? store.getState : nullSnapshot,
        nullSnapshot,
    );
    const poll = options.poll ?? false;
    const billSummary = options.billSummary ?? false;
    useEffect(() => {
        if (!store || !poll) return undefined;
        return store.retain({ billSummary });
    }, [store, poll, billSummary]);
    return state;
}

/** The live header projection: power, sparklines, headroom and active tariff. */
export function useSiteLiveView(siteId: string, options: { poll?: boolean } = {}): SiteLiveView {
    const state = useSiteStoreState(siteId, options);
    return useMemo(() => deriveSiteLiveView(state), [state]);
}
