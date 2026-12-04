import { renderToStaticMarkup } from 'react-dom/server';
import { describe, expect, it, vi } from 'vitest';
import { LiveDetailView } from './LiveDetailView';

vi.mock('next/navigation', () => ({
    useRouter: () => ({ refresh: () => {} }),
}));

function renderView() {
    return renderToStaticMarkup(
        <LiveDetailView
            siteId="123"
            siteName="Test Site"
            siteTimezone="America/Los_Angeles"
            batterySoC={50}
            batteryPower={0}
            solarPower={0}
            gridPower={0}
            loadPower={0}
            today={[]}
            todayTotals={{ homeKwh: 0, solarKwh: 0, gridNetKwh: 0, importKwh: 0, exportKwh: 0, batteryNetKwh: 0, latestBatterySoc: null }}
            todayChartRows={[]}
            todayStart={new Date('2026-08-24T07:00:00Z')}
            now={new Date('2026-08-24T19:00:00Z')}
            hasTariff={false}
            loadTiming={null}
            batteryHold={null}
            batteryNotice={null}
            sankeySnapshotSvg={null}
            sankeyCumulativeSvg={null}
        />
    );
}

describe('LiveDetailView', () => {
    it('renders Smart Shift below Today chart and before SankeyCard', () => {
        const html = renderToStaticMarkup(
            <LiveDetailView
                siteId="123"
                siteName="Test Site"
                siteTimezone="America/Los_Angeles"
                batterySoC={50}
                batteryPower={0}
                solarPower={0}
                gridPower={0}
                loadPower={0}
                today={[]}
                todayTotals={{ homeKwh: 0, solarKwh: 0, gridNetKwh: 0, importKwh: 0, exportKwh: 0, batteryNetKwh: 0, latestBatterySoc: null }}
                todayChartRows={[]}
                todayStart={new Date('2026-08-24T07:00:00Z')}
                now={new Date('2026-08-24T19:00:00Z')}
                hasTariff={false}
                loadTiming={null}
                batteryHold={null}
                batteryNotice={null}
                sankeySnapshotSvg="<svg>snapshot</svg>"
                sankeyCumulativeSvg="<svg>cumulative</svg>"
            />
        );
        const chartAt = html.indexOf('Test Site');
        const loadTimingAt = html.indexOf('Smart Shift this cycle');
        const sankeyAt = html.indexOf('Energy Value Flow');

        expect(chartAt).toBeGreaterThanOrEqual(0);
        expect(loadTimingAt).toBeGreaterThanOrEqual(0);
        expect(sankeyAt).toBeGreaterThanOrEqual(0);
        expect(chartAt).toBeLessThan(loadTimingAt);
        expect(loadTimingAt).toBeLessThan(sankeyAt);
    });

    it('still renders the Today so far section', () => {
        expect(renderView()).toContain('Today so far');
    });

    it('shows waiting message on midnight rollover instead of yesterday totals', () => {
        const html = renderToStaticMarkup(
            <LiveDetailView
                siteId="123"
                siteName="Test Site"
                siteTimezone="America/Los_Angeles"
                batterySoC={null}
                batteryPower={0}
                solarPower={0}
                gridPower={0}
                loadPower={0}
                today={[]}
                waitingForTodayReading
                todayTotals={{ homeKwh: 0, solarKwh: 0, gridNetKwh: 0, importKwh: 0, exportKwh: 0, batteryNetKwh: 0, latestBatterySoc: null }}
                todayChartRows={[]}
                todayStart={new Date('2026-08-25T07:00:00Z')}
                now={new Date('2026-08-25T07:02:00Z')}
                hasTariff={false}
                loadTiming={null}
                batteryHold={null}
                batteryNotice={null}
                sankeySnapshotSvg={null}
                sankeyCumulativeSvg={null}
            />
        );
        expect(html).toContain('Waiting for today’s first reading.');
    });

    it('passes the solar forecast to the Today chart', () => {
        const todayStart = new Date('2026-08-24T07:00:00Z');
        const now = new Date('2026-08-24T19:00:00Z');
        const rows = [0, 5, 12 * 60].map((min) => ({
            timestamp: new Date(todayStart.getTime() + min * 60 * 1000),
            site_id: 'test-site',
            tariff_id: 1,
            tariff_schedule_id: null,
            load_power: 50,
            solar_power: 40,
            grid_power: 50,
            battery_power: 0,
            battery_soc: 50,
        }));
        const startSec = todayStart.getTime() / 1000 + 6 * 3600;
        const html = renderToStaticMarkup(
            <LiveDetailView
                siteId="123"
                siteName="Test Site"
                siteTimezone="America/Los_Angeles"
                batterySoC={50}
                batteryPower={0}
                solarPower={0}
                gridPower={0}
                loadPower={0}
                today={[]}
                todayTotals={{ homeKwh: 0, solarKwh: 0, gridNetKwh: 0, importKwh: 0, exportKwh: 0, batteryNetKwh: 0, latestBatterySoc: null }}
                todayChartRows={rows}
                todayStart={todayStart}
                todayEnd={new Date(todayStart.getTime() + 24 * 3600 * 1000)}
                now={now}
                hasTariff={false}
                loadTiming={null}
                batteryHold={null}
                batteryNotice={null}
                sankeySnapshotSvg={null}
                sankeyCumulativeSvg={null}
                solarForecast={{
                    intervals: [
                        { periodStart: startSec, periodEnd: startSec + 3600, powerKw: 2 },
                        { periodStart: startSec + 3600, periodEnd: startSec + 7200, powerKw: 3 },
                        { periodStart: startSec + 7200, periodEnd: startSec + 10800, powerKw: 2 },
                    ],
                    attribution: { label: 'Forecast by Open-Meteo.', url: 'https://open-meteo.com/' },
                }}
            />
        );
        expect(html).toContain('data-series="solar-forecast"');
        expect(html).toContain('Forecast by Open-Meteo.');
    });
});
