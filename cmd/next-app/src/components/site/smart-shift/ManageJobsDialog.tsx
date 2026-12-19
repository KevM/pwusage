'use client';

import { useId, useState } from 'react';
import { Button } from '@/components/ui/Button';
import { Dialog } from '@/components/ui/Dialog';
import {
    CAR_CHARGE_STEP,
    DEFAULT_CHARGING_EFFICIENCY,
    DEFAULT_COMFORT_FLOOR_PCT,
    DEFAULT_DAILY_BASELINE_MILES,
    JOB_SIZE_PRESETS,
    JOB_TEMPLATES,
    MAXIMUM_CAR_CAPACITY_KWH,
    normalizeCalendarTag,
    resolveCarDrivingSettings,
    type CarChargingLevel,
    type CreateJobInput,
    type JobKind,
    type JobSize,
    type JobTemplate,
    type SiteLoadProfile,
    type UpdateJobInput,
} from '@/lib/smart-shift-jobs';
import {
    EFFICIENCY_PRESETS,
    EFFICIENCY_UNITS,
    fromMiPerKwh,
    toMiPerKwh,
    type EfficiencyUnit,
} from '@/lib/ev-calendar/efficiency-units';

interface ManageJobsDialogProps {
    open: boolean;
    jobs: SiteLoadProfile[];
    onClose: () => void;
    onCreateJob: (input: CreateJobInput) => Promise<void>;
    onUpdateJob: (jobId: string, patch: UpdateJobInput) => Promise<void>;
    onDeleteJob: (jobId: string) => Promise<void>;
    onDuplicateJob: (jobId: string) => Promise<void>;
    onReorderJobs: (orderedIds: string[]) => Promise<void>;
}

type DialogMode =
    | { view: 'list' }
    | { view: 'templates' }
    | { view: 'form'; editingJobId: string | null; kind: JobKind };

