import type { Metadata } from 'next';
import { observePage, logSessionRejection } from '@/lib/observability';
import { getAuthorizedSites, getCurrentUser } from '@/lib/auth-checks';
import { resolveReauthReason } from '@/lib/reauth';
import { callbackPathWithQuery } from '@/lib/callback-path';
import { SignInRequired } from '@/components/auth/SignInRequired';
import { DashboardCards, ProductWithLiveData } from '@/components/DashboardCards';
import Link from 'next/link';
import { createTeslaClientForUser } from '@/lib/tesla-client-factory';
import { NoSupportedProducts } from '@/components/NoSupportedProducts';
import { NoPowerwallYet } from '@/components/no-powerwall-yet';
import { PageHeader } from '@/components/ui/PageHeader';
import { PageShell } from '@/components/ui/PageShell';

export const metadata: Metadata = { title: 'Tesla Products | Powerwall Usage' };

export const dynamic = 'force-dynamic';

interface VehicleMeta {
    state?: string;
    vehicle_id?: number;
    option_codes?: string;
}

type ProductsSearchParams = Promise<{ debugNoEnergy?: string | string[] }>;

export default observePage('/products', async function ProductsPage({ searchParams }: { searchParams: ProductsSearchParams }) {
    const query = await searchParams;
    const debugNoEnergyRaw = query.debugNoEnergy;
    const debugNoEnergy = Array.isArray(debugNoEnergyRaw) ? debugNoEnergyRaw.includes('1') : debugNoEnergyRaw === '1';
    const shouldHideEnergyForDebug = process.env.NODE_ENV !== 'production' && debugNoEnergy;

    // DB-backed: a session revoked by sign-out-everywhere must not reach the
    // user's Tesla account even though its JWT signature is still valid.
    const reason = await resolveReauthReason();
    if (reason) {
        if (reason === 'signed-out') logSessionRejection('missing-cookie');
        return <SignInRequired reason={reason} callbackPath={callbackPathWithQuery('/products', query)} />;
    }

    // Start Tesla's product list now so the energy-site read doesn't wait on it.
    // The lookup settles to [] on failure, keeping the energy cards.
    const vehicleProductsPromise = loadVehicleProducts();

    // Cards start from id + name; DashboardCards fetches live data itself.
    const sites = shouldHideEnergyForDebug ? [] : await getAuthorizedSites();
    const energyProducts: ProductWithLiveData[] = sites.map(s => ({
        id: s.id,
        site_name: s.name,
        energy_site_id: s.id,
        percentage_charged: 0,
        currentTariff: 'Loading...',
        liveBatteryPower: 0,
        liveSolarPower: 0,
        liveLoadPower: 0,
        liveGridPower: 0,
        type: 'energy' // Marker
    }));
    const vehicleProducts = await vehicleProductsPromise;

    const products = [...energyProducts, ...vehicleProducts];
    const hasEnergyProducts = energyProducts.length > 0;

    return (
        <PageShell maxWidth="6xl" className="mt-8">
            <div className="space-y-6">
                <PageHeader title="Tesla Products" density="compact" />
                {!hasEnergyProducts && (
                    <NoPowerwallYet />
                )}
                {products.length > 0 ? (
                    <DashboardCards initialProducts={products} />
                ) : (
                    <NoSupportedProducts />
                )}
                {!hasEnergyProducts && (
                    <p className="text-sm text-muted-foreground">
                        Not planning to use pwusage? <Link tabIndex={0} href="/account-delete" prefetch={false} className="text-primary underline">Delete your account</Link>.
                    </p>
                )}
            </div>
        </PageShell>
    );
});

async function loadVehicleProducts(): Promise<ProductWithLiveData[]> {
    const currentUser = await getCurrentUser();
    if (!currentUser) return [];
    try {
        const client = await createTeslaClientForUser(currentUser.id);
        if (!client) return [];
        const fleetProducts = await client.getProducts();
        return fleetProducts
            .filter((product) => product.resource_type === 'vehicle' || !!product.vehicle_id || !!product.vin)
            .map((product) => {
                const displayName = product.display_name || product.site_name || 'Tesla Vehicle';
                const vehicleIdentifier = product.vehicle_id?.toString() || product.id_s || product.id;
                const meta: VehicleMeta = {
                    state: product.state,
                    vehicle_id: product.vehicle_id,
                    option_codes: product.option_codes
                };

                return {
                    id: `vehicle-${vehicleIdentifier}`,
                    site_name: displayName,
                    energy_site_id: `vehicle-${vehicleIdentifier}`,
                    percentage_charged: 0,
                    currentTariff: product.vin || '--',
                    liveBatteryPower: 0,
                    liveSolarPower: 0,
                    liveLoadPower: 0,
                    liveGridPower: 0,
                    type: 'vehicle',
                    meta
                };
            });
    } catch (error) {
        console.warn('[ProductsPage] Failed to load vehicle products:', error);
        return [];
    }
}
