'use client';

import { useState } from 'react';
import { Button } from '@/components/ui/Button';
import {
    applyCarChargeQuickEdit,
    snapCarCharge,
    stepDownCarCharge,
    stepUpCarCharge,
    type SiteLoadProfile,
} from '@/lib/smart-shift-jobs';

interface CarQuickEditProps {
    job: SiteLoadProfile;
    estimatedSoc?: { socPct: number; confidence: string } | null;
    isUpdating?: boolean;
    onChangeCharge: (patch: { current?: number; target?: number }) => void;
}

function estimateLocalCarPreview(
    capacityKwh: number,
    current: number,
    target: number,
    chargingLevel: 'level1' | 'level2',
): { energyKwh: number; durationHours: number } {
    const batteryKwh = (capacityKwh * Math.max(0, target - current)) / 100;
    if (batteryKwh <= 0) {
        return { energyKwh: 0, durationHours: 0 };
    }
    const powerKw = chargingLevel === 'level1' ? 1.5 : 9;
    const efficiency = chargingLevel === 'level1' ? 0.85 : 0.9;
    const wallKwh = batteryKwh / efficiency;
    return {
        energyKwh: batteryKwh,
        durationHours: wallKwh / powerKw,
    };
}

export function CarQuickEdit({ job, estimatedSoc = null, isUpdating = false, onChangeCharge }: CarQuickEditProps) {
    const carSettings = job.kind === 'car' ? job.carSettings : null;
    const serverCurrent = estimatedSoc ? snapCarCharge(estimatedSoc.socPct) : (carSettings?.initialStateOfCharge ?? 20);
    const serverTarget = carSettings?.targetStateOfCharge ?? 80;
    const isEstimated = estimatedSoc?.confidence === 'estimated';

    const [draft, setDraft] = useState<{
        jobId: string;
        baseCurrent: number;
        baseTarget: number;
        current: number;
        target: number;
    } | null>(null);

    if (!carSettings) return null;

    const useDraft =
        draft !== null &&
        draft.jobId === job.id &&
        (isUpdating || (draft.baseCurrent === serverCurrent && draft.baseTarget === serverTarget));

    const current = useDraft ? draft.current : serverCurrent;
    const target = useDraft ? draft.target : serverTarget;
    const preview = estimateLocalCarPreview(
        carSettings.capacityKwh,
        current,
        target,
        carSettings.chargingLevel,
    );

    const commitPatch = (patch: { current?: number; target?: number }) => {
        const next = applyCarChargeQuickEdit(
            {
                ...carSettings,
                initialStateOfCharge: current,
                targetStateOfCharge: target,
            },
            patch,
        );
        setDraft({
            jobId: job.id,
            baseCurrent: serverCurrent,
            baseTarget: serverTarget,
            current: next.initialStateOfCharge,
            target: next.targetStateOfCharge,
        });
        const outgoing: { current?: number; target?: number } = {};
        if (patch.current !== undefined || next.initialStateOfCharge !== current) {
            outgoing.current = next.initialStateOfCharge;
        }
        if (patch.target !== undefined || next.targetStateOfCharge !== target) {
            outgoing.target = next.targetStateOfCharge;
        }
        onChangeCharge(outgoing);
    };

    return (
        <div className="rounded-xl border border-slate-200 bg-slate-50/80 p-3 dark:border-slate-800 dark:bg-slate-900/60">
            <div className="flex flex-wrap items-center justify-between gap-2 text-xs text-slate-600 dark:text-slate-300">
                <span className="flex items-center gap-2 font-medium text-slate-900 dark:text-slate-100">
                    <span>
                        {job.name} · {isEstimated ? 'est. ' : ''}{Math.round(estimatedSoc && !useDraft ? estimatedSoc.socPct : current)}% → {Math.round(target)}%
                    </span>
                    {isUpdating ? (
                        <span
                            role="status"
                            className="inline-flex items-center gap-1.5 rounded-full bg-blue-50 px-2 py-0.5 text-[11px] font-medium text-blue-700 dark:bg-blue-950/60 dark:text-blue-300"
                        >
                            <span className="h-1.5 w-1.5 animate-pulse rounded-full bg-blue-600 motion-reduce:animate-none dark:bg-blue-400" />
                            Updating…
                        </span>
                    ) : null}
                </span>
                <span className="tabular-nums text-slate-500 dark:text-slate-400">
                    {preview.energyKwh.toFixed(1)} kWh · {preview.durationHours.toFixed(1)} hr ·{' '}
                    {carSettings.chargingLevel === 'level1' ? 'Level 1' : 'Level 2'}
                </span>
            </div>

            <div className="mt-3 grid grid-cols-1 gap-3 sm:grid-cols-2">
                <div className="space-y-1.5">
                    <div className="flex items-center justify-between text-xs">
                        <span className="text-slate-600 dark:text-slate-300">Charge now</span>
                        <span className="font-semibold tabular-nums text-slate-900 dark:text-slate-100">
                            {Math.round(current)}%
                        </span>
                    </div>
                    <div className="flex items-center gap-2">
                        <Button
                            type="button"
                            size="sm"
                            variant="outline"
                            disabled={current <= 0}
                            aria-label="Decrease current charge by 5%"
                            onClick={() => commitPatch({ current: stepDownCarCharge(current) })}
                        >
                            −5%
                        </Button>
                        <input tabIndex={0}
                            type="range"
                            min={0}
                            max={100}
                            step={5}
                            value={current}
                            aria-label="Current charge percentage"
                            onChange={e => commitPatch({ current: snapCarCharge(Number(e.target.value)) })}
                            className="h-2 w-full cursor-pointer accent-blue-600"
                        />
                        <Button
                            type="button"
                            size="sm"
                            variant="outline"
                            disabled={current >= 100}
                            aria-label="Increase current charge by 5%"
                            onClick={() => commitPatch({ current: stepUpCarCharge(current) })}
                        >
                            +5%
                        </Button>
                    </div>
                </div>

                <div className="space-y-1.5">
                    <div className="flex items-center justify-between text-xs">
                        <span className="text-slate-600 dark:text-slate-300">Target charge</span>
                        <span className="font-semibold tabular-nums text-slate-900 dark:text-slate-100">
                            {Math.round(target)}%
                        </span>
                    </div>
                    <div className="flex items-center gap-2">
                        <Button
                            type="button"
                            size="sm"
                            variant="outline"
                            disabled={target <= 0}
                            aria-label="Decrease target charge by 5%"
                            onClick={() => commitPatch({ target: stepDownCarCharge(target) })}
                        >
                            −5%
                        </Button>
                        <input tabIndex={0}
                            type="range"
                            min={0}
                            max={100}
                            step={5}
                            value={target}
                            aria-label="Target charge percentage"
                            onChange={e => commitPatch({ target: snapCarCharge(Number(e.target.value)) })}
                            className="h-2 w-full cursor-pointer accent-blue-600"
                        />
                        <Button
                            type="button"
                            size="sm"
                            variant="outline"
                            disabled={target >= 100}
                            aria-label="Increase target charge by 5%"
                            onClick={() => commitPatch({ target: stepUpCarCharge(target) })}
                        >
                            +5%
                        </Button>
                    </div>
                </div>
            </div>
        </div>
    );
}
