import type { Metadata } from 'next';
import Link from 'next/link';
import { PageHeader } from '@/components/ui/PageHeader';
import { PageShell } from '@/components/ui/PageShell';
import { SectionCard } from '@/components/ui/SectionCard';

export const metadata: Metadata = {
    title: 'Privacy Policy | Powerwall Usage',
    description: 'How pwusage handles Tesla account information, energy data, and data stored by the iOS app.',
    alternates: { canonical: '/privacy' },
};

export default function PrivacyPage() {
    return (
        <PageShell maxWidth="lg" padding="default" fullHeight={false}>
            <PageHeader title="Privacy Policy" description="For the pwusage website and iOS app. Updated December 4, 2026." className="mb-8" />
            <div className="space-y-6 text-gray-700 dark:text-gray-300">
                <p>pwusage helps you understand your Powerwall energy use, estimate electricity costs, and use the optional Battery Saver feature for your Powerwall. This policy explains what information those features use.</p>
                <SectionCard title="Tesla account and energy information" bodyClassName="space-y-4">
                    <p>When you connect Tesla, Tesla handles your sign-in. pwusage receives account identifiers, your email address when provided by Tesla, and authorization tokens for the permissions you grant. We do not receive your Tesla password.</p>
                    <p>Our server stores connected energy-site information, including site names, identifiers, utility and time zone information, energy readings, battery status, rate plans, and settings. Tesla site responses may include location information. We use this data to show your dashboard, history, bill estimates, and Smart Shift recommendations.</p>
                    <p>If you share a home location or enter your panel details on the website or in the iOS app, pwusage saves them to your site. Our server stores the location rounded to two decimals (about 1 km), detected and entered panel layouts, and history-loading progress. It uses solar production history to estimate which way your panels face, how steeply they are tilted, and how large they are. History can finish loading in the background, and members of a shared site see the same solar setup.</p>
                    <p>If you use Battery Saver and grant the required command permission, pwusage stores Battery Saver settings and status and sends the backup reserve changes you request to Tesla. Scheduled checks use energy readings to monitor Battery Saver and restore your previous reserve.</p>
                    <p>If you show Battery Saver as a Live Activity, pwusage stores the push token Apple provides for it so the server can update your Lock Screen. Tokens are cleared when the activity ends or within 12 hours, and the records are deleted a day later. Updates are delivered through Apple Push Notification service.</p>
                    <p>If you use Sync to Tesla, pwusage sends the rate plan you confirm to your Powerwall through Tesla and keeps a record of each send: the plan sent, the Tesla plan it replaced, Tesla&apos;s response and who sent it. These records stay with the site until it is deleted.</p>
                </SectionCard>
                <SectionCard title="Information on your device" bodyClassName="space-y-4">
                    <p>The iOS app stores your session, selected site, preferences, Smart Shift jobs, and cached dashboard and forecast data on your device. Cached readings can remain visible offline and retain their original timestamps.</p>
                    <p>The iOS app caches your site&apos;s solar setup on your device. Using built-in map data, it can work out your site&apos;s country from the saved location and send the country code to pwusage to check whether public US utility rate plans apply. Public rate plans come from OpenEI&apos;s U.S. Utility Rate Database. pwusage looks them up by your utility&apos;s name and date only. You can also choose the country in the iOS app or on the website. On the website, location searches use Open-Meteo geocoding without saving your search text, and browser coordinates are rounded to two decimals before being sent. The iOS app sends rounded coordinates to Open-Meteo for forecasts and sends those coordinates, the site time zone, and the date range for historical weather. Your device estimates solar production and checks panel health locally. Your panel layout and production readings stay out of those requests.</p>
                    <p>Signing out clears the app&apos;s saved dashboard data and cached forecast state. Removing the app removes its local app data; iOS Keychain items may persist separately.</p>
                </SectionCard>
                <SectionCard title="How information is used and shared" bodyClassName="space-y-4">
                    <p>We use account and energy information to provide the features you request, keep your connection working, and investigate service problems. We do not sell your personal data or use it for advertising tracking.</p>
                    <p>The service runs on Vercel and uses a hosted PostgreSQL database on Supabase. Older energy history is stored with Cloudflare R2. Those providers process information needed to host and operate pwusage. Requests may produce operational logs containing technical details such as request paths, identifiers, IP addresses, and errors.</p>
                    <p>Tesla processes your sign-in and API requests under its own privacy policy. Open-Meteo processes forecast and historical weather requests from the app. Support services receive information you choose to submit.</p>
                </SectionCard>
                <SectionCard title="AI assistants" bodyClassName="space-y-4">
                    <p>If you connect an AI assistant, you choose which homes it can read. pwusage stores the app&apos;s name, the homes and permissions you granted, when the connection was last used, and secured copies of its access tokens. The assistant can read your homes, live power, daily energy and bill, and cannot change your Powerwall. What it does with that information is governed by its provider&apos;s privacy policy. Disconnect it in your home&apos;s settings under Connections.</p>
                    <p>Check with Your AI Assistant creates a text export of your rate plans (utility name, country, time zone and rates, with no account identifiers or location) for you to paste into an AI app you choose. pwusage does not send it anywhere. Information you give that app, including any bill you attach, is handled under its provider&apos;s privacy policy.</p>
                </SectionCard>
                <SectionCard title="TRMNL integration" bodyClassName="space-y-4">
                    <p>If you install a TRMNL integration, pwusage shares the dashboard information needed to render your connected display. Our server stores your TRMNL OAuth access token, account and installation identifiers, display settings, and account information supplied by TRMNL, including your email address. We use these records to connect your display, authenticate integration requests, and maintain its settings. If your pwusage account has no email address, we may fill it from the email supplied by TRMNL.</p>
                    <p>Installation records remain until deleted. When you uninstall the integration through TRMNL and pwusage receives and verifies its uninstall notification, we delete the installation record, including its stored token and TRMNL account information. This does not delete your pwusage account, an email copied to that account, or energy history. Deleting your pwusage account also deletes the installation records you created. If an uninstall does not reach pwusage, or you want other associated data deleted, email support@fm.rodeo. Backups may retain deleted records until their normal expiration.</p>
                </SectionCard>
                <SectionCard title="Retention and your choices" bodyClassName="space-y-4">
                    <p>Server data can remain after you sign out or uninstall the app. Energy history is subject to service retention settings; account records, rate plan history, and backups have separate lifecycles. Signing out is not a request to delete your account.</p>
                    <p>You can revoke pwusage&apos;s access in your Tesla account&apos;s third-party app settings. Revoking Tesla access prevents future authorized API requests but does not automatically erase previously stored data.</p>
                    <p>You can permanently delete your pwusage account, your TRMNL records, and any sites where you are the only member (with their energy history, including archived history, rate plans, and settings) at any time from <Link tabIndex={0} href="/account-delete" prefetch={false} className="text-primary underline">Delete Account</Link>. For a site shared with other members, you choose per site whether to remove only yourself (it stays available to them, including its history) or delete it for everyone. Deleting your account does not remove pwusage from your Tesla account&apos;s approved apps. We offer a link to do that after deletion. If an older version of the iOS app saved a solar layout in your private iCloud, you can remove it in your iPhone&apos;s iCloud settings. Archived energy history is deleted with your account. Backups may retain removed data until their normal expiration, and operational logs until they expire.</p>
                    <p>To request access or correction of your data, or if you cannot sign in to delete your account, email <a tabIndex={0} href="mailto:support@fm.rodeo" className="text-primary underline">support@fm.rodeo</a>. We may need to verify account ownership.</p>
                </SectionCard>
                <SectionCard title="Privacy questions and changes" bodyClassName="space-y-4">
                    <p>Email <a tabIndex={0} href="mailto:support@fm.rodeo" className="text-primary underline">support@fm.rodeo</a> with privacy questions. You can also visit our <Link tabIndex={0} href="/support" className="text-primary underline">support page</Link>. Material changes will be reflected on this page with an updated date.</p>
                </SectionCard>
            </div>
        </PageShell>
    );
}
