'use client';

import { useState, useEffect, useRef } from 'react';
import Link from 'next/link';
import { getImageProps } from 'next/image';
import { useParams, usePathname } from 'next/navigation';
import { HeaderLiveStats } from './HeaderLiveStats';
import { NewsNotificationIcon } from './NewsNotificationIcon';
import { Button } from '@/components/ui/Button';
import { BRAND_NAME } from '@/lib/brand';
import iconLight from '../../public/brand/icon-light.png';
import iconDark from '../../public/brand/icon-dark.png';

// Static imports go through the image optimizer (sized WebP/AVIF, immutable caching).
// The logo is above the fold, so it loads eagerly.
const LOGO = { alt: '', width: 40, height: 40, loading: 'eager' } as const;
const { props: { srcSet: logoDarkSrcSet } } = getImageProps({ ...LOGO, src: iconDark });
const { props: logoLightProps } = getImageProps({ ...LOGO, src: iconLight });

type SessionPresence = 'unknown' | 'signed-in' | 'signed-out';

/**
 * Whether this browser has a session, from /api/auth/status (site_auth is httpOnly, and
 * reading cookies in the layout would make cached pages dynamic). Only a definite
 * signed-out answer hides the account controls: an expired session still has a cookie
 * for Sign out to clear, and a failed check fails open.
 *
 * Email and passkey sign-in finish with a client-side navigation, so the header (mounted
 * once in the root layout) asks again on each navigation until it learns there is a
 * session. Signing out is a full page load, so a signed-in header never asks again.
 */
function useSessionPresence(enabled: boolean, pathname: string | null): SessionPresence {
    const [presence, setPresence] = useState<SessionPresence>('unknown');
    const known = useRef<SessionPresence>('unknown');
    useEffect(() => {
        if (!enabled || known.current === 'signed-in') return;
        let live = true;
        const settle = (value: SessionPresence) => {
            if (!live) return;
            known.current = value;
            setPresence(value);
        };
        fetch('/api/auth/status', { cache: 'no-store' })
            .then(async response => {
                if (response.status !== 401) return settle('signed-in');
                const body: unknown = await response.json().catch(() => null);
                const signedOut = typeof body === 'object' && body !== null && 'reason' in body && body.reason === 'signed-out';
                settle(signedOut ? 'signed-out' : 'signed-in');
            })
            .catch(() => settle('signed-in'));
        return () => { live = false; };
    }, [enabled, pathname]);
    return presence;
}

interface GlobalHeaderProps {
    showStyleGuide?: boolean;
}

