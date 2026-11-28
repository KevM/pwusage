'use client';

import type { KeyboardEvent } from 'react';
import { SectionCard } from '@/components/ui/SectionCard';
import type { BetterJobHint, SmartShiftChoiceID, SmartShiftVerdict } from '@/lib/smart-shift-presentation';

interface SmartShiftVerdictCardProps {
    verdict: SmartShiftVerdict;
    selectedChoice: SmartShiftChoiceID;
    onSelectChoice: (choice: SmartShiftChoiceID) => void;
    onSelectBetterJob?: (jobId: string) => void;
    betterJobHint?: BetterJobHint | null;
}

export function SmartShiftVerdictCard({
    verdict,
    selectedChoice,
    onSelectChoice,
    onSelectBetterJob,
    betterJobHint,
}: SmartShiftVerdictCardProps) {
    const handleKeyDown = (event: KeyboardEvent<HTMLButtonElement>, index: number) => {
        if (verdict.choices.length <= 1) return;
        if (event.key === 'ArrowRight' || event.key === 'ArrowDown') {
            event.preventDefault();
            const next = verdict.choices[(index + 1) % verdict.choices.length];
            onSelectChoice(next.id);
        } else if (event.key === 'ArrowLeft' || event.key === 'ArrowUp') {
            event.preventDefault();
            const prev = verdict.choices[(index - 1 + verdict.choices.length) % verdict.choices.length];
            onSelectChoice(prev.id);
        }
    };

    return (
        <SectionCard>
            <div className="space-y-4">
                <div>
                    <h2 className="text-xl font-semibold tracking-tight text-slate-900 dark:text-slate-100">
                        {verdict.title}
                    </h2>
                    <p
                        className={`mt-1 text-sm font-medium ${
                            verdict.claimsSaving
                                ? 'text-emerald-700 dark:text-emerald-400'
                                : 'text-slate-600 dark:text-slate-300'
                        }`}
                    >
                        {verdict.subtitle}
                    </p>
                </div>

                <div
                    role="radiogroup"
                    aria-label="Start time options"
                    className={`grid gap-3 ${verdict.choices.length > 1 ? 'grid-cols-1 sm:grid-cols-2' : 'grid-cols-1'}`}
                >
                    {verdict.choices.map((choice, index) => {
                        const checked = selectedChoice === choice.id;
                        return (
                            <button
                                key={choice.id}
                                type="button"
                                role="radio"
                                aria-checked={checked}
                                tabIndex={checked ? 0 : -1}
                                onClick={() => onSelectChoice(choice.id)}
                                onKeyDown={e => handleKeyDown(e, index)}
                                className={`flex flex-col items-start rounded-xl border p-3.5 text-left transition-colors motion-reduce:transition-none ${
                                    checked
                                        ? 'border-blue-600 bg-blue-50/70 ring-1 ring-blue-600 dark:border-blue-400 dark:bg-blue-950/40 dark:ring-blue-400'
                                        : 'border-slate-200 bg-white hover:bg-slate-50 dark:border-slate-800 dark:bg-slate-900 dark:hover:bg-slate-800/70'
                                }`}
                            >
                                <div className="flex w-full items-baseline justify-between gap-2">
                                    <span className="text-sm font-semibold text-slate-900 dark:text-slate-100">
                                        {choice.label}
                                    </span>
                                    <span className="text-lg font-bold tabular-nums text-slate-900 dark:text-slate-100">
                                        {choice.price}
                                    </span>
                                </div>
                                {choice.caption ? (
                                    <span className="mt-1 text-xs text-slate-500 dark:text-slate-400">
                                        {choice.caption}
                                    </span>
                                ) : null}
                            </button>
                        );
                    })}
                </div>

                {betterJobHint && onSelectBetterJob ? (
                    <div className="flex items-center justify-between gap-2 rounded-lg border border-emerald-200 bg-emerald-50/70 px-3 py-2 text-xs text-emerald-900 dark:border-emerald-900/60 dark:bg-emerald-950/30 dark:text-emerald-200">
                        <span>{betterJobHint.text}</span>
                        <button tabIndex={0}
                            type="button"
                            onClick={() => onSelectBetterJob(betterJobHint.id)}
                            className="shrink-0 font-semibold underline hover:no-underline"
                        >
                            Switch
                        </button>
                    </div>
                ) : null}
            </div>
        </SectionCard>
    );
}
