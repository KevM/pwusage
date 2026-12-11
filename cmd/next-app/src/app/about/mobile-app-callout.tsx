import Image from 'next/image';
import Link from 'next/link';

import { PhoneFrame } from '@/components/phone-frame';
import { Button } from '@/components/ui/Button';

/** The iPhone and iPad app, called out on its own: it is a headline feature, not an integration. */
export function MobileAppCallout() {
    return (
        <aside
            aria-label="iPhone and iPad app"
            className="flex flex-col items-center gap-6 overflow-hidden rounded-xl border border-blue-200 bg-blue-50 px-6 pt-6 text-center sm:flex-row sm:items-stretch sm:text-left dark:border-blue-900/60 dark:bg-blue-950/40"
        >
            <div className="flex flex-1 flex-col items-center gap-4 sm:items-start sm:self-center sm:pb-6">
                <div className="flex items-center gap-3">
                    <Image
                        src="/apple-icon.png"
                        alt=""
                        width={96}
                        height={96}
                        className="h-12 w-12 shrink-0 rounded-xl shadow-sm"
                    />
                    <h2 className="text-xl font-semibold text-gray-900 dark:text-gray-100">
                        Powerwall Usage for iPhone and iPad
                    </h2>
                </div>
                <p className="text-gray-700 dark:text-gray-300">
                    Your home&apos;s power at a glance on your Home Screen and Lock Screen. Smart Shift plans the car&apos;s
                    charging around your calendar, and Battery Saver turns on from Control Center. Free in beta on
                    TestFlight.
                </p>
                <Link tabIndex={0} href="/ios">
                    <Button renderAs="span" size="lg">
                        Join the Beta
                    </Button>
                </Link>
            </div>
            {/* The phone rises from the bottom edge, cut just below the Live power card so no text is clipped. */}
            <div className="relative h-[19.25rem] w-56 shrink-0 self-center overflow-hidden sm:self-end">
                <PhoneFrame
                    src="/ios/home.png"
                    alt="The Powerwall Usage Home screen showing live solar, Home, grid and Powerwall power"
                    sizes="14rem"
                    className="absolute inset-x-0 top-0 w-56"
                />
            </div>
        </aside>
    );
}
