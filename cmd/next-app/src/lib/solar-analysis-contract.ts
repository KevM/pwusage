import type { evaluateSavingsWasm } from './savings-wasm';
import type { evaluateSolarHealthWasm, SolarHealthWeather } from './solar-health-wasm';

export interface WeatherSnapshot extends SolarHealthWeather {
    location: string;
    from: string;
    through: string;
}

export interface SolarAnalysisSnapshot {
    computedAt: string;
    historyFrom: string | null;
    historyThrough: string | null;
    historyCoverage?: 'complete' | 'loading' | 'reconnect' | 'partial';
    weatherFrom: string | null;
    weatherComplete: boolean | null;
    weatherThrough: string | null;
    currency: string;
    solarHealth: Awaited<ReturnType<typeof evaluateSolarHealthWasm>> | null;
    solarHealthUnavailable: 'no_location' | 'no_layout' | 'no_history' | null;
    savings: Awaited<ReturnType<typeof evaluateSavingsWasm>> | null;
    savingsUnavailable: 'no_history' | 'no_rate_plan' | 'no_fixed_comparison_plan' | 'repricing' | null;
}
