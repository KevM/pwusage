'use client';

import Link from 'next/link';
import { useState } from 'react';
import { Alert, AlertDescription, AlertTitle } from '@/components/ui/Alert';
import { Button } from '@/components/ui/Button';
import { SectionCard } from '@/components/ui/SectionCard';
import type { CreateJobInput, UpdateJobInput } from '@/lib/smart-shift-jobs';
import {
    buildSmartShiftPresentation,
    SMART_SHIFT_COPY,
    type SmartShiftChoiceID,
    type SmartShiftScreenPresentation,
} from '@/lib/smart-shift-presentation';
import type { SmartShiftViewModel } from '@/lib/smart-shift-service';
import { JobSelectorBar } from './JobSelectorBar';
import { ManageJobsDialog } from './ManageJobsDialog';
import { SmartShiftBankChart } from './SmartShiftBankChart';
import { SmartShiftDetailsPanel } from './SmartShiftDetailsPanel';
import { SmartShiftVerdictCard } from './SmartShiftVerdictCard';

interface SmartShiftViewProps {
    siteId: string;
    initialModel: SmartShiftViewModel | null;
    initialPresentation: SmartShiftScreenPresentation | null;
}

export function SmartShiftView({
    siteId,
    initialModel,
    initialPresentation,
}: SmartShiftViewProps) {
    const [model, setModel] = useState<SmartShiftViewModel | null>(initialModel);
    const [presentation, setPresentation] = useState<SmartShiftScreenPresentation | null>(
        initialPresentation,
    );
    const [selectedJobId, setSelectedJobId] = useState<string | null>(
        initialModel?.selectedJobId ?? initialModel?.jobs[0]?.id ?? null,
    );
    const [selectedChoice, setSelectedChoice] = useState<SmartShiftChoiceID>('recommended');
    const [tappedPeriodKey, setTappedPeriodKey] = useState<string | null>(null);
    const [manageOpen, setManageOpen] = useState(false);
    const [busy, setBusy] = useState(false);
    const [errorMessage, setErrorMessage] = useState<string | null>(null);

    const refreshSmartShift = async (jobIdOverride?: string | null) => {
        const query = jobIdOverride ? `?jobId=${encodeURIComponent(jobIdOverride)}` : '';
        const res = await fetch(`/api/site/${encodeURIComponent(siteId)}/smart-shift${query}`, {
            cache: 'no-store',
        });
        if (!res.ok) {
            throw new Error('Could not refresh Smart Shift.');
        }
        const data = (await res.json()) as {
            model: SmartShiftViewModel;
            presentation: SmartShiftScreenPresentation;
        };
        setModel(data.model);
        setPresentation(data.presentation);
        const nextJobId = jobIdOverride ?? data.model.selectedJobId ?? data.model.jobs[0]?.id ?? null;
        setSelectedJobId(nextJobId);
        if (data.presentation.kind === 'verdict' && data.presentation.verdict.isNow) {
            setSelectedChoice('now');
        }
    };

    const handleSelectJob = async (jobId: string) => {
        setSelectedJobId(jobId);
        setTappedPeriodKey(null);
        setErrorMessage(null);
        if (model) {
            const nextPresentation = buildSmartShiftPresentation(model, { jobId });
            setPresentation(nextPresentation);
            if (nextPresentation.kind === 'verdict') {
                setSelectedChoice(nextPresentation.verdict.isNow ? 'now' : 'recommended');
            }
        }
        try {
            await fetch(`/api/site/${encodeURIComponent(siteId)}/jobs`, {
                method: 'PATCH',
                headers: { 'Content-Type': 'application/json' },
                body: JSON.stringify({ selectedId: jobId }),
            });
            await refreshSmartShift(jobId);
        } catch {
            // Local presentation already updated from cached evaluations.
        }
    };

    const handleQuickEditCar = async (jobId: string, patch: { current?: number; target?: number }) => {
        setBusy(true);
        setErrorMessage(null);
        try {
            const res = await fetch(
                `/api/site/${encodeURIComponent(siteId)}/jobs/${encodeURIComponent(jobId)}`,
                {
                    method: 'PATCH',
                    headers: { 'Content-Type': 'application/json' },
                    body: JSON.stringify({ quickEditCarCharge: patch }),
                },
            );
            if (!res.ok) {
                const payload = (await res.json().catch(() => ({}))) as { error?: string };
                throw new Error(payload.error || 'Could not update car charge.');
            }
            await refreshSmartShift(jobId);
        } catch (err) {
            setErrorMessage(err instanceof Error ? err.message : 'Could not update car charge.');
        } finally {
            setBusy(false);
        }
    };

    const mutateJson = async (url: string, method: 'POST' | 'PATCH' | 'DELETE', body?: unknown) => {
        const res = await fetch(url, {
            method,
            ...(body !== undefined
                ? {
                      headers: { 'Content-Type': 'application/json' },
                      body: JSON.stringify(body),
                  }
                : {}),
        });
        if (!res.ok) {
            const payload = (await res.json().catch(() => ({}))) as { error?: string };
            throw new Error(payload.error || 'Request failed.');
        }
        await refreshSmartShift();
    };

    const handleCreateJob = async (input: CreateJobInput) => {
        await mutateJson(`/api/site/${encodeURIComponent(siteId)}/jobs`, 'POST', input);
    };

    const handleUpdateJob = async (jobId: string, patch: UpdateJobInput) => {
        await mutateJson(
            `/api/site/${encodeURIComponent(siteId)}/jobs/${encodeURIComponent(jobId)}`,
            'PATCH',
            patch,
        );
    };

    const handleDeleteJob = async (jobId: string) => {
        await mutateJson(
            `/api/site/${encodeURIComponent(siteId)}/jobs/${encodeURIComponent(jobId)}`,
            'DELETE',
        );
    };

    const handleDuplicateJob = async (jobId: string) => {
        await mutateJson(`/api/site/${encodeURIComponent(siteId)}/jobs`, 'POST', {
            duplicateFromId: jobId,
        });
    };

    const handleReorderJobs = async (orderedIds: string[]) => {
        await mutateJson(`/api/site/${encodeURIComponent(siteId)}/jobs`, 'PATCH', {
            orderedIds,
        });
    };

    if (!model || !presentation) {
        return (
            <Alert>
                <AlertTitle>Smart Shift unavailable</AlertTitle>
                <AlertDescription>{SMART_SHIFT_COPY.cannotCompareMessage}</AlertDescription>
            </Alert>
        );
    }

    const activeChoice: SmartShiftChoiceID =
        presentation.kind === 'verdict' && presentation.verdict.isNow ? 'now' : selectedChoice;

    return (
        <div className="space-y-4">
            {errorMessage ? (
                <Alert variant="danger">
                    <AlertDescription>{errorMessage}</AlertDescription>
                </Alert>
            ) : null}

            {model.jobs.length > 0 ? (
                <JobSelectorBar
                    jobs={model.jobs}
                    selectedJobId={selectedJobId}
                    busy={busy}
                    onSelectJob={handleSelectJob}
                    onManageJobs={() => setManageOpen(true)}
                    onQuickEditCar={handleQuickEditCar}
                />
            ) : null}

            {presentation.kind === 'no-jobs' ? (
                <SectionCard>
                    <div className="space-y-3 py-4 text-center">
                        <h2 className="text-lg font-semibold text-slate-900 dark:text-slate-100">
                            No saved jobs yet
                        </h2>
                        <p className="mx-auto max-w-md text-sm text-slate-600 dark:text-slate-300">
                            Add a job like charging your car or running the dishwasher to see the cheapest
                            time to start.
                        </p>
                        <div>
                            <Button type="button" onClick={() => setManageOpen(true)}>
                                Add a Job
                            </Button>
                        </div>
                    </div>
                </SectionCard>
            ) : presentation.kind === 'blocked' ? (
                <SectionCard>
                    <div className="space-y-3 py-2">
                        <h2 className="text-base font-semibold text-slate-900 dark:text-slate-100">
                            Smart Shift unavailable
                        </h2>
                        <p className="text-sm text-slate-600 dark:text-slate-300">{presentation.message}</p>
                        {model.unavailableReason === 'missingTariff' ? (
                            <div>
                                <Link
                                    href={`/site/${encodeURIComponent(siteId)}?view=settings`}
                                    className="text-sm font-medium text-blue-600 hover:underline dark:text-blue-400"
                                >
                                    Open Settings to add a rate plan →
                                </Link>
                            </div>
                        ) : null}
                    </div>
                </SectionCard>
            ) : (
                <>
                    <SmartShiftVerdictCard
                        verdict={presentation.verdict}
                        selectedChoice={activeChoice}
                        onSelectChoice={setSelectedChoice}
                        onSelectBetterJob={handleSelectJob}
                        betterJobHint={presentation.verdict.betterJobHint}
                    />
                    <SmartShiftBankChart
                        verdict={presentation.verdict}
                        selectedChoice={activeChoice}
                        tappedPeriodKey={tappedPeriodKey}
                        usesSolar={model.usesSolar}
                        solarAttribution={model.solarAttribution}
                        onSelectBar={key =>
                            setTappedPeriodKey(prev => (prev === key ? null : key))
                        }
                        onSelectSlot={() => setSelectedChoice('recommended')}
                    />
                    <SmartShiftDetailsPanel
                        verdict={presentation.verdict}
                        selectedChoice={activeChoice}
                        energyDataThrough={model.energyDataThrough}
                        timeZone={model.site.timezone}
                    />
                </>
            )}

            <ManageJobsDialog
                open={manageOpen}
                jobs={model.jobs}
                onClose={() => setManageOpen(false)}
                onCreateJob={handleCreateJob}
                onUpdateJob={handleUpdateJob}
                onDeleteJob={handleDeleteJob}
                onDuplicateJob={handleDuplicateJob}
                onReorderJobs={handleReorderJobs}
            />
        </div>
    );
}
