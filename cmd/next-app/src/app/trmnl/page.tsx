import type { Metadata } from 'next';
import type { ReactNode } from 'react';

import { TrmnlLivePreview } from '@/components/trmnl/TrmnlLivePreview';
import { Button } from '@/components/ui/Button';
import { PageHeader } from '@/components/ui/PageHeader';
import { PageShell } from '@/components/ui/PageShell';
import { SectionCard } from '@/components/ui/SectionCard';
import { socialMetadata } from '@/lib/social-metadata';
import { renderTrmnlDemoMarkup } from '@/lib/trmnl/demo-screen';

// The demo screen shows the current time and billing cycle; re-render it every few minutes.
export const revalidate = 300;

const DESCRIPTION =
    'Today’s solar, home use and your bill so far by rate period, on an e-ink display that updates itself.';

export const metadata: Metadata = {
    title: 'TRMNL Display | Powerwall Usage',
    description: DESCRIPTION,
    alternates: { canonical: '/trmnl' },
    ...socialMetadata({
        title: 'TRMNL display',
        description: DESCRIPTION,
        hero: {
            url: '/og/trmnl',
            alt: 'A TRMNL e-ink display showing today’s energy and the bill so far by rate period',
        },
    }),
};

interface FeatureCardProps {
    title: string;
    description: string;
    icon: ReactNode;
    iconToneClassName: string;
}

function FeatureCard({ title, description, icon, iconToneClassName }: FeatureCardProps) {
    return (
        <SectionCard density="compact">
            <div className="space-y-4">
                <div className={`flex h-12 w-12 items-center justify-center rounded-lg ${iconToneClassName}`}>
                    {icon}
                </div>
                <div>
                    <h3 className="mb-2 text-xl font-semibold text-gray-900 dark:text-gray-100">{title}</h3>
                    <p className="text-gray-600 dark:text-gray-400">{description}</p>
                </div>
            </div>
        </SectionCard>
    );
}

export default function TrmnlPage() {
    const demoMarkup = renderTrmnlDemoMarkup(new Date());

    return (
        <PageShell maxWidth="lg" padding="relaxed" fullHeight={false}>
            <PageHeader
                className="mb-12"
                title={<span className="block text-center">Your Energy on Display</span>}
                description={(
                    <span className="mx-auto block max-w-2xl text-center text-base sm:text-xl">
                        See today’s energy use, your Powerwall charge, and your bill so far on a TRMNL e-ink display.
                    </span>
                )}
            />

            <div className="mb-12">
                <TrmnlLivePreview
                    previewHtml={demoMarkup}
                    previewError=""
                    previewLoading={false}
                    hasSource
                    allowNarrowScroll={false}
                    showScaleControls={false}
                />
            </div>

            <div className="mb-12 grid gap-6 md:grid-cols-3">
                <FeatureCard
                    title="Today’s Energy"
                    description="See how much solar you’ve made, how much energy your home has used, and what you’ve imported from or exported to the grid."
                    iconToneClassName="bg-blue-100 text-blue-600 dark:bg-blue-900/30 dark:text-blue-400"
                    icon={(
                        <svg className="w-6 h-6" fill="none" stroke="currentColor" viewBox="0 0 24 24">
                            <path strokeLinecap="round" strokeLinejoin="round" strokeWidth={2} d="M13 10V3L4 14h7v7l9-11h-7z" />
                        </svg>
                    )}
                />
                <FeatureCard
                    title="Time of Use Rates"
                    description="See your energy use in each rate period of your Time of Use rate plan, like Peak and Off-Peak, so you know when power costs the most."
                    iconToneClassName="bg-green-100 text-green-700 dark:bg-green-900/30 dark:text-green-400"
                    icon={(
                        <svg className="w-6 h-6" fill="none" stroke="currentColor" viewBox="0 0 24 24">
                            <path strokeLinecap="round" strokeLinejoin="round" strokeWidth={2} d="M12 8v4l3 3m6-3a9 9 0 11-18 0 9 9 0 0118 0z" />
                        </svg>
                    )}
                />
                <FeatureCard
                    title="Powerwall Charge"
                    description="See the latest available Powerwall charge when your display refreshes."
                    iconToneClassName="bg-gray-100 text-gray-600 dark:bg-gray-700 dark:text-gray-400"
                    icon={(
                        <svg className="w-6 h-6" fill="none" stroke="currentColor" viewBox="0 0 24 24">
                            <path strokeLinecap="round" strokeLinejoin="round" strokeWidth={2} d="M9.75 17L9 20l-1 1h8l-1-1-.75-3M3 13h18M5 17h14a2 2 0 002-2V5a2 2 0 00-2-2H5a2 2 0 00-2 2v10a2 2 0 002 2z" />
                        </svg>
                    )}
                />
            </div>

            <SectionCard
                title={<span className="block text-center">Connect Your Display</span>}
                className="bg-gray-50 dark:bg-gray-800/50"
                bodyClassName="pt-2"
            >
                <p className="mx-auto mb-8 max-w-xl text-center text-lg text-gray-600 dark:text-gray-300">
                    Add the Powerwall Usage plugin in TRMNL, then choose the home to show.
                </p>
                <div className="flex flex-col justify-center gap-4 sm:flex-row">
                    <a
                        tabIndex={0}
                        href="https://trmnl.com/plugin_settings/new?keyname=powerwall_energy_usage"
                        target="_blank"
                        rel="noopener noreferrer"
                    >
                        <Button renderAs="span" size="lg">
                            Set Up Device
                        </Button>
                    </a>
                    <a
                        tabIndex={0}
                        href="https://trmnl.com"
                        target="_blank"
                        rel="noopener noreferrer"
                    >
                        <Button renderAs="span" size="lg" variant="outline">
                            Learn About TRMNL
                        </Button>
                    </a>
                </div>
            </SectionCard>
        </PageShell>
    );
}
