import type { ReactNode } from 'react';

import type { BillOutlookViewModel } from '@/lib/bill-outlook-service';

interface FeatureCardProps {
    title: string;
    headline: string;
    /** A second line under the headline, like the app's blue "Save about" line. */
    subhead?: string;
    detail: ReactNode;
    visual: ReactNode;
    wide?: boolean;
}

function FeatureCard({ title, headline, subhead, detail, visual, wide = false }: FeatureCardProps) {
    return (
        <div
            className={`flex flex-col gap-3 rounded-xl border border-gray-200 bg-gray-50 p-5 dark:border-gray-700 dark:bg-gray-800/60 ${wide ? 'sm:col-span-2' : ''}`}
        >
            <h3 className="text-sm font-semibold uppercase tracking-wide text-gray-700 dark:text-gray-300">{title}</h3>
            <div>
                <p className="text-balance text-xl font-semibold text-gray-900 dark:text-gray-100">{headline}</p>
                {subhead && <p className="text-lg font-medium text-blue-800 dark:text-blue-300">{subhead}</p>}
            </div>
            <div aria-hidden="true">{visual}</div>
            <p className="text-sm text-gray-700 dark:text-gray-300">{detail}</p>
        </div>
    );
}

function Bar({ fraction, className }: { fraction: number; className: string }) {
    return (
        <div className="h-2 w-full overflow-hidden rounded-full bg-gray-200 dark:bg-gray-700">
            <div className={`h-full rounded-full ${className}`} style={{ width: `${Math.round(fraction * 100)}%` }} />
        </div>
    );
}

/**
 * The car's charge as the app's Smart Shift screen shows it: the battery now, and a tick at the
 * target. Charging 45% to 80% of a 75 kWh pack at Off-Peak ($0.106) instead of Peak ($0.31) saves
 * about $5.36.
 */
function ChargeBar() {
    return (
        <div className="space-y-1.5">
            <div className="relative h-2.5 w-full rounded-full bg-gray-200 dark:bg-gray-700">
                <div className="h-full w-[45%] rounded-full bg-emerald-500 dark:bg-emerald-400" />
                <div className="absolute -inset-y-1 left-[80%] w-0.5 rounded-full bg-gray-600 dark:bg-gray-300" />
            </div>
            <p className="text-sm text-gray-700 dark:text-gray-300">Battery 45% · Charges to 80%</p>
        </div>
    );
}

/** The pwusage glyph from the iOS app (a battery with a bolt, in a sunburst), in the current text color. */
function Glyph({ className }: { className: string }) {
    const rays: [number, number, number, number][] = [
        [20.6, 12, 23, 12], [18.435, 18.435, 19.071, 19.071], [12, 20.6, 12, 23], [5.565, 18.435, 4.929, 19.071],
        [3.4, 12, 1, 12], [5.565, 5.565, 4.929, 4.929], [12, 3.4, 12, 1], [18.435, 5.565, 19.071, 4.929],
    ];
    return (
        <svg viewBox="0 0 24 24" className={className} fill="none" stroke="currentColor" strokeLinecap="round">
            <rect x="8.7" y="6" width="6.6" height="12" rx="2" strokeWidth="1.7" />
            <path d="M12.83 7.95 L10.07 12.55 L12.09 12.55 L11.17 16.05 L13.93 11.45 L11.91 11.45 Z" fill="currentColor" stroke="none" />
            {rays.map(([x1, y1, x2, y2]) => (
                <line key={`${x1}-${y1}`} x1={x1} y1={y1} x2={x2} y2={y2} strokeWidth="1.8" />
            ))}
        </svg>
    );
}

/**
 * Battery Saver's Lock Screen Live Activity, as the iOS app draws it: the card is the battery,
 * filled green to the live charge, with a dashed cerulean line at the held reserve.
 */
