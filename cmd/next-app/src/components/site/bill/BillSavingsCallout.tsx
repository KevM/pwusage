'use client';

import Link from 'next/link';
import { useState } from 'react';
import { Button } from '@/components/ui/Button';
import { SectionCard } from '@/components/ui/SectionCard';
import type { BillSavingsPresentation } from '@/lib/bill-outlook-presentation';

interface BillSavingsCalloutProps {
    savings: BillSavingsPresentation;
}

export function BillSavingsCallout({ savings }: BillSavingsCalloutProps) {
    const [expanded, setExpanded] = useState(false);

    return (
        <SectionCard density="compact">
            <div className="space-y-3">
                <button tabIndex={0}
                    type="button"
                    aria-expanded={expanded}
                    onClick={() => setExpanded((prev) => !prev)}
                    className="flex w-full items-center justify-between gap-3 text-left"
                >
                    <span className="text-sm font-semibold text-slate-900 dark:text-slate-100">
                        {savings.rowHeadline}
                    </span>
                    <span className="text-xs font-medium text-slate-500 dark:text-slate-400">
                        {expanded ? 'Hide details' : 'Details'}
                    </span>
                </button>

                {expanded ? (
                    <div className="space-y-3 border-t border-slate-200 pt-3 dark:border-slate-800">
                        <p className="text-sm font-medium text-slate-900 dark:text-slate-100">
                            {savings.expandedHeadline}
                        </p>
                        <p className="text-sm text-slate-600 dark:text-slate-300">
                            {savings.flowCopy}
                        </p>
                        <div className="flex flex-wrap items-center gap-3">
                            <Link tabIndex={0} href={savings.ctaHref}>
                                <Button size="sm" renderAs="span">
                                    {savings.ctaLabel}
                                </Button>
                            </Link>
                            <span className="text-xs text-slate-500 dark:text-slate-400">
                                {savings.ctaCaption}
                            </span>
                        </div>
                    </div>
                ) : null}
            </div>
        </SectionCard>
    );
}
