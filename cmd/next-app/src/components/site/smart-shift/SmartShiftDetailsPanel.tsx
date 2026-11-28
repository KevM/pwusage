'use client';

import { useState } from 'react';
import { SectionCard } from '@/components/ui/SectionCard';
import {
    SMART_SHIFT_COPY,
    type SmartShiftChoiceID,
    type SmartShiftVerdict,
} from '@/lib/smart-shift-presentation';

interface SmartShiftDetailsPanelProps {
    verdict: SmartShiftVerdict;
    selectedChoice: SmartShiftChoiceID;
    energyDataThrough: string | null;
    timeZone: string;
}

function formatTimestamp(iso: string | null, timeZone: string): string {
    if (!iso) return 'Unavailable';
    const ms = Date.parse(iso);
    if (!Number.isFinite(ms)) return 'Unavailable';
    return new Intl.DateTimeFormat('en-US', {
        timeZone,
        dateStyle: 'medium',
        timeStyle: 'short',
    }).format(new Date(ms));
}

export function SmartShiftDetailsPanel({
    verdict,
    selectedChoice,
    energyDataThrough,
    timeZone,
}: SmartShiftDetailsPanelProps) {
    const [open, setOpen] = useState(false);

    const orderedBreakdowns =
        selectedChoice === 'now' && verdict.costBreakdowns.length > 1
            ? [...verdict.costBreakdowns].reverse()
            : verdict.costBreakdowns;

    return (
        <SectionCard density="compact">
            <button tabIndex={0}
                type="button"
                aria-expanded={open}
                onClick={() => setOpen(prev => !prev)}
                className="flex w-full items-center justify-between gap-3 text-left"
            >
                <span className="text-sm font-semibold text-slate-900 dark:text-slate-100">
                    {SMART_SHIFT_COPY.detailsTitle}
                </span>
                <span className="text-xs font-medium text-slate-500 dark:text-slate-400">
                    {open ? 'Hide' : 'Show'}
                </span>
            </button>

            {open ? (
                <div className="mt-4 space-y-5 border-t border-slate-200 pt-4 text-sm dark:border-slate-800">
                    {verdict.why ? (
                        <p className="text-slate-700 dark:text-slate-300">{verdict.why}</p>
                    ) : null}

                    {verdict.ruledOutNote ? (
                        <div className="rounded-lg border border-amber-200 bg-amber-50/70 p-3 text-xs text-amber-900 dark:border-amber-900/60 dark:bg-amber-950/30 dark:text-amber-200">
                            {verdict.ruledOutNote}
                        </div>
                    ) : null}

                    <div className="grid grid-cols-1 gap-4 md:grid-cols-2">
                        {orderedBreakdowns.map(breakdown => (
                            <div
                                key={breakdown.title}
                                className="rounded-xl border border-slate-200 p-3.5 dark:border-slate-800"
                            >
                                <div className="flex items-baseline justify-between gap-2 border-b border-slate-100 pb-2 dark:border-slate-800">
                                    <span className="font-semibold text-slate-900 dark:text-slate-100">
                                        {breakdown.title}
                                    </span>
                                    <span className="font-bold tabular-nums text-slate-900 dark:text-slate-100">
                                        {breakdown.total}
                                    </span>
                                </div>
                                <ul className="mt-2.5 space-y-1.5 text-xs">
                                    {breakdown.lines.map((line, idx) => (
                                        <li
                                            key={`${line.period}-${idx}`}
                                            className="flex items-baseline justify-between gap-2 text-slate-600 dark:text-slate-300"
                                        >
                                            <span>
                                                <strong className="font-medium text-slate-800 dark:text-slate-200">
                                                    {line.period}
                                                </strong>{' '}
                                                · {line.detail}
                                            </span>
                                            <span className="shrink-0 tabular-nums font-medium text-slate-900 dark:text-slate-100">
                                                {line.amount}
                                            </span>
                                        </li>
                                    ))}
                                </ul>
                                {breakdown.notes.length > 0 ? (
                                    <div className="mt-2.5 space-y-1 border-t border-slate-100 pt-2 text-[11px] text-slate-500 dark:border-slate-800 dark:text-slate-400">
                                        {breakdown.notes.map(note => (
                                            <p key={note}>{note}</p>
                                        ))}
                                    </div>
                                ) : null}
                            </div>
                        ))}
                    </div>

                    {verdict.periodRows.length > 0 ? (
                        <div className="overflow-x-auto">
                            <table className="w-full text-left text-xs">
                                <thead>
                                    <tr className="border-b border-slate-200 text-slate-500 dark:border-slate-800 dark:text-slate-400">
                                        <th className="py-2 pr-3 font-medium">Rate period</th>
                                        <th className="py-2 pr-3 font-medium">Buy rate</th>
                                        <th className="py-2 pr-3 font-medium">Credit rate</th>
                                        <th className="py-2 font-medium">Current bank</th>
                                    </tr>
                                </thead>
                                <tbody className="divide-y divide-slate-100 dark:divide-slate-800">
                                    {verdict.periodRows.map(row => (
                                        <tr key={row.name}>
                                            <td className="py-2 pr-3 font-medium text-slate-900 dark:text-slate-100">
                                                {row.name}
                                            </td>
                                            <td className="py-2 pr-3 tabular-nums text-slate-600 dark:text-slate-300">
                                                {row.buy}
                                            </td>
                                            <td className="py-2 pr-3 tabular-nums text-slate-600 dark:text-slate-300">
                                                {row.sell}
                                            </td>
                                            <td className="py-2 tabular-nums text-slate-600 dark:text-slate-300">
                                                {row.balance}
                                            </td>
                                        </tr>
                                    ))}
                                </tbody>
                            </table>
                        </div>
                    ) : null}

                    <div className="space-y-1 text-xs text-slate-500 dark:text-slate-400">
                        <p>Energy usage through {formatTimestamp(energyDataThrough, timeZone)}</p>
                        {verdict.assumptions.map(assumption => (
                            <p key={assumption}>{assumption}</p>
                        ))}
                    </div>
                </div>
            ) : null}
        </SectionCard>
    );
}
