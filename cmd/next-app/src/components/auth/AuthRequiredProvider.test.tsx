// @vitest-environment happy-dom

import { cleanup, render, screen, waitFor } from '@testing-library/react';
import { useEffect } from 'react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { __resetAuthRequiredForTests } from '@/lib/auth-required-client';
import { AuthRequiredProvider } from './AuthRequiredProvider';

vi.mock('next/navigation', () => ({ usePathname: () => '/site/a/live', useSearchParams: () => new URLSearchParams('view=bill') }));

function MountRequest(): null {
    useEffect(() => { void window.fetch('/api/site/a/live'); }, []);
    return null;
}

describe('AuthRequiredProvider', () => {
    afterEach(() => {
        cleanup();
        __resetAuthRequiredForTests();
        vi.unstubAllGlobals();
    });

    it('catches the first child mount request and replaces children only after authoritative status confirms expiry', async () => {
        window.history.replaceState({}, '', '/site/a/live');
        const fetch = vi.fn()
            .mockResolvedValueOnce(new Response(null, { status: 401 }))
            .mockResolvedValueOnce(new Response(null, { status: 401 }));
        vi.stubGlobal('fetch', fetch);
        render(<AuthRequiredProvider><><MountRequest /><div>private site data</div></></AuthRequiredProvider>);
        await waitFor(() => expect(screen.getByText('Your session expired')).toBeTruthy());
        expect(screen.queryByText('private site data')).toBeNull();
        expect(fetch).toHaveBeenCalledTimes(2);
    });
});
