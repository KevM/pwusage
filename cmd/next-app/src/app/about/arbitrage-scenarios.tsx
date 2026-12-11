import Image from 'next/image';

import { Card, CardBody } from '@/components/ui/Card';

interface Frame {
    src: string;
    alt: string;
}

interface Scenario {
    title: string;
    frames: [Frame, Frame];
    body: React.ReactNode;
}

const SCENARIOS: Scenario[] = [
    {
        title: 'Without a battery',
        frames: [
            { src: '/about/grid-midday.webp', alt: 'Midday: extra solar flows from the house out to the grid.' },
            { src: '/about/grid-evening.webp', alt: 'Evening: the house draws power back from the grid.' },
        ],
        body: (
            <>
                At midday your solar covers the house and the extra goes to the grid, credited at about $0.055/kWh. In
                the evening you buy power back at the Peak rate, $0.31/kWh.
            </>
        ),
    },
    {
        title: 'With a Powerwall',
        frames: [
            { src: '/about/battery-midday.webp', alt: 'Midday: extra solar fills a battery on the wall of the house.' },
            { src: '/about/battery-evening.webp', alt: 'Evening: the battery powers the house while the grid sits idle.' },
        ],
        body: (
            <>
                The extra solar fills your Powerwall instead. In the evening the battery runs the house, and you skip
                the Peak rate.
            </>
        ),
    },
];

/** Two side-by-side scenarios (selling solar vs storing it) and the worked example. */
export function ArbitrageScenarios() {
    return (
        <div className="space-y-8">
            {SCENARIOS.map((scenario) => (
                <section key={scenario.title} className="space-y-3">
                    <h3 className="text-lg font-semibold text-gray-900 dark:text-gray-100">{scenario.title}</h3>
                    <div className="grid grid-cols-1 gap-3 sm:grid-cols-2">
                        {scenario.frames.map((frame) => (
                            <Image
                                key={frame.src}
                                src={frame.src}
                                alt={frame.alt}
                                width={1280}
                                height={960}
                                sizes="(max-width: 640px) 100vw, 400px"
                                className="h-auto w-full rounded-xl border border-gray-200 dark:border-gray-700"
                            />
                        ))}
                    </div>
                    <p>{scenario.body}</p>
                </section>
            ))}

            <Card className="bg-gray-100 dark:bg-gray-800 border-gray-200 dark:border-gray-700">
                <CardBody>
                    <h3 className="mb-2 text-lg font-semibold text-gray-900 dark:text-gray-100">
                        Example: 500 kWh of extra solar a month
                    </h3>
                    <ul className="list-disc space-y-2 pl-6">
                        <li>
                            Sell it at midday for $0.055/kWh:{' '}
                            <strong className="text-green-800 dark:text-green-400">$27.50</strong>
                        </li>
                        <li>
                            Buy it back in the evening at Peak, $0.31/kWh:{' '}
                            <strong className="text-red-700 dark:text-red-400">$155.00</strong>
                        </li>
                    </ul>
                    <p className="mt-4 font-semibold text-gray-900 dark:text-gray-100">
                        You pay <span className="text-red-700 dark:text-red-400">$127.50</span> more each month than if
                        your Powerwall had stored that energy for the evening.
                    </p>
                </CardBody>
            </Card>
        </div>
    );
}
