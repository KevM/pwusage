'use client';

import { Button } from '@/components/ui/Button';
import type { SiteLoadProfile } from '@/lib/smart-shift-jobs';
import { CarQuickEdit } from './CarQuickEdit';

interface JobSelectorBarProps {
    jobs: SiteLoadProfile[];
    selectedJobId: string | null;
    estimatedSocByJob?: ReadonlyMap<string, { socPct: number; confidence: string }>;
    isUpdating?: boolean;
    onSelectJob: (jobId: string) => void;
    onManageJobs: () => void;
    onQuickEditCar: (jobId: string, patch: { current?: number; target?: number }) => void;
}

export function JobSelectorBar({
    jobs,
    selectedJobId,
    estimatedSocByJob,
    isUpdating = false,
    onSelectJob,
    onManageJobs,
    onQuickEditCar,
}: JobSelectorBarProps) {
    const selectedJob = jobs.find(j => j.id === selectedJobId) ?? jobs[0] ?? null;

    return (
        <div className="space-y-3">
            <div className="flex flex-wrap items-center justify-between gap-2">
                <div className="flex flex-wrap items-center gap-2" role="group" aria-label="Saved jobs">
                    {jobs.map(job => {
                        const active = selectedJob?.id === job.id;
                        return (
                            <button
                                tabIndex={0}
                                key={job.id}
                                type="button"
                                aria-pressed={active}
                                onClick={() => onSelectJob(job.id)}
                                className={`inline-flex items-center gap-1.5 rounded-full border px-3 py-1.5 text-sm font-medium transition-colors motion-reduce:transition-none ${
                                    active
                                        ? 'border-blue-600 bg-blue-600 text-white dark:border-blue-500 dark:bg-blue-500'
                                        : 'border-slate-200 bg-white text-slate-700 hover:bg-slate-50 dark:border-slate-700 dark:bg-slate-900 dark:text-slate-200 dark:hover:bg-slate-800'
                                }`}
                            >
                                <span>{job.name}</span>
                                <span
                                    className={`text-xs tabular-nums ${
                                        active ? 'text-blue-100' : 'text-slate-500 dark:text-slate-400'
                                    }`}
                                >
                                    · {job.energyKwh.toFixed(1).replace(/\.0$/, '')} kWh
                                </span>
                            </button>
                        );
                    })}
                </div>
                <Button type="button" size="sm" variant="outline" onClick={onManageJobs}>
                    Manage Jobs
                </Button>
            </div>

            {selectedJob && selectedJob.kind === 'car' ? (
                <CarQuickEdit
                    job={selectedJob}
                    estimatedSoc={estimatedSocByJob?.get(selectedJob.id) ?? null}
                    isUpdating={isUpdating}
                    onChangeCharge={patch => onQuickEditCar(selectedJob.id, patch)}
                />
            ) : null}
        </div>
    );
}