function BatterySaverActivity() {
    const charge = 86;
    const hold = 80;
    return (
        <div className="@container relative pr-2.5">
            <div className="relative overflow-hidden rounded-2xl border-[1.5px] border-gray-900/15 bg-white px-3.5 py-2.5 dark:border-white/20 dark:bg-gray-900">
                <div
                    className="absolute inset-y-0 left-0 bg-linear-to-r from-green-500/5 to-green-500/30"
                    style={{ width: `${charge}%` }}
                />
                <svg className="absolute inset-y-1.5 h-[calc(100%-0.75rem)] w-0.5" style={{ left: `${hold}%` }}>
                    <line
                        x1="1"
                        y1="0"
                        x2="1"
                        y2="100%"
                        strokeWidth="2"
                        strokeDasharray="5 4"
                        className="stroke-[#0077B6] dark:stroke-[#4CC2F1]"
                    />
                </svg>
                <div className="relative space-y-0.5">
                    <div className="flex items-center gap-1.5 whitespace-nowrap text-xs font-semibold text-gray-700 dark:text-gray-300">
                        <Glyph className="h-4 w-4 text-[#0077B6] dark:text-[#4CC2F1]" />
                        Cedar House
                    </div>
                    <p className="truncate text-[0.8125rem] font-semibold text-gray-900 @2xs:text-base dark:text-gray-100">
                        Saving your Powerwall at {hold}%
                    </p>
                    <div className="flex items-center gap-2 whitespace-nowrap text-xs font-medium tabular-nums text-gray-900 @2xs:gap-3 @2xs:text-sm dark:text-gray-100">
                        <span className="flex items-center gap-1">
                            <svg viewBox="0 0 24 24" className="h-3 w-3 fill-green-600 dark:fill-green-400">
                                <path d="M13 2 4 14h7l-1 8 9-12h-7z" />
                            </svg>
                            {charge}%
                        </span>
                        <span className="flex items-center gap-1">
                            <svg viewBox="0 0 24 24" className="h-3 w-3 fill-gray-500 dark:fill-gray-400">
                                <path d="M12 3 2 12h3v9h5v-6h4v6h5v-9h3z" />
                            </svg>
                            8.4 kW
                        </span>
                        {/* Like the app, the peak drops out when the line has no room for it. */}
                        <span className="hidden text-gray-700 @2xs:inline dark:text-gray-300">peak 9.1 kW</span>
                    </div>
                </div>
            </div>
            <div className="absolute right-0 top-1/2 h-[30%] w-1.5 -translate-y-1/2 rounded-full bg-gray-900/15 dark:bg-white/20" />
        </div>
    );
}

/** Today's solar: the forecast as a dashed curve, what the panels made as a solid one. */
function SolarCurve() {
    return (
        <svg viewBox="0 0 200 48" preserveAspectRatio="none" className="h-12 w-full">
            <path
                d="M0 46 C50 46 70 4 100 4 C130 4 150 46 200 46"
                fill="none"
                strokeDasharray="4 3"
                strokeWidth="2"
                className="stroke-gray-400 dark:stroke-gray-500"
            />
            <path
                d="M0 46 C50 46 72 8 100 8 C126 8 140 30 150 34"
                fill="none"
                strokeWidth="2.5"
                className="stroke-amber-500 dark:stroke-amber-400"
            />
        </svg>
    );
}

function dollars(amount: number): string {
    return `$${amount.toFixed(2)}`;
}

/** The headline features, each as a small card with one glanceable line and one picture. */
export function FeatureGrid({ bill }: { bill: BillOutlookViewModel }) {
    const soFar = bill.estimatedCostSoFar ?? 0;
    const byCycleEnd = bill.projectedPoints.at(-1)?.estimatedCost ?? soFar;
    return (
        <section aria-label="Features" className="grid grid-cols-1 gap-4 sm:grid-cols-2">
            <FeatureCard
                title="Smart Shift"
                headline="Plug in at 11:00 PM"
                subhead="Save about $5.36"
                visual={<ChargeBar />}
                detail="Finds the cheapest time to start a job, like charging the car or running the dishwasher. It can plan car charging around your calendar."
            />
            <FeatureCard
                title="Battery Saver"
                headline="Spares your Powerwall during big jobs"
                visual={<BatterySaverActivity />}
                detail="A big job like charging the car runs on solar and the grid instead of your Powerwall. Your backup reserve goes back when the job finishes. Follow it on your Lock Screen while it runs."
            />
            <FeatureCard
                title="Your bill, so far"
                headline={`${dollars(soFar)} so far, about $${Math.round(byCycleEnd)} by cycle end`}
                visual={<Bar fraction={byCycleEnd > 0 ? soFar / byCycleEnd : 0} className="bg-gray-900 dark:bg-gray-100" />}
                detail="Shows what you have spent in each rate period this billing cycle and estimates the total."
            />
            <FeatureCard
                title="Savings and payback"
                headline="Paid back about $9,050 of $26,250"
                visual={<Bar fraction={9050 / 26250} className="bg-emerald-500 dark:bg-emerald-400" />}
                detail="Adds up what your Powerwall and solar are worth since they were installed, priced under the rate plan you had each day."
            />
            <FeatureCard
                title="Solar health and forecasts"
                wide
                headline="Making about 94% of what it could"
                visual={<SolarCurve />}
                detail="Checks out your solar panel health, and forecasts your solar production for the days ahead."
            />
        </section>
    );
}
