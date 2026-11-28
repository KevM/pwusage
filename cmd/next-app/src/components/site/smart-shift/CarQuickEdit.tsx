'use client';

import { Button } from '@/components/ui/Button';
import {
    snapCarCharge,
    stepDownCarCharge,
    stepUpCarCharge,
    type SiteLoadProfile,
} from '@/lib/smart-shift-jobs';

interface CarQuickEditProps {
    job: SiteLoadProfile;
    disabled?: boolean;
    onChangeCharge: (patch: { current?: number; target?: number }) => void;
}

export function CarQuickEdit({ job, disabled = false, onChangeCharge }: CarQuickEditProps) {
    if (job.kind !== 'car' || !job.carSettings) return null;
    const { initialStateOfCharge, targetStateOfCharge, chargingLevel } = job.carSettings;

    return (
        <div className="rounded-xl border border-slate-200 bg-slate-50/80 p-3 dark:border-slate-800 dark:bg-slate-900/60">
            <div className="flex flex-wrap items-center justify-between gap-2 text-xs text-slate-600 dark:text-slate-300">
                <span className="font-medium text-slate-900 dark:text-slate-100">
                    {job.name} · {Math.round(initialStateOfCharge)}% → {Math.round(targetStateOfCharge)}%
                </span>
                <span className="tabular-nums text-slate-500 dark:text-slate-400">
                    {job.energyKwh.toFixed(1)} kWh · {job.durationHours.toFixed(1)} hr ·{' '}
                    {chargingLevel === 'level1' ? 'Level 1' : 'Level 2'}
                </span>
            </div>

            <div className="mt-3 grid grid-cols-1 gap-3 sm:grid-cols-2">
                <div className="space-y-1.5">
                    <div className="flex items-center justify-between text-xs">
                        <span className="text-slate-600 dark:text-slate-300">Charge now</span>
                        <span className="font-semibold tabular-nums text-slate-900 dark:text-slate-100">
                            {Math.round(initialStateOfCharge)}%
                        </span>
                    </div>
                    <div className="flex items-center gap-2">
                        <Button
                            type="button"
                            size="sm"
                            variant="outline"
                            disabled={disabled || initialStateOfCharge <= 0}
                            aria-label="Decrease current charge by 5%"
                            onClick={() => onChangeCharge({ current: stepDownCarCharge(initialStateOfCharge) })}
                        >
                            −5%
                        </Button>
                        <input
                            type="range"
                            min={0}
                            max={100}
                            step={5}
                            value={initialStateOfCharge}
                            disabled={disabled}
                            aria-label="Current charge percentage"
                            onChange={e => onChangeCharge({ current: snapCarCharge(Number(e.target.value)) })}
                            className="h-2 w-full cursor-pointer accent-blue-600"
                        />
                        <Button
                            type="button"
                            size="sm"
                            variant="outline"
                            disabled={disabled || initialStateOfCharge >= 100}
                            aria-label="Increase current charge by 5%"
                            onClick={() => onChangeCharge({ current: stepUpCarCharge(initialStateOfCharge) })}
                        >
                            +5%
                        </Button>
                    </div>
                </div>

                <div className="space-y-1.5">
                    <div className="flex items-center justify-between text-xs">
                        <span className="text-slate-600 dark:text-slate-300">Target charge</span>
                        <span className="font-semibold tabular-nums text-slate-900 dark:text-slate-100">
                            {Math.round(targetStateOfCharge)}%
                        </span>
                    </div>
                    <div className="flex items-center gap-2">
                        <Button
                            type="button"
                            size="sm"
                            variant="outline"
                            disabled={disabled || targetStateOfCharge <= initialStateOfCharge}
                            aria-label="Decrease target charge by 5%"
                            onClick={() => onChangeCharge({ target: stepDownCarCharge(targetStateOfCharge) })}
                        >
                            −5%
                        </Button>
                        <input
                            type="range"
                            min={0}
                            max={100}
                            step={5}
                            value={targetStateOfCharge}
                            disabled={disabled}
                            aria-label="Target charge percentage"
                            onChange={e => onChangeCharge({ target: snapCarCharge(Number(e.target.value)) })}
                            className="h-2 w-full cursor-pointer accent-blue-600"
                        />
                        <Button
                            type="button"
                            size="sm"
                            variant="outline"
                            disabled={disabled || targetStateOfCharge >= 100}
                            aria-label="Increase target charge by 5%"
                            onClick={() => onChangeCharge({ target: stepUpCarCharge(targetStateOfCharge) })}
                        >
                            +5%
                        </Button>
                    </div>
                </div>
            </div>
        </div>
    );
}
