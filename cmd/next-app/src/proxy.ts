import { NextResponse } from 'next/server';
import type { NextRequest } from 'next/server';
import { checkRefreshNeeded, COOKIE_MAX_AGE_SECONDS } from './lib/auth-jwt';
import {
    checkMinimumIosAppVersion,
    IOS_APP_VERSION_HEADER,
    resolveIosAppStoreUrl,
} from './lib/ios-app-version';
import { isSecureRequest } from './lib/request-security';

// Define paths that do not require auth check/refresh overhead
// (Static files, images, favicon are usually excluded by matcher, but good to be safe)


export async function proxy(request: NextRequest) {
    const { pathname } = request.nextUrl;

    if (pathname === '/api' || pathname.startsWith('/api/')) {
        const versionCheck = checkMinimumIosAppVersion(
            request.headers.get(IOS_APP_VERSION_HEADER),
            process.env.MIN_IOS_APP_VERSION,
        );
        if (versionCheck.required) {
            return NextResponse.json(
                {
                    error: 'Update PWUsage to continue.',
                    code: 'APP_UPDATE_REQUIRED',
                    minVersion: versionCheck.minVersion,
                    storeUrl: resolveIosAppStoreUrl(process.env.IOS_APP_STORE_URL),
                },
                {
                    status: 426,
                    headers: { 'Cache-Control': 'private, no-store' },
                },
            );
        }
    }

    // Only run on relevant paths to save performance
    // Note: Matcher in config below handles most of this, but checking explicitly if needed.

    const siteAuthToken = request.cookies.get('site_auth')?.value;

    if (siteAuthToken) {
        // Check if we need to refresh the token (sliding window)
        // We do this for ANY request that has the token, to keep it alive.
        const newToken = await checkRefreshNeeded(siteAuthToken);

        if (newToken) {
            // Token was refreshed! Set the new cookie.
            const response = NextResponse.next();

            response.cookies.set('site_auth', newToken, {
                httpOnly: true,
                secure: isSecureRequest(request),
                maxAge: COOKIE_MAX_AGE_SECONDS,
                path: '/',
                sameSite: 'lax'
            });

            console.log(`[Middleware/Proxy] Refreshed site_auth token for path: ${pathname}`);
            return response;
        }
    }

    return NextResponse.next();
}

export const config = {
    matcher: [
        /*
         * Match all request paths except for the ones starting with:
         * - _next/static (static files)
         * - _next/image (image optimization files)
         * - favicon.ico (favicon file)
         * - .well-known (public discovery files, e.g. the Tesla partner key)
         */
        '/((?!_next/static|_next/image|favicon.ico|\\.well-known/).*)',
    ],
};
