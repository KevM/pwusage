import type { MobileLivePowerContract } from '../mobile-dashboard-contract';
import type { SiteLiveDataHeadroom, SiteLiveSparklines, SiteLiveSparklineScales } from '../site-live-data-client';
import { buildSparklines, deriveActiveTariffLabel, deriveLoadHeadroom } from './derive';
import type { SiteStoreState } from './site-store';

/** Everything the live header strip shows, derived locally from the store. */
export interface SiteLiveView {
    status: 'loading' | 'ready' | 'unavailable';
    power: MobileLivePowerContract | null;
    sparklines: SiteLiveSparklines;
    sparklineScales: SiteLiveSparklineScales;
    loadHeadroom: SiteLiveDataHeadroom | null;
    activeTariff: string;
    connectionRequired: boolean;
}

const EMPTY_SPARKLINES: SiteLiveSparklines = { solar: [], grid: [], load: [] };
const ZERO_SCALE = { minWatts: 0, maxWatts: 0 };
const EMPTY_SCALES: SiteLiveSparklineScales = { solar: ZERO_SCALE, grid: ZERO_SCALE, load: ZERO_SCALE };

export function deriveSiteLiveView(state: SiteStoreState | null): SiteLiveView {
    if (!state) {
        return {
            status: 'loading', power: null, sparklines: EMPTY_SPARKLINES, sparklineScales: EMPTY_SCALES,
            loadHeadroom: null, activeTariff: 'Unknown', connectionRequired: false,
        };
    }
    const now = new Date(state.updatedAt);
    const timeZone = state.site?.timezone ?? null;
    const { series, scales } = buildSparklines([state.yesterday, state.today], state.power, now);
    let loadHeadroom: SiteLiveDataHeadroom | null = null;
    try {
        loadHeadroom = deriveLoadHeadroom({ tariffs: state.tariffs, timeZone, today: state.today, priorCycle: state.priorCycle, now });
    } catch (error) {
        // Never fail the live strip over the glyph.
        console.warn('[site-store] headroom unavailable:', error);
    }
    return {
        status: state.power ? 'ready' : state.powerSettled ? 'unavailable' : 'loading',
        power: state.power,
        sparklines: series,
        sparklineScales: scales,
        loadHeadroom,
        activeTariff: deriveActiveTariffLabel(state.tariffs, timeZone, now),
        connectionRequired: state.connectionRequired,
    };
}
