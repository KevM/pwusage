// @vitest-environment happy-dom

import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import type { EvCalendarForecastDTO } from '@/lib/ev-calendar/ev-calendar-forecast-service';
import { BillPlannedEvCallout } from '../bill/BillPlannedEvCallout';
import { EvCalendarForecastCard } from './EvCalendarForecastCard';

function makeForecast(overrides: Partial<EvCalendarForecastDTO> = {}): EvCalendarForecastDTO {
    return {
        siteId: 's1',
        timeZone: 'America/Los_Angeles',
        currencyCode: 'USD',
        hasCalendars: true,
        subscriptions: [{
            id: 'sub-1',
            siteId: 's1',
            label: 'Family',
            urlHost: 'calendar.example.com',
            taggedOnly: false,
            maxRoundTripMiles: 300,
            lastFetchedAt: '2026-12-07T18:00:00Z',
            lastParsedAt: '2026-12-07T18:00:00Z',
            lastStatus: 'ok',
            createdAt: '2026-12-01T00:00:00Z',
            updatedAt: '2026-12-07T18:00:00Z',
        }],
        lastSyncedAt: '2026-12-07T18:00:00Z',
        syncStatus: 'ok',
        detectedCharge: {
            vehicleJobId: 'car-1',
            vehicleName: 'Ioniq 5',
            addedWallKwh: 34,
            estimatedSocPct: 80,
            chargeEndedAt: '2026-12-07T15:00:00Z',
            candidates: [{ vehicleJobId: 'car-1', vehicleName: 'Ioniq 5', estimatedSocPct: 80 }],
        },
        vehicles: [{
            vehicleJobId: 'car-1',
            vehicleName: 'Ioniq 5',
            capacityKwh: 77,
            targetStateOfCharge: 80,
            comfortFloorPct: 20,
            estimatedSoc: {
                socPct: 45,
                source: 'estimated_drift',
                confidence: 'estimated',
                recordedAt: '2026-12-07T14:00:00Z',
            },
            status: 'planned',
            mode: 'two_charges',
            avoidedChargeNote: null,
            total10DayWallKwh: 50,
            coveredDays: 1,
            dailyTotals: [{ date: '2026-12-08', totalWallKwh: 22, tripCount: 1 }],
            charge1: {
                startAt: '2026-12-08T04:00:00Z',
                endAt: '2026-12-08T06:30:00Z',
                deadlineAt: '2026-12-08T17:00:00Z',
                wallKwh: 22,
                fromSocPct: 45,
                toSocPct: 80,
                periodName: 'Off-Peak',
                estimatedCost: 3.3,
                baselineCost: 5.7,
                estimatedSavings: 2.4,
                usesExportCushion: false,
                exportCushionKwh: 0,
                gridKwh: 22,
                coveredThroughDate: '2026-12-09',
            },
            charge2: {
                startAt: '2026-12-10T04:00:00Z',
                endAt: '2026-12-10T07:00:00Z',
                deadlineAt: '2026-12-10T17:00:00Z',
                wallKwh: 28,
                fromSocPct: 30,
                toSocPct: 80,
                periodName: 'Off-Peak',
                estimatedCost: 4.2,
                baselineCost: 6.1,
                estimatedSavings: 1.9,
                usesExportCushion: false,
                exportCushionKwh: 0,
                gridKwh: 28,
                coveredThroughDate: '2026-12-12',
            },
        }],
        billSummary: {
            hasPlannedCharges: true,
            totalPlannedWallKwh: 50,
            totalEstimatedCost: 7.5,
            totalExportCushionKwh: 0,
            totalGridKwh: 50,
            currencyCode: 'USD',
        },
        generatedAt: '2026-12-07T18:00:00Z',
        ...overrides,
    };
}

describe('EvCalendarForecastCard and BillPlannedEvCallout', () => {
    afterEach(() => {
        cleanup();
        vi.unstubAllGlobals();
    });

    it('renders Next-2-Charges summary and 1-tap charge confirmation', async () => {
        const forecast = makeForecast();
        const updatedForecast = makeForecast({ detectedCharge: null });
        const fetchMock = vi.fn(async () => new Response(JSON.stringify({ forecast: updatedForecast }), { status: 200 }));
        vi.stubGlobal('fetch', fetchMock);
        const onUpdated = vi.fn();

        render(
            <EvCalendarForecastCard
                siteId="s1"
                selectedJobId="car-1"
                forecast={forecast}
                onForecastUpdated={onUpdated}
            />,
        );

        expect(screen.getByText(/Detected an estimated 34 kWh charge/)).toBeTruthy();
        expect(screen.getByText(/Charge about 22 kWh/)).toBeTruthy();
        expect(screen.getByText(/Next charge planned/)).toBeTruthy();

        fireEvent.click(screen.getByRole('button', { name: 'Update to 80%' }));
        await waitFor(() => expect(onUpdated).toHaveBeenCalledWith(updatedForecast, true));
    });

    it('shows the calendar assignment prompt even when tagged trips exist', () => {
        const calendarSummary = '1 upcoming trip. Choose a default car for untagged events.';
        render(
            <EvCalendarForecastCard siteId="s1" selectedJobId="car-1"
                forecast={makeForecast({ calendarSummary })} onForecastUpdated={vi.fn()} />,
        );
        expect(screen.getByText(calendarSummary).getAttribute('role')).toBe('status');
    });

    it('renders BillPlannedEvCallout without per-trip distances', () => {
        const forecast = makeForecast();
        const { container } = render(<BillPlannedEvCallout siteId="s1" forecast={forecast} />);
        expect(screen.getByText('Planned EV Charging')).toBeTruthy();
        expect(screen.getByText(/Next planned charges: about 50 kWh · est. \$7\.50/)).toBeTruthy();
        expect(container.textContent).not.toContain(' mi');
    });
});
