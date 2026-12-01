'use client';

import { useId, useState } from 'react';
import { useRouter } from 'next/navigation';
import { updateBillingStartDay } from '@/app/site/[id]/settings/actions';
import { HomeLocationPicker, type SelectedLocationValue } from '@/components/site/solar/HomeLocationPicker';
import { Button } from '@/components/ui/Button';
import { Dialog } from '@/components/ui/Dialog';
import { checkAuthAfterFailure } from '@/lib/auth-required-client';

interface SiteSetupProps {
    siteId: string;
}

export function SiteSetup({ siteId }: SiteSetupProps) {
    const router = useRouter();
    const [billingDay, setBillingDay] = useState(1);
    const [pendingLocation, setPendingLocation] = useState<SelectedLocationValue | null>(null);
    const [saving, setSaving] = useState(false);
    const [error, setError] = useState('');
    const id = useId();

    const handleSubmit = async (e: React.FormEvent) => {
        e.preventDefault();
        setSaving(true);
        setError('');

        try {
            const formData = new FormData();
            formData.append('siteId', siteId);
            formData.append('billingStartDay', billingDay.toString());
            await updateBillingStartDay(formData);

            if (pendingLocation) {
                const locRes = await fetch(`/api/site/${siteId}/solar-layout/location`, {
                    method: 'PUT',
                    credentials: 'include',
                    headers: { 'Content-Type': 'application/json' },
                    body: JSON.stringify({
                        latitude: pendingLocation.latitude,
                        longitude: pendingLocation.longitude,
                        source: pendingLocation.source,
                        ...(pendingLocation.countryCode ? { countryCode: pendingLocation.countryCode } : {}),
                    }),
                });
                if (!locRes.ok) {
                    throw new Error('Could not save location.');
                }
            }

            const onboardRes = await fetch(`/api/site/${siteId}/onboarding/restart`, {
                method: 'POST',
                credentials: 'include',
            });
            if (!onboardRes.ok) {
                throw new Error('Could not start history loading.');
            }

            router.replace(`/site/${siteId}`);
            router.refresh();
        } catch (err) {
            void checkAuthAfterFailure();
            const message = err instanceof Error ? err.message : String(err);
            setError(message || 'Could not save setup.');
            setSaving(false);
        }
    };

    return (
        // Setup is required, so Escape does not dismiss it.
        <Dialog onClose={() => {}} dismissible={false} labelledBy={`${id}-title`} className="max-w-lg p-8">
            <div className="space-y-6">
                <div>
                    <h2 id={`${id}-title`} className="text-2xl font-bold mb-2">Welcome to Powerwall Usage</h2>
                    <p className="text-sm text-gray-600 dark:text-gray-400">
                        Confirm your billing cycle to open your dashboard. History loads in the background.
                    </p>
                </div>

                <form className="space-y-6" onSubmit={handleSubmit}>
                    <div>
                        <label htmlFor={`${id}-day`} className="block text-sm font-medium mb-1">
                            Billing Cycle Start Day
                        </label>
                        <input
                            id={`${id}-day`}
                            type="number"
                            min="1"
                            max="31"
                            value={billingDay}
                            onChange={(e) => setBillingDay(parseInt(e.target.value, 10) || 1)}
                            disabled={saving}
                            className="w-full p-2 border rounded dark:bg-zinc-800 dark:border-zinc-700"
                        />
                        <p className="text-xs text-gray-500 dark:text-gray-400 mt-1">
                            Day of the month your electricity bill resets.
                        </p>
                    </div>

                    <div className="border-t border-gray-200 dark:border-zinc-800 pt-4 space-y-2">
                        <p className="text-xs text-gray-500 dark:text-gray-400">
                            Optional · You can also set this later in Settings.
                        </p>
                        <HomeLocationPicker
                            siteId={siteId}
                            latitude={pendingLocation?.latitude ?? null}
                            longitude={pendingLocation?.longitude ?? null}
                            locationSource={pendingLocation?.source ?? null}
                            disabled={saving}
                            onSelectPending={setPendingLocation}
                        />
                    </div>

                    {error && <p role="alert" className="text-sm text-red-700 dark:text-red-400">{error}</p>}

                    <Button type="submit" className="w-full" disabled={saving}>
                        {saving ? 'Opening Dashboard…' : 'Save & Open Dashboard'}
                    </Button>
                </form>
            </div>
        </Dialog>
    );
}
