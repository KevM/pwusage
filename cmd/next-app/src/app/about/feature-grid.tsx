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
                <p className="text-xl font-semibold text-gray-900 dark:text-gray-100">{headline}</p>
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

/** Backup reserve raised from 20% to 80% while Battery Saver is on. */
function ReserveGauge() {
    return (
        <div className="relative h-6 w-full overflow-hidden rounded-md bg-gray-200 dark:bg-gray-700">
            <div className="absolute inset-y-0 left-0 w-1/5 bg-gray-400 dark:bg-gray-500" />
            <div className="absolute inset-y-0 left-1/5 w-3/5 bg-teal-400/80 dark:bg-teal-600/80" />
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
                detail="Finds the cheapest time to start a job, like charging the car or running the dishwasher, and shows about how much you save. It can plan car charging around your calendar."
            />
            <FeatureCard
                title="Battery Saver"
                headline="Saving your Powerwall for Peak"
                visual={<ReserveGauge />}
                detail="Saves your Powerwall charge for when rates spike by raising the backup reserve, then puts your previous reserve back."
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
                detail="What your Powerwall and solar have saved since they were installed, priced under the rate plan you had each day."
            />
            <FeatureCard
                title="Solar health and forecasts"
                wide
                headline="Making about 94% of what it could"
                visual={<SolarCurve />}
                detail="Compares what your panels make with what they could make, and forecasts your solar for the days ahead."
            />
        </section>
    );
}
