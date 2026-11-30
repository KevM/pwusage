import { renderToStaticMarkup } from 'react-dom/server';
import { describe, it, expect } from 'vitest';
import { TodayEnergyChart } from './TodayEnergyChart';
import type { EnergyData } from '@/lib/db';

describe('TodayEnergyChart', () => {
	it('renders usage line from load_power data', () => {
		const todayStart = new Date('2026-05-11T00:00:00');
		const now = new Date('2026-05-11T12:00:00');
		const rows: EnergyData[] = [
			{
				timestamp: todayStart,
				site_id: 'test-site',
				tariff_id: 1,
				tariff_schedule_id: null,
				load_power: 1500,
				solar_power: 0,
				grid_power: 1500,
				battery_power: 0,
				battery_soc: 50,
			},
			{
				timestamp: new Date('2026-05-11T00:05:00'),
				site_id: 'test-site',
				tariff_id: 1,
				tariff_schedule_id: null,
				load_power: 2000,
				solar_power: 0,
				grid_power: 2000,
				battery_power: 0,
				battery_soc: 50,
			},
			{
				timestamp: now,
				site_id: 'test-site',
				tariff_id: 1,
				tariff_schedule_id: null,
				load_power: 1000,
				solar_power: 500,
				grid_power: 500,
				battery_power: 0,
				battery_soc: 50,
			},
		];

		const html = renderToStaticMarkup(
			<TodayEnergyChart rows={rows} todayStart={todayStart} now={now} timezone="America/Los_Angeles" />
		);

		// Check legend includes Usage
		expect(html).toContain('Usage');
	});

	it('plots one point per 5-minute row', () => {
		const todayStart = new Date('2026-05-11T00:00:00');
		const now = new Date('2026-05-11T01:00:00');
		const rows: EnergyData[] = Array.from({ length: 13 }, (_, i) => ({
			timestamp: new Date(todayStart.getTime() + i * 5 * 60 * 1000),
			site_id: 'test-site',
			tariff_id: 1,
			tariff_schedule_id: null,
			load_power: 300,
			solar_power: 100,
			grid_power: 200,
			battery_power: 0,
			battery_soc: 50,
		}));

		const html = renderToStaticMarkup(
			<TodayEnergyChart rows={rows} todayStart={todayStart} now={now} timezone="America/Los_Angeles" />
		);

		// The solar line is the only path with the 2.5 stroke width.
		const solar = html.match(/<path d="([^"]*)"[^>]*stroke-width="2.5"/);
		expect(solar).not.toBeNull();
		expect(solar![1].match(/[ML]/g)).toHaveLength(13);
	});

	it('handles no data without crashing', () => {
		const todayStart = new Date('2026-05-11T00:00:00');
		const now = new Date('2026-05-11T12:00:00');

		const html = renderToStaticMarkup(
			<TodayEnergyChart rows={[]} todayStart={todayStart} now={now} timezone="America/Los_Angeles" />
		);

		expect(html).toContain('Not enough data yet');
	});

	it('formats currentPower values in legend assuming Watts (W to kW conversion)', () => {
		const todayStart = new Date('2026-05-11T00:00:00');
		const now = new Date('2026-05-11T12:00:00');
		const rows: EnergyData[] = [
			{
				timestamp: todayStart,
				site_id: 'test-site',
				tariff_id: 1,
				tariff_schedule_id: null,
				load_power: 1000,
				solar_power: 500,
				grid_power: 500,
				battery_power: 0,
				battery_soc: 50,
			},
			{
				timestamp: now,
				site_id: 'test-site',
				tariff_id: 1,
				tariff_schedule_id: null,
				load_power: 1000,
				solar_power: 500,
				grid_power: 500,
				battery_power: 0,
				battery_soc: 50,
			},
		];

		const html = renderToStaticMarkup(
			<TodayEnergyChart
				rows={rows}
				todayStart={todayStart}
				now={now}
				timezone="America/Los_Angeles"
				currentPower={{
					solar: 2800,   // 2800 W -> 2.8 kW
					grid: -1600,   // -1600 W -> -1.6 kW
					load: 1200,    // 1200 W -> 1.2 kW
					battery: -800, // -800 W -> -0.8 kW
				}}
			/>
		);

		expect(html).toContain('2.8 kW');
		expect(html).toContain('-1.6 kW');
		expect(html).toContain('1.2 kW');
		expect(html).toContain('-0.8 kW');
	});

	describe('solar forecast', () => {
		const todayStart = new Date('2026-05-11T00:00:00');
		const now = new Date('2026-05-11T12:00:00');
		const dayEnd = new Date(todayStart.getTime() + 24 * 60 * 60 * 1000);
		const HOUR = 60 * 60 * 1000;

		const makeRows = (): EnergyData[] =>
			[0, 5, 12 * 60].map((min, i) => ({
				timestamp: new Date(todayStart.getTime() + min * 60 * 1000),
				site_id: 'test-site',
				tariff_id: 1,
				tariff_schedule_id: null,
				load_power: 50, // Wh per 5 min = 0.6 kW
				solar_power: i === 2 ? 40 : 0,
				grid_power: 50,
				battery_power: 0,
				battery_soc: 50,
			}));

		/** Hourly triangle from 06:00 to 18:00 local peaking at peakKw at noon. */
		const makeForecast = (peakKw: number) => ({
			intervals: Array.from({ length: 12 }, (_, i) => {
				const startMs = todayStart.getTime() + (6 + i) * HOUR;
				const hour = 6 + i;
				return {
					periodStart: startMs / 1000,
					periodEnd: (startMs + HOUR) / 1000,
					powerKw: Math.max(0.1, peakKw * (1 - Math.abs(hour - 12) / 6)),
				};
			}),
			attribution: { label: 'Forecast by Open-Meteo.', url: 'https://open-meteo.com/' },
		});

		const render = (props: Partial<React.ComponentProps<typeof TodayEnergyChart>> = {}) =>
			renderToStaticMarkup(
				<TodayEnergyChart rows={makeRows()} todayStart={todayStart} now={now} timezone="America/Los_Angeles" {...props} />
			);

		const labelCount = (html: string) => (html.match(/<text[^>]*text-anchor="middle"/g) ?? []).length;

		it('draws a dotted forecast line before the solar line', () => {
			const html = render({ dayEnd, solarForecast: makeForecast(5) });
			expect(html).toContain('data-series="solar-forecast"');
			expect(html).toContain('stroke-dasharray="0 4"');
			expect(html.indexOf('solar-forecast')).toBeLessThan(html.lastIndexOf('stroke-amber-500'));
		});

		it('shows the forecast legend and attribution', () => {
			const html = render({ dayEnd, solarForecast: makeForecast(5) });
			expect(html).toContain('Forecast:');
			expect(html).toContain('Forecast by Open-Meteo.');
			expect(html).toContain('href="https://open-meteo.com/"');
		});

		it('extends the axis past now with a now marker', () => {
			const withForecast = render({ dayEnd, solarForecast: makeForecast(5) });
			const without = render();
			expect(withForecast).toContain('data-marker="now"');
			expect(labelCount(withForecast)).toBeGreaterThan(labelCount(without));
		});

		it('scales Y to the forecast peak', () => {
			const html = render({ dayEnd, solarForecast: makeForecast(9) });
			expect(html).toMatch(/>10<\/text>/);
		});

		it('renders unchanged without a forecast', () => {
			const omitted = render();
			const withNull = render({ solarForecast: null });
			expect(withNull).toBe(omitted);
			for (const marker of ['solar-forecast', 'data-marker="now"', 'Open-Meteo']) {
				expect(omitted).not.toContain(marker);
			}
		});
	});
});
