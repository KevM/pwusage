import type { Metadata } from 'next';
import Link from 'next/link';
import { PageHeader } from '@/components/ui/PageHeader';
import { PageShell } from '@/components/ui/PageShell';
import { SectionCard } from '@/components/ui/SectionCard';

export const metadata: Metadata = {
    title: 'Support | Powerwall Usage',
    description: 'Get help with the pwusage iOS app, Tesla sign-in, energy readings, and account or privacy requests.',
    alternates: { canonical: '/support' },
};

export default function SupportPage() {
    return (
        <PageShell maxWidth="lg" padding="default" fullHeight={false}>
            <PageHeader title="pwusage Support" description="Help with the iOS app and Powerwall Usage website." className="mb-8" />
            <div className="space-y-6 text-gray-700 dark:text-gray-300">
                <SectionCard title="Contact and report a problem" bodyClassName="space-y-4">
                    <p>Email <a tabIndex={0} href="mailto:support@fm.rodeo" className="text-primary underline">support@fm.rodeo</a> for help with pwusage.</p>
                    <p>Join the <a tabIndex={0} href="https://discord.gg/KCweVtVNAB" className="text-primary underline" target="_blank" rel="noopener noreferrer">pwusage Discord community</a> for help from the maintainer and other users. You can also <a tabIndex={0} href="https://github.com/KevM/pwusage/issues" className="text-primary underline" target="_blank" rel="noopener noreferrer">report a bug on GitHub</a>.</p>
                    <p>Include what happened, what you expected, and how to reproduce it. On iPhone or iPad, open Settings, then About, and include the Version shown there along with your iOS or iPadOS version. For the website, include your browser and the page where it happened.</p>
                    <p>Discord and GitHub are public channels. Do not post passwords, authorization tokens, home addresses, or private account information. Redact screenshots before sharing them.</p>
                </SectionCard>
                <SectionCard title="Sign-in and connected sites" bodyClassName="space-y-4">
                    <p>pwusage requires a Tesla account with access to a supported energy site. Sign-in opens Tesla&apos;s secure login flow. If your session has expired, sign in again. A Tesla account that only has vehicles will not provide a Powerwall dashboard.</p>
                    <p>If a feature asks you to reconnect Tesla, review and grant the requested permission. Battery Saver needs the Energy Product Commands permission to change your Powerwall backup reserve.</p>
                </SectionCard>
                <SectionCard title="Stale readings or connection problems" bodyClassName="space-y-4">
                    <p>Check your connection, then pull down on the dashboard to refresh. The app can display saved data while offline; check its timestamps and saved-data notice. Missing or old battery charge appears as unknown rather than a fresh reading.</p>
                    <p>Bill estimates depend on your saved rate plan and energy data and may differ from your utility bill. If the app says it is newer than the server, report the message and app build number so we can check the deployment.</p>
                </SectionCard>
                <SectionCard title="Rate plans and Time of Use" bodyClassName="space-y-4">
                    <p>pwusage works best with a Time of Use rate plan. A Time of Use rate plan splits the day into rate periods, like Peak and Off-Peak, each with its own rate. Your Powerwall can store energy when it is cheap and use it when rates are high, and Smart Shift finds the cheapest time to start a job like charging the car.</p>
                    <p>If your bill estimate or rate periods look wrong, open Site Settings, then Billing and Rate Plans on the web, or Settings, then Rate Plans on iPhone or iPad. Choose Check Tesla to look for the plan saved on your Powerwall. You can also choose or edit the plan pwusage uses. Sync to Tesla sends the plan in effect today to your Powerwall after you confirm.</p>
                </SectionCard>
                <SectionCard title="Battery Saver and solar forecasts" bodyClassName="space-y-4">
                    <p>Battery Saver keeps a big job, like charging the car, from running down your Powerwall: after you confirm, it raises your backup reserve so solar and the grid cover the job. Turning off Battery Saver restores your previous backup reserve. If its status is unavailable, try again before turning it on a second time. You can also check your current reserve in Tesla&apos;s app.</p>
                    <p>Solar forecasts are built in and automatic. The app estimates your rooftop solar production using your panel layout and weather forecasts, with no external account or API key required. If a solar forecast is unavailable or your panel layout is still being determined, Smart Shift falls back to your historical solar production patterns.</p>
                </SectionCard>
                <SectionCard title="Planning car charging" bodyClassName="space-y-4">
                    <p>To plan charging around upcoming drives, set up a car in Smart Shift and save your home location in Solar System. Then open EV Calendars in your home’s settings and add your calendar’s private .ics link. Timed events with driving locations can count toward the charging plan.</p>
                    <p>If a trip is missing, check that the event has a location and falls within the next 10 days. In EV Calendars, check the calendar’s driving limit and sync status. In Smart Shift, you can confirm your car’s current battery level to improve the estimate.</p>
                </SectionCard>
                <SectionCard title="Account and privacy requests" bodyClassName="space-y-4">
                    <p>To delete your account, go to <Link tabIndex={0} href="/account-delete" prefetch={false} className="text-primary underline">Delete Account</Link>. For other account-data requests, or if you cannot sign in, email <a tabIndex={0} href="mailto:support@fm.rodeo" className="text-primary underline">support@fm.rodeo</a>. We may need to verify account ownership before acting on your request. Signing out or uninstalling does not delete your server account. Revoking access in Tesla stops future authorized requests.</p>
                    <p>Read our <Link tabIndex={0} href="/privacy" className="text-primary underline">privacy policy</Link> for details about account information, energy history, and local app data.</p>
                </SectionCard>
                <SectionCard title="Displays, AI apps, and integrations" bodyClassName="space-y-4">
                    <p>See the <Link tabIndex={0} href="/trmnl" className="text-primary underline">TRMNL guide</Link> to set up your display or the <Link tabIndex={0} href="/mcp" className="text-primary underline">AI app guide</Link> to connect an assistant.</p>
                    <p>To manage connections on the web, open Site Settings, then Connections. Open Connection FAQ there for help reading your bill from another app with an integration token.</p>
                </SectionCard>
            </div>
        </PageShell>
    );
}
