import Image from 'next/image';
import Link from 'next/link';
import { Button } from '@/components/ui/Button';
import { SectionCard } from '@/components/ui/SectionCard';

export function NoPowerwallYet() {
    return (
        <SectionCard
            className="mx-auto w-full max-w-2xl border-blue-200 bg-gradient-to-br from-blue-50 to-slate-50 dark:border-blue-900/50 dark:from-blue-950/30 dark:to-slate-950/30"
            title="No Tesla Energy Products Found"
            bodyClassName="space-y-4"
        >
            <p className="text-sm text-blue-900/90 dark:text-blue-100/90">
                You are logged in, but your account has no Powerwall or other Tesla Energy site yet. Powerwall Usage is built to help you see your home energy use and save money by using your battery when rates are high on a Time of Use rate plan.
            </p>

            <div className="mx-auto w-full max-w-md overflow-hidden rounded-lg border border-slate-200 bg-white dark:border-slate-700 dark:bg-slate-900">
                <Image
                    src="/about/battery-evening.webp"
                    alt="Evening: a Powerwall on the wall of the house powers the home while the grid sits idle."
                    width={1280}
                    height={960}
                    sizes="(max-width: 448px) 100vw, 448px"
                    className="h-auto w-full"
                />
            </div>

            <p className="text-center text-sm text-blue-900/90 dark:text-blue-100/90">
                When you add a Powerwall, log in again and your energy site will appear automatically.
            </p>
            <div className="flex justify-center">
                <Link tabIndex={0} href="/about">
                    <Button renderAs="span" variant="primary">
                        Learn how pwusage saves money
                    </Button>
                </Link>
            </div>
        </SectionCard>
    );
}
