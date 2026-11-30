import { SectionCard } from '@/components/ui/SectionCard';
import type { SolarAnalysisSnapshot } from '@/lib/solar-analysis-contract';

type Savings = NonNullable<SolarAnalysisSnapshot['savings']>;
type Payback = NonNullable<Savings['payback']>;
type Component = Payback['components'][number];

const unavailable = {
    no_history: 'Savings needs energy history.',
    no_rate_plan: 'Add your rate plan to see Savings.',
    no_fixed_comparison_plan: 'Add a fixed comparison plan to see Savings.',
    repricing: 'Savings will update after your energy history is repriced.',
};

const gapLabels = {
    noFixedRatePlan: 'Missing fixed comparison plan',
    noRatePlan: 'Missing rate plan',
    noData: 'Missing energy history',
};

function Coverage({ figures }: { figures: Savings['cycle'] }) {
    return <div className="space-y-1 text-sm">
        <p>{figures.daysWithData} of {figures.daysInPeriod} days counted</p>
        {figures.estimatedDays > 0 && <p>{figures.estimatedDays} days used estimated rates.</p>}
        {figures.coverageGaps.length > 0 && <ul>
            {figures.coverageGaps.map(gap => <li key={gap.cause}>
                {gapLabels[gap.cause]} · {gap.days} days
                {gap.ranges.length > 0 && <> ({gap.ranges.map(range =>
                    range.first === range.last ? range.first : `${range.first} to ${range.last}`).join(', ')})</>}
            </li>)}
        </ul>}
    </div>;
}

export function SavingsResults({ snapshot, surface, timeZone }: {
    snapshot: SolarAnalysisSnapshot;
    surface: 'bill' | 'solar';
    timeZone: string;
}) {
    const savings = snapshot.savings;
    const figures = surface === 'bill' ? savings?.cycle : savings?.lifetime;
    const costs = figures?.costs;
    const money = new Intl.NumberFormat(undefined, { style: 'currency', currency: snapshot.currency });
    const message = snapshot.savingsUnavailable ? unavailable[snapshot.savingsUnavailable] : 'Savings is unavailable.';
    const rows = costs ? [
        ['No Solar', costs.noSolarActual, costs.noSolar],
        ['Solar only', costs.solarAloneActual, costs.solarAlone],
        ['Solar + Powerwall', costs.recorded, costs.batteryFixed],
    ] as const : [];

    return <>
        <SectionCard title="Savings" description={surface === 'bill' ? 'Current billing cycle' : 'Lifetime'}
            bodyClassName="space-y-3">
            {figures && figures.daysWithData > 0 ? <div className="overflow-x-auto">
                <table className="w-full text-sm">
                    <caption className="text-left pb-2">Estimated energy costs by system and rate plan</caption>
                    <thead className="text-right">
                        <tr>
                            <th scope="col" className="text-left py-2 pr-2">System</th>
                            <th scope="col" className="px-2">Your rate plan</th>
                            <th scope="col" className="pl-2">Fixed comparison plan</th>
                        </tr>
                    </thead>
                    <tbody className="divide-y divide-slate-200 dark:divide-slate-700">
                        {rows.map(([label, actual, fixed]) => <tr key={label}>
                            <th scope="row" className="py-2 pr-2 text-left font-medium">{label}</th>
                            <td className="px-2 text-right tabular-nums">{money.format(actual)}</td>
                            <td className="pl-2 text-right tabular-nums">{money.format(fixed)}</td>
                        </tr>)}
                    </tbody>
                </table>
            </div> : <p>{figures ? 'There are no days covered by both rate plans in this period.' : message}</p>}
            {figures && <Coverage figures={figures} />}
        </SectionCard>
        {surface === 'solar' && savings && <PaybackResults payback={savings.payback} money={money} timeZone={timeZone} />}
    </>;
}

function breakEvenLabel(component: Component, month: Intl.DateTimeFormat) {
    const value = component.breakEven;
    if ('projected' in value) return `Estimated break-even ${month.format(value.projected.month * 1000)}`;
    if ('paidOff' in value) return `Paid back in ${month.format(value.paidOff.month * 1000)}`;
    if ('notWithinHorizon' in value) return 'Estimated break-even is beyond 30 years.';
    if ('needsFullYear' in value) return `A full year is needed for an estimate. ${value.needsFullYear.countedDays} days counted.`;
    return 'No net cost to pay back.';
}

function PaybackResults({ payback, money, timeZone }: {
    payback?: Payback;
    money: Intl.NumberFormat;
    timeZone: string;
}) {
    const month = new Intl.DateTimeFormat(undefined, { timeZone, month: 'long', year: 'numeric' });
    const percent = new Intl.NumberFormat(undefined, { style: 'percent', maximumFractionDigits: 1 });
    const rows = payback ? [
        ...payback.components.map(component => ({ label: component.component === 'solar' ? 'Solar' : 'Powerwall', component })),
        ...(payback.combined ? [{ label: 'Combined', component: payback.combined }] : []),
    ] : [];

    return <SectionCard title="Payback" bodyClassName="space-y-3">
        {!payback ? <p>Enter System Costs and install dates to see what your system has paid back.</p> : <>
            <dl className="divide-y divide-slate-200 dark:divide-slate-700">
                {rows.map(({ label, component }) => <div key={label} className="py-2">
                    <dt className="font-semibold">{label}</dt>
                    <dd>{money.format(component.paidToDate)} paid back of {money.format(component.netCost)}</dd>
                    <dd>{breakEvenLabel(component, month)}</dd>
                </div>)}
            </dl>
            <Coverage figures={payback.coverage} />
            {payback.unrecordedBeforeDay && <p>Energy history before {payback.unrecordedBeforeDay} is unavailable.</p>}
            <p className="text-sm">
                Assumes {percent.format(payback.assumptions.rateGrowth.annualRate)} yearly rate growth
                {payback.assumptions.rateGrowth.isMeasured ? ' based on rate history' : ' based on typical rates'}
                {' and '}{percent.format(payback.assumptions.solarDecline)} yearly solar output decline
                {payback.assumptions.solarDeclineMeasured ? ' based on Panel Health' : ' based on typical systems'}.
                {payback.assumptions.batteryFadePerYear !== undefined &&
                    <> Assumes {percent.format(payback.assumptions.batteryFadePerYear)} yearly Powerwall capacity loss.</>}
            </p>
        </>}
    </SectionCard>;
}
