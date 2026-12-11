import Link from 'next/link';

import { BillEstimateHeaderCard } from '@/components/site/bill/BillEstimateHeaderCard';
import { BillOutlookLanesCard } from '@/components/site/bill/BillOutlookLanesCard';
import { PageHeader } from '@/components/ui/PageHeader';
import { PageShell } from '@/components/ui/PageShell';
import { SectionCard } from '@/components/ui/SectionCard';

import { ArbitrageScenarios } from './arbitrage-scenarios';
import { MobileAppCallout } from './mobile-app-callout';
import { buildSampleBillModel } from './sample-bill-model';

/** Rebuild hourly so the sample bill's cycle and days left follow the calendar. */
export const revalidate = 3600;

export default function AboutPage() {
    const sampleBill = buildSampleBillModel(new Date());
    return (
        <PageShell maxWidth="lg" padding="default" fullHeight={false}>
            <PageHeader title="About Powerwall Usage" className="mb-8" />

            <div className="space-y-8">
                <p className="text-xl text-gray-700 dark:text-gray-200">
                    Powerwall Usage helps you save money with a Powerwall on a Time of Use rate plan. Time your heavy energy
                    use for when grid power is cheapest, and save your battery for when rates spike. If you have solar, the
                    savings get even better.
                </p>

                <SectionCard title="Time of Use rate plans">
                    <div className="space-y-6 text-gray-700 dark:text-gray-300">
                        <p>
                            Most people are used to paying one flat rate for electricity. On a <strong>Time of Use</strong>{' '}
                            rate plan, the price depends on when you use it. Your utility splits the day into{' '}
                            <em>rate periods</em>, like Peak and Off-Peak, and each rate period has its own rate. Peak is
                            often two or three times the Off-Peak rate.
                        </p>
                        <p>
                            A Powerwall turns that difference into savings. It stores energy when grid power is cheap, or
                            from your solar panels, and powers your home during Peak instead of the grid. That is{' '}
                            <strong>energy arbitrage</strong>, and it is where Powerwall Usage helps the most.
                        </p>

                        <ArbitrageScenarios />

                        <p>
                            The trick is knowing when to store, when to use the battery and when to run heavy jobs.{' '}
                            <strong>Powerwall Usage helps you work that out.</strong>
                        </p>
                    </div>
                </SectionCard>

                <SectionCard title="How Powerwall Usage helps">
                    <ul className="list-disc space-y-3 pl-6 text-gray-700 dark:text-gray-300">
                        <li>
                            <strong>Smart Shift</strong> finds the cheapest time to start a job, like charging the car or
                            running the dishwasher, and shows about how much you save. It can read your calendar to plan
                            car charging around the trips you have coming up.
                        </li>
                        <li>
                            <strong>Battery Saver</strong> saves your Powerwall charge for when rates spike, then restores
                            your previous backup reserve.
                        </li>
                        <li>
                            <strong>Your bill, so far</strong> shows what you have spent in each rate period this billing
                            cycle and estimates the total.
                        </li>
                        <li>
                            <strong>Savings and payback</strong> show what your Powerwall and solar have saved since they
                            were installed, priced under the rate plan you had each day, and how much of the system they
                            have paid back.
                        </li>
                        <li>
                            <strong>Solar health and forecasts</strong> compare what your panels make with what they could
                            make, and forecast your solar for the days ahead.
                        </li>
                    </ul>
                </SectionCard>

                <MobileAppCallout />

                <section aria-label="Integrations">
                    <SectionCard title="Works with">
                        <ul className="space-y-3 text-gray-700 dark:text-gray-300">
                            <li>
                                <Link tabIndex={0} href="/trmnl" className="font-semibold text-primary underline">
                                    TRMNL
                                </Link>{' '}
                                shows today&apos;s energy and your rate periods on an e-ink display at home.
                            </li>
                            <li>
                                <Link tabIndex={0} href="/mcp" className="font-semibold text-primary underline">
                                    AI apps
                                </Link>{' '}
                                like Claude and ChatGPT can answer questions about your home&apos;s energy use once you
                                connect them.
                            </li>
                        </ul>
                    </SectionCard>
                </section>

                <SectionCard title="Following your bill">
                    <div className="space-y-4 text-gray-700 dark:text-gray-300">
                        <p>
                            Knowing how much energy you import and export in each rate period shows you where your money
                            goes, and when it is best to use energy in your home.
                        </p>
                        <figure>
                            <div role="group" aria-label="Sample estimated bill" className="space-y-4">
                                <BillEstimateHeaderCard model={sampleBill} />
                                <BillOutlookLanesCard model={sampleBill} />
                            </div>
                            <figcaption className="mt-2 text-center text-sm text-gray-600 dark:text-gray-400">
                                Sample numbers. Your bill page shows your own.
                            </figcaption>
                        </figure>
                        <p>
                            Use your estimated bill to keep energy use in your most expensive rate periods as low as you
                            can.
                        </p>
                    </div>
                </SectionCard>
            </div>
        </PageShell>
    );
}
