import Image from 'next/image';
import Link from 'next/link';

import { Button } from '@/components/ui/Button';

/** The iPhone and iPad app, called out on its own: it is a headline feature, not an integration. */
export function MobileAppCallout() {
    return (
        <aside
            aria-label="iPhone and iPad app"
            className="flex flex-col items-center gap-5 rounded-xl border border-blue-200 bg-blue-50 p-6 text-center sm:flex-row sm:text-left dark:border-blue-900/60 dark:bg-blue-950/40"
        >
            <Image
                src="/apple-icon.png"
                alt=""
                width={96}
                height={96}
                className="h-20 w-20 shrink-0 rounded-2xl shadow-sm"
            />
            <div className="flex-1 space-y-2">
                <h2 className="text-xl font-semibold text-gray-900 dark:text-gray-100">
                    Powerwall Usage for iPhone and iPad
                </h2>
                <p className="text-gray-700 dark:text-gray-300">
                    See your home&apos;s power live, start Smart Shift and Battery Saver from your pocket, and keep an eye
                    on things with widgets and Live Activities. Now in beta on TestFlight.
                </p>
            </div>
            <Link tabIndex={0} href="/ios" className="shrink-0">
                <Button renderAs="span" size="lg">
                    Join the Beta
                </Button>
            </Link>
        </aside>
    );
}