export function GlobalHeader({ showStyleGuide = false }: GlobalHeaderProps) {
    const params = useParams();
    const pathname = usePathname();
    const onHome = pathname === '/';
    const currentSiteIdParam = params?.id;
    const currentSiteId = Array.isArray(currentSiteIdParam) ? currentSiteIdParam[0] : currentSiteIdParam;
    const onLiveDetail = Boolean(currentSiteId && pathname === `/site/${currentSiteId}/live`);
    const showLiveStats = Boolean(currentSiteId && currentSiteId !== 'undefined' && !onLiveDetail);

    const [isMenuOpen, setIsMenuOpen] = useState(false);
    const session = useSessionPresence(!onHome, pathname);
    const showAccountControls = !onHome && session !== 'signed-out';
    const menuRef = useRef<HTMLDivElement>(null);

    const closeMenu = () => {
        const menu = menuRef.current;
        if (menu && typeof menu.hidePopover === 'function') {
            try {
                if (menu.matches(':popover-open')) menu.hidePopover();
            } catch {
                // Ignore if already closed or unsupported in test DOM.
            }
        }
        setIsMenuOpen(false);
    };

    // Close menu when navigating
    useEffect(() => {
        const menu = menuRef.current;
        if (menu && typeof menu.hidePopover === 'function') {
            try {
                if (menu.matches(':popover-open')) menu.hidePopover();
            } catch {
                // Ignore if already closed.
            }
        }
    }, [pathname]);

    return (
        <header data-site-chrome className="w-full bg-white dark:bg-slate-900 p-4 md:px-8 shadow-sm relative">
            <a
                tabIndex={0}
                href="#main-content"
                className="sr-only focus:not-sr-only focus:absolute focus:left-2 focus:top-2 focus:z-[60] focus:rounded-md focus:bg-bg-base focus:px-3 focus:py-2 focus:text-sm focus:font-medium focus:text-foreground focus:shadow-lg"
            >
                Skip to Main Content
            </a>
            <div className="max-w-screen-2xl mx-auto">
                <div className="flex flex-nowrap items-center gap-x-2 md:gap-x-4 justify-between relative">
                    {/* Logo Group - Always First */}
                    <div className="flex items-center gap-6 shrink-0">
                        <Link tabIndex={0} href="/" aria-label={`${BRAND_NAME} home`} className="flex items-center gap-3 group shrink-0">
                            <div className="w-10 h-10 flex-shrink-0 relative overflow-hidden" style={{ width: '40px', height: '40px', minWidth: '40px', maxWidth: '40px' }}>
                                <picture>
                                    <source media="(prefers-color-scheme: dark)" srcSet={logoDarkSrcSet} />
                                    <img
                                        {...logoLightProps}
                                        alt=""
                                        className="w-full h-full block object-cover group-hover:opacity-90 transition-opacity"
                                    />
                                </picture>
                            </div>
                            <span className={`text-xl font-semibold tracking-tight whitespace-nowrap text-slate-950 dark:text-white sm:text-2xl ${
                                onHome ? '' : showLiveStats ? 'hidden xl:block' : 'hidden min-[26rem]:block'
                            }`}>
                                {BRAND_NAME}
                            </span>
                        </Link>
                    </div>

                    {/* Live Stats Group - Centered in Middle */}
                    {showLiveStats && currentSiteId && (
                        <div className="flex-1 min-w-0 flex justify-center items-center md:px-4">
                            <HeaderLiveStats siteId={currentSiteId} />
                        </div>
                    )}

                    {onHome ? (
                        <Link tabIndex={0} href="/about" className="py-2 text-sm font-medium hover:underline">
                            About
                        </Link>
                    ) : showAccountControls && (
                        // Invisible (space kept, nothing shifts) until the server says who is here.
                        <nav aria-label="Main" className={`flex justify-end items-center shrink-0 ${session === 'unknown' ? 'invisible' : ''}`}>
                            {/* Hamburger Menu Toggle Button (only when live chip is present) */}
                            <button
                                tabIndex={0}
                                type="button"
                                popoverTarget="mobile-menu"
                                aria-expanded={isMenuOpen}
                                aria-controls="mobile-menu"
                                aria-label="Toggle navigation menu"
                                className={`mobile-menu-trigger ${showLiveStats ? 'inline-flex md:hidden' : 'hidden'} items-center justify-center rounded-full text-gray-600 dark:text-gray-300 hover:bg-gray-100 dark:hover:bg-slate-800 h-10 w-10 transition-all focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-primary cursor-pointer active:scale-95`}
                            >
                                {isMenuOpen ? (
                                    <svg aria-hidden="true" xmlns="http://www.w3.org/2000/svg" fill="none" viewBox="0 0 24 24" strokeWidth={1.5} stroke="currentColor" className="w-6 h-6">
                                        <path strokeLinecap="round" strokeLinejoin="round" d="M6 18L18 6M6 6l12 12" />
                                    </svg>
                                ) : (
                                    <svg aria-hidden="true" xmlns="http://www.w3.org/2000/svg" fill="none" viewBox="0 0 24 24" strokeWidth={1.5} stroke="currentColor" className="w-6 h-6">
                                        <path strokeLinecap="round" strokeLinejoin="round" d="M3.75 6.75h16.5M3.75 12h16.5m-16.5 5.25h16.5" />
                                    </svg>
                                )}
                            </button>

                            {/* Nav Icons Group (always visible when no chip; md+ only when chip is shown) */}
                            <div className={`flex ${showLiveStats ? 'max-md:hidden' : ''} justify-end gap-3 items-center`}>
                                {showStyleGuide && (
                                    <Link
                                        tabIndex={0}
                                        href="/styleguide"
                                        title="Style Guide" aria-label="Style Guide"
                                    >
                                        <Button appearance="glyph" renderAs="span" className="hover:text-indigo-600 dark:hover:text-indigo-400">
                                            <svg aria-hidden="true" xmlns="http://www.w3.org/2000/svg" fill="none" viewBox="0 0 24 24" strokeWidth={1.5} stroke="currentColor" className="w-6 h-6">
                                                <path strokeLinecap="round" strokeLinejoin="round" d="M11.25 4.5l7.5 7.5-7.5 7.5m-6-15l7.5 7.5-7.5 7.5" />
                                            </svg>
                                        </Button>
                                    </Link>
                                )}

                                <Link
                                    tabIndex={0}
                                    href="/account"
                                    title="Account" aria-label="Account"
                                >
                                    <Button appearance="glyph" renderAs="span" className="hover:text-blue-600 dark:hover:text-blue-400">
                                        <svg aria-hidden="true" xmlns="http://www.w3.org/2000/svg" fill="none" viewBox="0 0 24 24" strokeWidth={1.5} stroke="currentColor" className="w-6 h-6">
                                            <path strokeLinecap="round" strokeLinejoin="round" d="M15.75 6a3.75 3.75 0 11-7.5 0 3.75 3.75 0 017.5 0zM4.501 20.118a7.5 7.5 0 0114.998 0A17.933 17.933 0 0112 21.75c-2.676 0-5.216-.584-7.499-1.632z" />
                                        </svg>
                                    </Button>
                                </Link>

                                <NewsNotificationIcon />

                                <form action="/logout" method="POST">
                                    <Button
                                        type="submit"
                                        appearance="glyph"
                                        className="hover:text-red-600 dark:hover:text-red-400"
                                        title="Logout"
                                        aria-label="Logout"
                                    >
                                        <svg aria-hidden="true" xmlns="http://www.w3.org/2000/svg" fill="none" viewBox="0 0 24 24" strokeWidth={1.5} stroke="currentColor" className="w-6 h-6">
                                            <path strokeLinecap="round" strokeLinejoin="round" d="M15.75 9V5.25A2.25 2.25 0 0013.5 3h-6a2.25 2.25 0 00-2.25 2.25v13.5A2.25 2.25 0 007.5 21h6a2.25 2.25 0 002.25-2.25V15M12 9l-3 3m0 0l3 3m-3-3h12.75" />
                                        </svg>
                                    </Button>
                                </form>
                            </div>
                        </nav>
                    )}
                </div>

                {/* Mobile Dropdown Menu (native top-layer popover, visible below md) */}
                {showAccountControls && (
                    <div
                        id="mobile-menu"
                        ref={menuRef}
                        popover="auto"
                        onToggle={(event) => {
                            const toggleEvent = event.nativeEvent as ToggleEvent;
                            setIsMenuOpen(toggleEvent.newState === 'open');
                        }}
                        className="mobile-menu-popover bg-white dark:bg-slate-900 border border-gray-200 dark:border-slate-800 shadow-lg p-1.5 rounded-2xl flex-col gap-1.5 items-center"
                    >
                        {showStyleGuide && (
                            <Link
                                tabIndex={0}
                                href="/styleguide"
                                title="Style Guide" aria-label="Style Guide"
                                onClick={closeMenu}
                            >
                                <Button appearance="glyph" renderAs="span" className="hover:text-indigo-600 dark:hover:text-indigo-400">
                                    <svg aria-hidden="true" xmlns="http://www.w3.org/2000/svg" fill="none" viewBox="0 0 24 24" strokeWidth={1.5} stroke="currentColor" className="w-6 h-6">
                                        <path strokeLinecap="round" strokeLinejoin="round" d="M11.25 4.5l7.5 7.5-7.5 7.5m-6-15l7.5 7.5-7.5 7.5" />
                                    </svg>
                                </Button>
                            </Link>
                        )}

                        <Link
                            tabIndex={0}
                            href="/account"
                            title="Account" aria-label="Account"
                            onClick={closeMenu}
                        >
                            <Button appearance="glyph" renderAs="span" className="hover:text-blue-600 dark:hover:text-blue-400">
                                <svg aria-hidden="true" xmlns="http://www.w3.org/2000/svg" fill="none" viewBox="0 0 24 24" strokeWidth={1.5} stroke="currentColor" className="w-6 h-6">
                                    <path strokeLinecap="round" strokeLinejoin="round" d="M15.75 6a3.75 3.75 0 11-7.5 0 3.75 3.75 0 017.5 0zM4.501 20.118a7.5 7.5 0 0114.998 0A17.933 17.933 0 0112 21.75c-2.676 0-5.216-.584-7.499-1.632z" />
                                </svg>
                            </Button>
                        </Link>

                        <NewsNotificationIcon onClick={closeMenu} />

                        <form action="/logout" method="POST" onSubmit={closeMenu}>
                            <Button
                                type="submit"
                                appearance="glyph"
                                className="hover:text-red-600 dark:hover:text-red-400"
                                title="Logout"
                                aria-label="Logout"
                            >
                                <svg aria-hidden="true" xmlns="http://www.w3.org/2000/svg" fill="none" viewBox="0 0 24 24" strokeWidth={1.5} stroke="currentColor" className="w-6 h-6">
                                    <path strokeLinecap="round" strokeLinejoin="round" d="M15.75 9V5.25A2.25 2.25 0 0013.5 3h-6a2.25 2.25 0 00-2.25 2.25v13.5A2.25 2.25 0 007.5 21h6a2.25 2.25 0 002.25-2.25V15M12 9l-3 3m0 0l3 3m-3-3h12.75" />
                                </svg>
                            </Button>
                        </form>
                    </div>
                )}
            </div>
        </header>
    );
}
