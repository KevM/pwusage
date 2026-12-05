import type { Metadata } from 'next';
import Link from 'next/link';
import { PageHeader } from '@/components/ui/PageHeader';
import { PageShell } from '@/components/ui/PageShell';
import { SectionCard } from '@/components/ui/SectionCard';
import { TERMS_CONTACT_EMAIL, TERMS_SECTIONS, TERMS_UPDATED, termsReviewPlaceholders } from '@/lib/legal/terms-of-use';

// Draft terms stay out of search results until every review placeholder is resolved.
const isDraft = termsReviewPlaceholders().length > 0;

export const metadata: Metadata = {
    title: 'Terms of Use | Powerwall Usage',
    description: 'The terms for using the pwusage iOS app and Powerwall Usage website, including estimates, Tesla services and Battery Saver.',
    alternates: { canonical: '/terms' },
    ...(isDraft ? { robots: { index: false, follow: false } } : {}),
};

export default function TermsPage() {
    return (
        <PageShell maxWidth="lg" padding="default" fullHeight={false}>
            <PageHeader
                title="Terms of Use"
                description={`For the pwusage website and iOS app. Updated ${TERMS_UPDATED}.`}
                className="mb-8"
            />
            <div className="space-y-6 text-gray-700 dark:text-gray-300">
                {TERMS_SECTIONS.map((section) => (
                    <SectionCard key={section.id} id={section.id} title={section.title} bodyClassName="space-y-4">
                        {section.paragraphs.map((paragraph) => (
                            <p key={paragraph}>{paragraph}</p>
                        ))}
                    </SectionCard>
                ))}
                <p>
                    Read the <Link tabIndex={0} href="/privacy" className="text-primary underline">Privacy Policy</Link>, or email{' '}
                    <a tabIndex={0} href={`mailto:${TERMS_CONTACT_EMAIL}`} className="text-primary underline">{TERMS_CONTACT_EMAIL}</a>.
                </p>
            </div>
        </PageShell>
    );
}
