'use client';

import { useEffect, useState } from 'react';
import { Button } from '@/components/ui/Button';
import { SectionCard } from '@/components/ui/SectionCard';
import type { SolarAnalysisSnapshot } from '@/lib/solar-analysis-contract';
import { SavingsResults } from './SavingsResults';

type SnapshotState = { status: 'loading' | 'error' } | {
    status: 'loaded';
    snapshot: SolarAnalysisSnapshot | null;
};

export function SolarAnalysisPanels({ siteId, timeZone, surface }: {
    siteId: string;
    timeZone: string;
    surface: 'bill' | 'solar';
}) {
    const [state, setState] = useState<SnapshotState>({ status: 'loading' });
    const [attempt, setAttempt] = useState(0);

    useEffect(() => {
        const controller = new AbortController();
        void fetch(`/api/site/${encodeURIComponent(siteId)}/solar-analysis`, { signal: controller.signal })
            .then(async response => {
                if (!response.ok) throw new Error('Snapshot request failed');
                return await response.json() as { snapshot: SolarAnalysisSnapshot | null };
            })
            .then(({ snapshot }) => {
                if (!controller.signal.aborted) setState({ status: 'loaded', snapshot });
            })
            .catch(() => {
                if (!controller.signal.aborted) setState({ status: 'error' });
            });
        return () => controller.abort();
    }, [siteId, attempt]);

    const reload = () => {
        setState({ status: 'loading' });
        setAttempt(value => value + 1);
    };

    if (state.status !== 'loaded' || !state.snapshot) {
        const message = state.status === 'loading' ? 'Loading results…' : state.status === 'error'
            ? 'Results are temporarily unavailable.' : 'Your first results are being prepared.';
        return (
            <SectionCard title={surface === 'solar' ? 'Solar analysis' : 'Savings'}>
                <p role="status">{message}</p>
                {state.status !== 'loading' && <Button size="sm" variant="outline" className="mt-3" onClick={reload}>
                    Check again
                </Button>}
            </SectionCard>
        );
    }

    const snapshot = state.snapshot;
    const updated = new Intl.DateTimeFormat(undefined, {
        timeZone, dateStyle: 'medium', timeStyle: 'short',
    }).format(new Date(snapshot.computedAt));

    return (
        <div className="space-y-4">
            {surface === 'solar' && <PanelHealth snapshot={snapshot} />}
            <SavingsResults snapshot={snapshot} timeZone={timeZone} surface={surface} />
            <p className="text-sm text-slate-700 dark:text-slate-300">
                Updated <time dateTime={snapshot.computedAt}>{updated}</time>
                {snapshot.historyFrom && snapshot.historyThrough && <> · History {snapshot.historyFrom} to {snapshot.historyThrough}</>}
            </p>
        </div>
    );
}

function PanelHealth({ snapshot }: { snapshot: SolarAnalysisSnapshot }) {
    const health = snapshot.solarHealth;
    const percent = new Intl.NumberFormat(undefined, { style: 'percent', maximumFractionDigits: 1 });
    const missing = {
        no_location: 'Set your home location to see Panel Health.',
        no_layout: 'Add your panel layout or wait for layout detection.',
        no_history: 'Panel Health needs solar production history.',
    };
    const findings = health?.findings.filter(finding => finding.meetsMinimumEvidence) ?? [];

    return (
        <SectionCard title="Panel Health" bodyClassName="space-y-4">
            {!health ? <p>{snapshot.solarHealthUnavailable
                ? missing[snapshot.solarHealthUnavailable] : 'Panel Health is unavailable.'}</p> : <>
                {health.score ? (
                    <div>
                        <p className="text-3xl font-semibold tabular-nums">{percent.format(health.score.scoreVsNew)}</p>
                        <p>{health.score.isProvisional ? 'First estimate' : 'Compared with your system when new'}
                            {' · '}{health.score.comparedMonths} months compared
                        </p>
                    </div>
                ) : <p>{health.source === 'detected'
                    ? 'Add your panel layout to see a score against your system when new.'
                    : 'More clear-day history is needed for a score.'}</p>}
                {snapshot.weatherComplete === false && <p>Historical weather coverage is incomplete.</p>}
                {snapshot.weatherFrom && snapshot.weatherThrough && (
                    <p className="text-sm">Weather {snapshot.weatherFrom} to {snapshot.weatherThrough}</p>
                )}
                {findings.length > 0 && (
                    <ul className="space-y-3">
                        {findings.map(finding => <li key={finding.id}>
                            <h3 className="font-semibold">{finding.title}</h3>
                            <p>{finding.detail}</p>
                        </li>)}
                    </ul>
                )}
                <section>
                    <h3 className="font-semibold">Yearly trend</h3>
                    {health.trend.years.length ? <>
                        <p className="text-sm">Output compared with the modeled reference</p>
                        <dl className="mt-2 divide-y divide-slate-200 dark:divide-slate-700">
                            {health.trend.years.map(year => <div key={year.year} className="flex justify-between gap-4 py-2">
                                <dt>{year.year}</dt>
                                <dd>{percent.format(year.factor)} · {year.clearDays} clear days</dd>
                            </div>)}
                        </dl>
                        {health.trend.agingConfidence && health.trend.agingPercentPerYear !== undefined && (
                            <p>Estimated yearly output change {percent.format(health.trend.agingPercentPerYear / 100)}</p>
                        )}
                    </> : <p>More clear-day history is needed to show a trend.</p>}
                </section>
            </>}
        </SectionCard>
    );
}
