import { renderToStaticMarkup } from 'react-dom/server';
import { describe, expect, it } from 'vitest';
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
        const html = render('signed-out');
        expect(html).toContain('href="/login?callback=%2Fsite%2Fabc%3Fview%3Dbill"');
        expect(html).toContain('>Sign in with Tesla</span>');
        expect(html).toMatch(/<form[^>]*action="\/logout"[^>]*method="post"/);
        expect(html).toContain('type="submit"');
        expect(html).toContain('>Sign out</button>');
    });
});
