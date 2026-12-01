'use client';

import { useState } from 'react';
import { updateTimezoneDisplayMode } from '@/app/site/[id]/settings/actions';
import { Label, Radio } from '@/components/ui/Form';
import { checkAuthAfterFailure, isAuthRequiredForCurrentPath } from '@/lib/auth-required-client';

interface TimezoneDisplayFormProps {
    siteId: string;
    initialMode: 'SITE' | 'BROWSER';
}

export function TimezoneDisplayForm({ siteId, initialMode }: TimezoneDisplayFormProps) {
    const [currentMode, setCurrentMode] = useState(initialMode);
    const [isPending, setIsPending] = useState(false);

    const handleSubmit = async (mode: 'SITE' | 'BROWSER') => {
        // The radios stay enabled while saving: disabling one would drop keyboard focus.
        if (isPending) return;
        setIsPending(true);
        const formData = new FormData();
        formData.append('siteId', siteId);
        formData.append('displayMode', mode);

        try {
            await updateTimezoneDisplayMode(formData);
            setCurrentMode(mode);
        } catch (error) {
            console.error('Failed to update timezone display mode:', error);
            // Let the probe finish first: a blocking alert would sit over the sign-in takeover.
            await checkAuthAfterFailure();
            if (!isAuthRequiredForCurrentPath()) alert('Failed to update settings. Please try again.');
        } finally {
            setIsPending(false);
        }
    };

    return (
        <form className="space-y-4">
            <fieldset className="flex flex-col gap-3" aria-busy={isPending}>
                <legend className="mb-3 text-sm font-medium leading-none text-gray-700 dark:text-gray-300">Timezone Display Mode</legend>
                <div className="flex gap-6">
                    <Label className="inline-flex items-center cursor-pointer font-normal">
                        <Radio
                            value="SITE"
                            checked={currentMode === 'SITE'}
                            onChange={() => handleSubmit('SITE')}
                        />
                        <span className="ml-2">Site Timezone</span>
                    </Label>
                    <Label className="inline-flex items-center cursor-pointer font-normal">
                        <Radio
                            value="BROWSER"
                            checked={currentMode === 'BROWSER'}
                            onChange={() => handleSubmit('BROWSER')}
                        />
                        <span className="ml-2">My Local Timezone (Browser)</span>
                    </Label>
                </div>
                <p className="text-xs text-gray-500 dark:text-gray-400 mt-1">
                    Choose whether to display charts and data in the site&apos;s physical timezone or your current local timezone.
                </p>
            </fieldset>
        </form>
    );
}