export function ManageJobsDialog({
    open,
    jobs,
    onClose,
    onCreateJob,
    onUpdateJob,
    onDeleteJob,
    onDuplicateJob,
    onReorderJobs,
}: ManageJobsDialogProps) {
    const [mode, setMode] = useState<DialogMode>({ view: 'list' });
    const [confirmDeleteId, setConfirmDeleteId] = useState<string | null>(null);
    const [saving, setSaving] = useState(false);
    const fieldId = useId();
    const [error, setError] = useState<string | null>(null);

    const [name, setName] = useState('');
    const [energyKwh, setEnergyKwh] = useState('5');
    const [durationHours, setDurationHours] = useState('2');
    const [size, setSize] = useState<JobSize | null>(null);
    const [capacityKwh, setCapacityKwh] = useState('60');
    const [initialSoc, setInitialSoc] = useState('20');
    const [targetSoc, setTargetSoc] = useState('80');
    const [chargingLevel, setChargingLevel] = useState<CarChargingLevel>('level2');
    const [efficiencyUnit, setEfficiencyUnit] = useState<EfficiencyUnit>('mi_per_kwh');
    const [efficiencyInput, setEfficiencyInput] = useState('');
    const [chargingEfficiencyPct, setChargingEfficiencyPct] = useState(String(Math.round(DEFAULT_CHARGING_EFFICIENCY * 100)));
    const [calendarTagsInput, setCalendarTagsInput] = useState('');
    const [isDefaultCalendarCar, setIsDefaultCalendarCar] = useState(false);
    const [comfortFloorPct, setComfortFloorPct] = useState(String(DEFAULT_COMFORT_FLOOR_PCT));
    const [dailyBaselineMiles, setDailyBaselineMiles] = useState(String(DEFAULT_DAILY_BASELINE_MILES));

    const handleClose = () => {
        setMode({ view: 'list' });
        setConfirmDeleteId(null);
        setError(null);
        onClose();
    };

    if (!open) return null;

    const openEdit = (job: SiteLoadProfile) => {
        setError(null);
        setName(job.name);
        setEnergyKwh(String(job.energyKwh));
        setDurationHours(String(job.durationHours));
        setSize(job.size ?? null);
        if (job.carSettings) {
            setCapacityKwh(String(job.carSettings.capacityKwh));
            setInitialSoc(String(job.carSettings.initialStateOfCharge));
            setTargetSoc(String(job.carSettings.targetStateOfCharge));
            setChargingLevel(job.carSettings.chargingLevel);
            const driving = resolveCarDrivingSettings(job.carSettings);
            setEfficiencyUnit('mi_per_kwh');
            setEfficiencyInput(driving.efficiencyMiPerKwh !== null ? String(driving.efficiencyMiPerKwh) : '');
            setChargingEfficiencyPct(String(Math.round(driving.chargingEfficiency * 100)));
            setCalendarTagsInput(driving.calendarTags.map(t => `#${t}`).join(', '));
            setIsDefaultCalendarCar(job.carSettings.isDefaultCalendarCar
                ?? !jobs.some(other => other.kind === 'car' && other.id !== job.id));
            setComfortFloorPct(String(driving.comfortFloorPct));
            setDailyBaselineMiles(String(driving.dailyBaselineMiles));
        }
        setMode({ view: 'form', editingJobId: job.id, kind: job.kind });
    };

    const openTemplate = (template: JobTemplate) => {
        setError(null);
        const { draft } = template;
        setName(draft.name);
        setEnergyKwh(String(draft.energyKwh));
        setDurationHours(String(draft.durationHours));
        setSize(draft.size);
        if (draft.carSettings) {
            setCapacityKwh(String(draft.carSettings.capacityKwh));
            setInitialSoc(String(draft.carSettings.initialStateOfCharge));
            setTargetSoc(String(draft.carSettings.targetStateOfCharge));
            setChargingLevel(draft.carSettings.chargingLevel);
            setEfficiencyUnit('mi_per_kwh');
            setEfficiencyInput('');
            setChargingEfficiencyPct(String(Math.round(DEFAULT_CHARGING_EFFICIENCY * 100)));
            setCalendarTagsInput('');
            setIsDefaultCalendarCar(!jobs.some(job => job.kind === 'car'));
            setComfortFloorPct(String(DEFAULT_COMFORT_FLOOR_PCT));
            setDailyBaselineMiles(String(DEFAULT_DAILY_BASELINE_MILES));
        }
        setMode({ view: 'form', editingJobId: null, kind: draft.kind });
    };

    const handleMove = async (index: number, delta: -1 | 1) => {
        const target = index + delta;
        if (target < 0 || target >= jobs.length) return;
        const nextOrder = jobs.map(j => j.id);
        const [item] = nextOrder.splice(index, 1);
        nextOrder.splice(target, 0, item);
        setSaving(true);
        setError(null);
        try {
            await onReorderJobs(nextOrder);
        } catch (err) {
            setError(err instanceof Error ? err.message : 'Could not reorder jobs.');
        } finally {
            setSaving(false);
        }
    };

    const handleSubmit = async (event: React.FormEvent) => {
        event.preventDefault();
        if (mode.view !== 'form') return;
        setSaving(true);
        setError(null);
        try {
            const trimmedName = name.trim();
            if (mode.kind === 'car') {
                const parsedEff = efficiencyInput.trim() === ''
                    ? null
                    : toMiPerKwh(Number(efficiencyInput), efficiencyUnit);
                if (efficiencyInput.trim() !== '' && parsedEff === null) {
                    setError('Enter a valid driving efficiency.');
                    setSaving(false);
                    return;
                }
                const parsedTags: string[] = [];
                for (const raw of calendarTagsInput.split(/[\s,]+/)) {
                    if (!raw.trim()) continue;
                    const tag = normalizeCalendarTag(raw);
                    if (!tag) {
                        setError('Calendar tags may use only letters, numbers, - and _.');
                        setSaving(false);
                        return;
                    }
                    if (!parsedTags.includes(tag)) parsedTags.push(tag);
                }
                const carSettings = {
                    capacityKwh: Number(capacityKwh),
                    initialStateOfCharge: Number(initialSoc),
                    targetStateOfCharge: Number(targetSoc),
                    chargingLevel,
                    efficiencyMiPerKwh: parsedEff,
                    chargingEfficiency: Number(chargingEfficiencyPct) / 100,
                    calendarTags: parsedTags,
                    isDefaultCalendarCar,
                    comfortFloorPct: Number(comfortFloorPct),
                    dailyBaselineMiles: Number(dailyBaselineMiles),
                };
                if (mode.editingJobId) {
                    await onUpdateJob(mode.editingJobId, { name: trimmedName, carSettings });
                } else {
                    await onCreateJob({ name: trimmedName, kind: 'car', carSettings });
                }
            } else {
                const parsedEnergy = Number(energyKwh);
                const parsedDuration = Number(durationHours);
                const resolvedSize = mode.kind === 'custom' ? size : null;
                if (mode.editingJobId) {
                    await onUpdateJob(mode.editingJobId, {
                        name: trimmedName,
                        energyKwh: parsedEnergy,
                        durationHours: parsedDuration,
                        size: resolvedSize,
                    });
                } else {
                    await onCreateJob({
                        name: trimmedName,
                        kind: mode.kind,
                        energyKwh: parsedEnergy,
                        durationHours: parsedDuration,
                        size: resolvedSize,
                    });
                }
            }
            setMode({ view: 'list' });
        } catch (err) {
            setError(err instanceof Error ? err.message : 'Could not save job.');
        } finally {
            setSaving(false);
        }
    };

    return (
        // Native modal: focus moves in, the page behind is inert, Escape closes
        // (not mid-save) and focus returns to the opener.
        <Dialog onClose={handleClose} dismissible={!saving} labelledBy="manage-jobs-title" className="max-w-lg p-5">
            <div>
                <div className="flex items-center justify-between gap-3 border-b border-slate-200 pb-3 dark:border-slate-800">
                    <h2 id="manage-jobs-title" className="text-lg font-semibold text-slate-900 dark:text-slate-100">
                        {mode.view === 'list'
                            ? 'Saved Jobs'
                            : mode.view === 'templates'
                              ? 'Add a Job'
                              : mode.editingJobId
                                ? 'Edit Job'
                                : 'New Job'}
                    </h2>
                    <Button type="button" size="sm" variant="secondary" onClick={handleClose}>
                        Close
                    </Button>
                </div>

                {error ? (
                    <div className="mt-3 rounded-lg border border-red-200 bg-red-50 px-3 py-2 text-xs text-red-800 dark:border-red-900/60 dark:bg-red-950/40 dark:text-red-200">
                        {error}
                    </div>
                ) : null}

                {mode.view === 'list' ? (
                    <div className="mt-4 space-y-3">
                        {jobs.length === 0 ? (
                            <p className="py-4 text-sm text-slate-600 dark:text-slate-300">
                                No saved jobs yet. Add one to compare start times.
                            </p>
                        ) : (
                            <ul className="space-y-2">
                                {jobs.map((job, idx) => (
                                    <li
                                        key={job.id}
                                        className="rounded-xl border border-slate-200 p-3 dark:border-slate-800"
                                    >
                                        <div className="flex flex-wrap items-center justify-between gap-2">
                                            <div>
                                                <div className="text-sm font-medium text-slate-900 dark:text-slate-100">
                                                    {job.name}
                                                </div>
                                                <div className="text-xs tabular-nums text-slate-500 dark:text-slate-400">
                                                    {job.energyKwh.toFixed(1).replace(/\.0$/, '')} kWh ·{' '}
                                                    {job.durationHours.toFixed(1).replace(/\.0$/, '')} hr
                                                </div>
                                            </div>
                                            <div className="flex flex-wrap items-center gap-1">
                                                <Button
                                                    type="button"
                                                    size="sm"
                                                    variant="secondary"
                                                    disabled={saving || idx === 0}
                                                    aria-label={`Move ${job.name} up`}
                                                    onClick={() => handleMove(idx, -1)}
                                                >
                                                    Up
                                                </Button>
                                                <Button
                                                    type="button"
                                                    size="sm"
                                                    variant="secondary"
                                                    disabled={saving || idx === jobs.length - 1}
                                                    aria-label={`Move ${job.name} down`}
                                                    onClick={() => handleMove(idx, 1)}
                                                >
                                                    Down
                                                </Button>
                                                <Button
                                                    type="button"
                                                    size="sm"
                                                    variant="outline"
                                                    disabled={saving}
                                                    onClick={() => openEdit(job)}
                                                >
                                                    Edit
                                                </Button>
                                                <Button
                                                    type="button"
                                                    size="sm"
                                                    variant="outline"
                                                    disabled={saving}
                                                    onClick={async () => {
                                                        setSaving(true);
                                                        setError(null);
                                                        try {
                                                            await onDuplicateJob(job.id);
                                                        } catch (err) {
                                                            setError(
                                                                err instanceof Error
                                                                    ? err.message
                                                                    : 'Could not duplicate job.',
                                                            );
                                                        } finally {
                                                            setSaving(false);
                                                        }
                                                    }}
                                                >
                                                    Duplicate
                                                </Button>
                                                {confirmDeleteId === job.id ? (
                                                    <Button
                                                        type="button"
                                                        size="sm"
                                                        variant="danger"
                                                        disabled={saving}
                                                        onClick={async () => {
                                                            setSaving(true);
                                                            setError(null);
                                                            try {
                                                                await onDeleteJob(job.id);
                                                                setConfirmDeleteId(null);
                                                            } catch (err) {
                                                                setError(
                                                                    err instanceof Error
                                                                        ? err.message
                                                                        : 'Could not delete job.',
                                                                );
                                                            } finally {
                                                                setSaving(false);
                                                            }
                                                        }}
                                                    >
                                                        Confirm Delete
                                                    </Button>
                                                ) : (
                                                    <Button
                                                        type="button"
                                                        size="sm"
                                                        variant="secondary"
                                                        disabled={saving}
                                                        onClick={() => setConfirmDeleteId(job.id)}
                                                    >
                                                        Delete
                                                    </Button>
                                                )}
                                            </div>
                                        </div>
                                    </li>
                                ))}
                            </ul>
                        )}

                        <div className="flex justify-end pt-2">
                            <Button type="button" onClick={() => setMode({ view: 'templates' })}>
                                Add a Job
                            </Button>
                        </div>
                    </div>
                ) : mode.view === 'templates' ? (
                    <div className="mt-4 space-y-3">
                        <div className="grid grid-cols-1 gap-2 sm:grid-cols-2">
                            {JOB_TEMPLATES.map(template => (
                                <button tabIndex={0}
                                    key={template.id}
                                    type="button"
                                    onClick={() => openTemplate(template)}
                                    className="rounded-xl border border-slate-200 p-3 text-left transition-colors hover:bg-slate-50 motion-reduce:transition-none dark:border-slate-800 dark:hover:bg-slate-800/70"
                                >
                                    <div className="text-sm font-medium text-slate-900 dark:text-slate-100">
                                        {template.title}
                                    </div>
                                    <div className="mt-0.5 text-xs text-slate-500 dark:text-slate-400">
                                        {template.subtitle}
                                    </div>
                                </button>
                            ))}
                        </div>
                        <div className="flex justify-start">
                            <Button type="button" variant="secondary" onClick={() => setMode({ view: 'list' })}>
                                Back
                            </Button>
                        </div>
                    </div>
                ) : (
                    <form onSubmit={handleSubmit} className="mt-4 space-y-4">
                        <div>
                            <label htmlFor={`${fieldId}-name`} className="block text-xs font-medium text-slate-700 dark:text-slate-300">
                                Job name
                            </label>
                            <input
                                id={`${fieldId}-name`}
                                type="text"
                                required
                                maxLength={120}
                                value={name}
                                onChange={e => setName(e.target.value)}
                                className="mt-1 w-full rounded-lg border border-slate-300 bg-white px-3 py-2 text-sm text-slate-900 dark:border-slate-700 dark:bg-slate-950 dark:text-slate-100"
                            />
                        </div>

                        {mode.kind === 'car' ? (
                            <div className="space-y-3">
                                <div>
                                    <label htmlFor={`${fieldId}-capacity`} className="block text-xs font-medium text-slate-700 dark:text-slate-300">
                                        Battery size (kWh)
                                    </label>
                                    <input
                                        id={`${fieldId}-capacity`}
                                        type="number"
                                        required
                                        min={1}
                                        max={MAXIMUM_CAR_CAPACITY_KWH}
                                        step="any"
                                        value={capacityKwh}
                                        onChange={e => setCapacityKwh(e.target.value)}
                                        className="mt-1 w-full rounded-lg border border-slate-300 bg-white px-3 py-2 text-sm text-slate-900 dark:border-slate-700 dark:bg-slate-950 dark:text-slate-100"
                                    />
                                </div>
                                <div className="grid grid-cols-2 gap-3">
                                    <div>
                                        <label htmlFor={`${fieldId}-initial-soc`} className="block text-xs font-medium text-slate-700 dark:text-slate-300">
                                            Charge now (%)
                                        </label>
                                        <input
                                            id={`${fieldId}-initial-soc`}
                                            type="number"
                                            required
                                            min={0}
                                            max={100}
                                            step={5}
                                            value={initialSoc}
                                            onChange={e => setInitialSoc(e.target.value)}
                                            className="mt-1 w-full rounded-lg border border-slate-300 bg-white px-3 py-2 text-sm text-slate-900 dark:border-slate-700 dark:bg-slate-950 dark:text-slate-100"
                                        />
                                    </div>
                                    <div>
                                        <label htmlFor={`${fieldId}-target-soc`} className="block text-xs font-medium text-slate-700 dark:text-slate-300">
                                            Target charge (%)
                                        </label>
                                        <input
                                            id={`${fieldId}-target-soc`}
                                            type="number"
                                            required
                                            min={0}
                                            max={100}
                                            step={5}
                                            value={targetSoc}
                                            onChange={e => setTargetSoc(e.target.value)}
                                            className="mt-1 w-full rounded-lg border border-slate-300 bg-white px-3 py-2 text-sm text-slate-900 dark:border-slate-700 dark:bg-slate-950 dark:text-slate-100"
                                        />
                                    </div>
                                </div>
                                <div>
                                    <label htmlFor={`${fieldId}-charging-level`} className="block text-xs font-medium text-slate-700 dark:text-slate-300">
                                        Charging level
                                    </label>
                                    <select
                                        id={`${fieldId}-charging-level`}
                                        value={chargingLevel}
                                        onChange={e => setChargingLevel(e.target.value as CarChargingLevel)}
                                        className="mt-1 w-full rounded-lg border border-slate-300 bg-white px-3 py-2 text-sm text-slate-900 dark:border-slate-700 dark:bg-slate-950 dark:text-slate-100"
                                    >
                                        <option value="level1">Level 1 (120V)</option>
                                        <option value="level2">Level 2 (240V)</option>
                                    </select>
                                </div>

                                <div className="space-y-3 border-t border-slate-200 pt-3 dark:border-slate-800">
                                    <p className="text-xs font-semibold text-slate-800 dark:text-slate-200">
                                        Calendar Driving Forecast
                                    </p>

                                    <div className="space-y-1.5">
                                        <div className="flex flex-wrap items-center justify-between gap-2">
                                            <label htmlFor={`${fieldId}-efficiency`} className="block text-xs font-medium text-slate-700 dark:text-slate-300">
                                                Driving efficiency
                                            </label>
                                            <div className="flex flex-wrap gap-1" role="group" aria-label="Efficiency unit">
                                                {EFFICIENCY_UNITS.map(u => (
                                                    <Button
                                                        key={u.unit}
                                                        type="button"
                                                        size="sm"
                                                        variant={efficiencyUnit === u.unit ? 'primary' : 'outline'}
                                                        aria-pressed={efficiencyUnit === u.unit}
                                                        onClick={() => {
                                                            const currentCanonical = efficiencyInput.trim()
                                                                ? toMiPerKwh(Number(efficiencyInput), efficiencyUnit)
                                                                : null;
                                                            setEfficiencyUnit(u.unit);
                                                            if (currentCanonical !== null) {
                                                                const converted = fromMiPerKwh(currentCanonical, u.unit);
                                                                setEfficiencyInput(u.unit === 'wh_per_mi' ? converted.toFixed(0) : converted.toFixed(1));
                                                            }
                                                        }}
                                                    >
                                                        {u.shortLabel}
                                                    </Button>
                                                ))}
                                            </div>
                                        </div>
                                        <input
                                            id={`${fieldId}-efficiency`}
                                            type="number"
                                            min={0.1}
                                            step="any"
                                            placeholder="Optional (e.g. 3.3)"
                                            value={efficiencyInput}
                                            onChange={e => setEfficiencyInput(e.target.value)}
                                            className="w-full rounded-lg border border-slate-300 bg-white px-3 py-2 text-sm text-slate-900 dark:border-slate-700 dark:bg-slate-950 dark:text-slate-100"
                                        />
                                        <div className="flex flex-wrap gap-1.5">
                                            {EFFICIENCY_PRESETS.map(preset => (
                                                <Button
                                                    key={preset.id}
                                                    type="button"
                                                    size="sm"
                                                    variant="outline"
                                                    onClick={() => {
                                                        const val = fromMiPerKwh(preset.efficiencyMiPerKwh, efficiencyUnit);
                                                        setEfficiencyInput(efficiencyUnit === 'wh_per_mi' ? val.toFixed(0) : val.toFixed(1));
                                                    }}
                                                >
                                                    {preset.label} (~{preset.efficiencyMiPerKwh} mi/kWh)
                                                </Button>
                                            ))}
                                        </div>
                                    </div>

                                    <div className="grid grid-cols-3 gap-2">
                                        <div>
                                            <label htmlFor={`${fieldId}-charge-eff`} className="block text-xs font-medium text-slate-700 dark:text-slate-300">
                                                Charging eff. (%)
                                            </label>
                                            <input
                                                id={`${fieldId}-charge-eff`}
                                                type="number"
                                                min={50}
                                                max={100}
                                                step={1}
                                                value={chargingEfficiencyPct}
                                                onChange={e => setChargingEfficiencyPct(e.target.value)}
                                                className="mt-1 w-full rounded-lg border border-slate-300 bg-white px-2.5 py-2 text-sm text-slate-900 dark:border-slate-700 dark:bg-slate-950 dark:text-slate-100"
                                            />
                                        </div>
                                        <div>
                                            <label htmlFor={`${fieldId}-comfort-floor`} className="block text-xs font-medium text-slate-700 dark:text-slate-300">
                                                Comfort floor (%)
                                            </label>
                                            <select
                                                id={`${fieldId}-comfort-floor`}
                                                value={comfortFloorPct}
                                                onChange={e => setComfortFloorPct(e.target.value)}
                                                className="mt-1 w-full rounded-lg border border-slate-300 bg-white px-2.5 py-2 text-sm text-slate-900 dark:border-slate-700 dark:bg-slate-950 dark:text-slate-100"
                                            >
                                                {Array.from({ length: 19 }, (_, idx) => idx * CAR_CHARGE_STEP).map(pct => (
                                                    <option key={pct} value={String(pct)}>{pct}%</option>
                                                ))}
                                            </select>
                                        </div>
                                        <div>
                                            <label htmlFor={`${fieldId}-baseline-miles`} className="block text-xs font-medium text-slate-700 dark:text-slate-300">
                                                Daily mi/day
                                            </label>
                                            <input
                                                id={`${fieldId}-baseline-miles`}
                                                type="number"
                                                min={0}
                                                max={500}
                                                step={1}
                                                value={dailyBaselineMiles}
                                                onChange={e => setDailyBaselineMiles(e.target.value)}
                                                className="mt-1 w-full rounded-lg border border-slate-300 bg-white px-2.5 py-2 text-sm text-slate-900 dark:border-slate-700 dark:bg-slate-950 dark:text-slate-100"
                                            />
                                        </div>
                                    </div>

                                    <div>
                                        <label htmlFor={`${fieldId}-tags`} className="block text-xs font-medium text-slate-700 dark:text-slate-300">
                                            Calendar #tags
                                        </label>
                                        <input
                                            id={`${fieldId}-tags`}
                                            type="text"
                                            placeholder="#ioniq5, #commute"
                                            value={calendarTagsInput}
                                            onChange={e => setCalendarTagsInput(e.target.value)}
                                            className="mt-1 w-full rounded-lg border border-slate-300 bg-white px-3 py-2 text-sm text-slate-900 dark:border-slate-700 dark:bg-slate-950 dark:text-slate-100"
                                        />
                                    </div>

                                    <label className="flex items-center gap-2 text-xs text-slate-700 dark:text-slate-300">
                                        <input
                                            tabIndex={0}
                                            type="checkbox"
                                            checked={isDefaultCalendarCar}
                                            onChange={e => setIsDefaultCalendarCar(e.target.checked)}
                                            className="h-4 w-4 rounded border-slate-300 accent-blue-600"
                                        />
                                        Default car for untagged calendar events
                                    </label>
                                </div>
                            </div>
                        ) : (
                            <div className="space-y-3">
                                {mode.kind === 'custom' ? (
                                    <div>
                                        <span id={`${fieldId}-size`} className="block text-xs font-medium text-slate-700 dark:text-slate-300">
                                            Job size
                                        </span>
                                        <div role="group" aria-labelledby={`${fieldId}-size`} className="mt-1.5 flex flex-wrap gap-2">
                                            {JOB_SIZE_PRESETS.map(preset => (
                                                <Button
                                                    key={preset.size}
                                                    type="button"
                                                    size="sm"
                                                    variant={size === preset.size ? 'primary' : 'outline'}
                                                    aria-pressed={size === preset.size}
                                                    onClick={() => {
                                                        setSize(preset.size);
                                                        setEnergyKwh(String(preset.defaultEnergyKwh));
                                                        setDurationHours(String(preset.defaultDurationHours));
                                                    }}
                                                >
                                                    {preset.title}
                                                </Button>
                                            ))}
                                            <Button
                                                type="button"
                                                size="sm"
                                                variant={size === null ? 'primary' : 'outline'}
                                                aria-pressed={size === null}
                                                onClick={() => setSize(null)}
                                            >
                                                Exact
                                            </Button>
                                        </div>
                                    </div>
                                ) : null}

                                <div className="grid grid-cols-2 gap-3">
                                    <div>
                                        <label htmlFor={`${fieldId}-energy`} className="block text-xs font-medium text-slate-700 dark:text-slate-300">
                                            Energy (kWh)
                                        </label>
                                        <input
                                            id={`${fieldId}-energy`}
                                            type="number"
                                            required
                                            min={0.1}
                                            step="any"
                                            value={energyKwh}
                                            onChange={e => setEnergyKwh(e.target.value)}
                                            className="mt-1 w-full rounded-lg border border-slate-300 bg-white px-3 py-2 text-sm text-slate-900 dark:border-slate-700 dark:bg-slate-950 dark:text-slate-100"
                                        />
                                    </div>
                                    <div>
                                        <label htmlFor={`${fieldId}-duration`} className="block text-xs font-medium text-slate-700 dark:text-slate-300">
                                            Duration (hours)
                                        </label>
                                        <input
                                            id={`${fieldId}-duration`}
                                            type="number"
                                            required
                                            min={0.1}
                                            step="any"
                                            value={durationHours}
                                            onChange={e => setDurationHours(e.target.value)}
                                            className="mt-1 w-full rounded-lg border border-slate-300 bg-white px-3 py-2 text-sm text-slate-900 dark:border-slate-700 dark:bg-slate-950 dark:text-slate-100"
                                        />
                                    </div>
                                </div>
                            </div>
                        )}

                        <div className="flex items-center justify-between pt-2">
                            <Button
                                type="button"
                                variant="secondary"
                                onClick={() => setMode({ view: 'list' })}
                                disabled={saving}
                            >
                                Back
                            </Button>
                            <Button type="submit" disabled={saving}>
                                {saving ? 'Saving…' : 'Save Job'}
                            </Button>
                        </div>
                    </form>
                )}
            </div>
        </Dialog>
    );
}
