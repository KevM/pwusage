import type { ReactNode } from 'react';
import { loadAuthorizedSiteStoreData } from '@/lib/site-store/load-site-store-initial';
import { SiteStoreProvider } from '@/lib/site-store/use-site-store';

/**
 * Shared shell for every `/site/[id]` view (Bill, Smart Shift, History,
 * Settings, Live): hydrates the client SiteStore once per entry, so tab
 * switches and the header strip reuse the same live state instead of
 * refetching it.
 *
 * The page renders immediately: the store's data streams in behind it and
 * hydrates when it arrives. Pages keep owning their sign-in, reconnect,
 * access, not-found and setup screens; without access or a site (or when the
 * read fails) nothing is hydrated. The read never calls Tesla.
 */
export default async function SiteLayout({ children, params }: {
    children: ReactNode;
    params: Promise<{ id: string }>;
}) {
    const { id } = await params;
    return (
        <SiteStoreProvider siteId={id} initial={loadAuthorizedSiteStoreData(id)}>
            {children}
        </SiteStoreProvider>
    );
}
