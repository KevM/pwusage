import type { ReactNode } from 'react';

import type { BillOutlookViewModel } from '@/lib/bill-outlook-service';

interface FeatureCardProps {
    title: string;
    headline: string;
    detail: ReactNode;
    visual: ReactNode;
    wide?: boolean;
}

function FeatureCard({ title, headline, detail, visual, wide = false }: FeatureCardProps) {
    return (
        <div
            className={`flex flex-col gap-3 rounded-xl border border-gray-200 bg-gray-50 p-5 dark:border-gray-700 dark:bg-gray-800/60 ${wide ? 'sm:col-span-2' : ''}`}
        >
            <h3 className="text-sm font-semibold uppercase tracking-wide text-gray-700 dark:text-gray-300">{title}</h3>
            <p className="text-xl font-semibold text-gray-900 dark:text-gray-100">{headline}</p>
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

/** A day of rate periods with the cheapest start window (11 PM to 3 AM) picked out. */
function ShiftStrip() {
    const hours = Array.from({ length: 24 }, (_, h) => h);
    return (
        <div className="flex h-6 w-full gap-px overflow-hidden rounded-md">
            {hours.map((h) => {
                const peak = h >= 14 && h < 20;
                const chosen = h >= 23 || h < 3;
                const tone = chosen
                    ? 'bg-emerald-500 dark:bg-emerald-400'
                    : peak
                      ? 'bg-amber-300 dark:bg-amber-700'
                      : 'bg-gray-200 dark:bg-gray-700';
                return <div key={h} className={`flex-1 ${tone}`} />;
            })}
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
                visual={<ShiftStrip />}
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
