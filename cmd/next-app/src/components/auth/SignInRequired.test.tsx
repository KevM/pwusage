// @vitest-environment happy-dom

import { cleanup, render as renderInBrowser, screen } from '@testing-library/react';
import { renderToStaticMarkup } from 'react-dom/server';
import { afterEach, describe, expect, it } from 'vitest';
import type { ReauthReason } from '@/lib/reauth-reason';
import { SignInRequired } from './SignInRequired';

const messages: Record<ReauthReason, { title: string; body: string }> = {
    'signed-out': {
        title: 'Sign in to continue',
        body: 'Sign in with your Tesla account to see your Powerwall.',
    },
    'session-expired': {
        title: 'Your session expired',
        body: 'Your session expired. Sign in to continue.',
    },
    'tesla-reconnect': {
        title: 'Reconnect Tesla',
        body: 'PWUsage lost access to your Tesla account. Sign in with Tesla to reconnect and continue.',
    },
};

const render = (reason: ReauthReason) => renderToStaticMarkup(
    <SignInRequired reason={reason} callbackPath="/site/abc?view=bill" />,
);

describe('SignInRequired', () => {
    afterEach(cleanup);

    it.each(Object.entries(messages) as [ReauthReason, (typeof messages)[ReauthReason]][])(
        'renders the %s copy and sign-in-required marker',
        (reason, message) => {
            const html = render(reason);
            expect(html).toContain('<h1');
            expect(html).toContain(message.title);
            expect(html).toContain(message.body);
            expect(html).toContain('data-sign-in-required');
        },
    );

    it('encodes the callback path and exposes named sign-in and sign-out controls', () => {
        renderInBrowser(<SignInRequired reason="signed-out" callbackPath="/site/abc?view=bill" />);

        const signIn = screen.getByRole('link', { name: 'Sign in with Tesla' });
        expect(signIn.getAttribute('href')).toBe('/login?callback=%2Fsite%2Fabc%3Fview%3Dbill');
        expect(signIn.getAttribute('tabindex')).toBe('0');

        const signOut = screen.getByRole('button', { name: 'Sign out' });
        expect(signOut.getAttribute('type')).toBe('submit');
        expect(signOut.getAttribute('tabindex')).toBe('0');
        expect(signOut.closest('form')?.getAttribute('action')).toBe('/logout');
        expect(signOut.closest('form')?.getAttribute('method')).toBe('post');
    });
});
