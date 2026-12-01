// @vitest-environment happy-dom

import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { checkAuthAfterFailure, isAuthRequiredForCurrentPath } from '@/lib/auth-required-client';
import {
    updateBillingStartDay,
    updateSankeyRenderer,
    updateTimezoneDisplayMode,
} from '@/app/site/[id]/settings/actions';
import { BillingStartDayForm } from './BillingStartDayForm';
import { SankeyRendererForm } from './SankeyRendererForm';
import { SiteSetup } from './SiteSetup';
import { TimezoneDisplayForm } from './TimezoneDisplayForm';

vi.mock('@/lib/auth-required-client', () => ({
    checkAuthAfterFailure: vi.fn(async () => {}),
    isAuthRequiredForCurrentPath: vi.fn(() => false),
}));

vi.mock('@/app/site/[id]/settings/actions', () => ({
    updateBillingStartDay: vi.fn(),
    updateSankeyRenderer: vi.fn(),
    updateTimezoneDisplayMode: vi.fn(),
}));

vi.mock('next/navigation', () => ({
    useRouter: () => ({ replace: vi.fn(), refresh: vi.fn() }),
}));

vi.mock('@/components/site/solar/HomeLocationPicker', () => ({
    HomeLocationPicker: () => null,
}));

const alertMock = vi.fn();
const rejected = () => Promise.reject(new Error('Save failed'));

beforeEach(() => {
    vi.clearAllMocks();
    vi.mocked(checkAuthAfterFailure).mockResolvedValue(undefined);
    vi.mocked(isAuthRequiredForCurrentPath).mockReturnValue(false);
    vi.stubGlobal('alert', alertMock);
    vi.spyOn(console, 'error').mockImplementation(() => {});
});

afterEach(() => {
    cleanup();
    vi.unstubAllGlobals();
    vi.restoreAllMocks();
});

describe('BillingStartDayForm auth probe', () => {
    it('checks sign-in state once after a rejected save and keeps the save control usable', async () => {
        vi.mocked(updateBillingStartDay).mockImplementation(rejected);
        render(<BillingStartDayForm siteId="site-1" initialDay={1} />);

        fireEvent.change(screen.getByLabelText('Billing Cycle Start Day'), { target: { value: '5' } });
        fireEvent.click(screen.getByRole('button', { name: 'Save' }));

        await waitFor(() => expect(checkAuthAfterFailure).toHaveBeenCalledTimes(1));
        await waitFor(() => expect((screen.getByRole('button', { name: 'Save' }) as HTMLButtonElement).disabled).toBe(false));
        expect(screen.queryByText('Saved')).toBeNull();
        expect(alertMock).not.toHaveBeenCalled();
    });
});

describe('SiteSetup auth probe', () => {
    it('checks sign-in state after a rejected save and keeps the inline error', async () => {
        vi.mocked(updateBillingStartDay).mockImplementation(rejected);
        render(<SiteSetup siteId="site-1" />);

        fireEvent.click(screen.getByRole('button', { name: 'Save & Open Dashboard' }));

        expect((await screen.findByRole('alert')).textContent).toBe('Save failed');
        expect(checkAuthAfterFailure).toHaveBeenCalledTimes(1);
    });
});

describe('SankeyRendererForm auth probe', () => {
    const options = [
        { id: 'classic', label: 'Classic' },
        { id: 'compact', label: 'Compact' },
    ];

    it('shows the ordinary failure alert when sign-in is not required', async () => {
        vi.mocked(updateSankeyRenderer).mockImplementation(rejected);
        render(<SankeyRendererForm siteId="site-1" initialRenderer="classic" options={options} />);

        fireEvent.change(screen.getByRole('combobox'), { target: { value: 'compact' } });

        await waitFor(() => expect(alertMock).toHaveBeenCalledWith('Failed to update settings. Please try again.'));
        expect(checkAuthAfterFailure).toHaveBeenCalledTimes(1);
    });

    it('suppresses the blocking alert once sign-in is required for this route', async () => {
        vi.mocked(updateSankeyRenderer).mockImplementation(rejected);
        vi.mocked(isAuthRequiredForCurrentPath).mockReturnValue(true);
        render(<SankeyRendererForm siteId="site-1" initialRenderer="classic" options={options} />);

        fireEvent.change(screen.getByRole('combobox'), { target: { value: 'compact' } });

        await waitFor(() => expect(checkAuthAfterFailure).toHaveBeenCalledTimes(1));
        await waitFor(() => expect(screen.getByRole('combobox').getAttribute('aria-busy')).toBe('false'));
        expect(alertMock).not.toHaveBeenCalled();
    });
});

describe('TimezoneDisplayForm auth probe', () => {
    it('shows the ordinary failure alert when sign-in is not required', async () => {
        vi.mocked(updateTimezoneDisplayMode).mockImplementation(rejected);
        render(<TimezoneDisplayForm siteId="site-1" initialMode="SITE" />);

        fireEvent.click(screen.getByRole('radio', { name: 'My Local Timezone (Browser)' }));

        await waitFor(() => expect(alertMock).toHaveBeenCalledWith('Failed to update settings. Please try again.'));
        expect(checkAuthAfterFailure).toHaveBeenCalledTimes(1);
    });

    it('suppresses the blocking alert once sign-in is required for this route', async () => {
        vi.mocked(updateTimezoneDisplayMode).mockImplementation(rejected);
        vi.mocked(isAuthRequiredForCurrentPath).mockReturnValue(true);
        render(<TimezoneDisplayForm siteId="site-1" initialMode="SITE" />);

        fireEvent.click(screen.getByRole('radio', { name: 'My Local Timezone (Browser)' }));

        await waitFor(() => expect(checkAuthAfterFailure).toHaveBeenCalledTimes(1));
        await waitFor(() => expect((screen.getByRole('radio', { name: 'Site Timezone' }) as HTMLInputElement).checked).toBe(true));
        expect(alertMock).not.toHaveBeenCalled();
    });
});
