'use client';

import {
    Bar,
    ComposedChart,
    ReferenceLine,
    ResponsiveContainer,
    XAxis,
    YAxis,
} from 'recharts';
import { SectionCard } from '@/components/ui/SectionCard';
import {
    computeSmartShiftBarGeometry,
    SMART_SHIFT_COPY,
    type SmartShiftBar,
    type SmartShiftChoiceID,
    type SmartShiftSlot,
    type SmartShiftVerdict,
} from '@/lib/smart-shift-presentation';

interface SmartShiftBankChartProps {
    verdict: SmartShiftVerdict;
    selectedChoice: SmartShiftChoiceID;
    tappedPeriodKey: string | null;
    usesSolar: boolean;
    solarAttribution: { label: string; url: string } | null;
    onSelectBar: (periodKey: string) => void;
    onSelectSlot: () => void;
}

interface ChartDatum {
    periodKey: string;
    name: string;
    rate: string;
    baselinePosition: number;
    totalPosition: number;
    runKwh: number;
    bar: SmartShiftBar;
}

interface CustomBarShapeProps {
    x?: number;
    y?: number;
    width?: number;
    height?: number;
    payload?: ChartDatum;
    geometry: ReturnType<typeof computeSmartShiftBarGeometry>;
    selectedChoice: SmartShiftChoiceID;
    slot: SmartShiftSlot | null;
    tappedPeriodKey: string | null;
    onSelectBar: (periodKey: string) => void;
    onSelectSlot: () => void;
}

function TornBarShape({
    x = 0,
    width = 0,
    payload,
    geometry,
    selectedChoice,
    slot,
    tappedPeriodKey,
    onSelectBar,
    onSelectSlot,
}: CustomBarShapeProps) {
    if (!payload) return null;
    const bar = payload.bar;
    const geom = geometry.bars[bar.periodKey];
    if (!geom) return null;

    const barWidth = Math.min(84, Math.max(24, width));
    const barX = x + (width - barWidth) / 2;
    const state = selectedChoice === 'now' ? bar.now : bar.recommended;
    const isTapped = tappedPeriodKey === bar.periodKey;
    const showSlot = selectedChoice === 'now' && geom.slotRange !== null && slot?.periodKey === bar.periodKey;

    const [baseTop, baseBottom] = geom.baseRange;
    const [blockTop, blockBottom] = geom.blockRange;

    const cutSlant = 12;
    const baseHeight = Math.max(0, baseBottom - baseTop);
    const blockHeight = state.runKwh > 0 ? Math.max(3, blockBottom - blockTop) : 0;

    return (
        <g
            className="cursor-pointer"
            onClick={() => onSelectBar(bar.periodKey)}
        >
            {/* Stump on zero line for torn bars */}
            {geom.stumpRange ? (
                <path
                    d={
                        bar.baselinePosition > 0
                            ? `M ${barX} ${geom.stumpRange[1]} L ${barX} ${geom.stumpRange[0] + cutSlant} L ${barX + barWidth} ${geom.stumpRange[0]} L ${barX + barWidth} ${geom.stumpRange[1]} Z`
                            : `M ${barX} ${geom.stumpRange[0]} L ${barX + barWidth} ${geom.stumpRange[0]} L ${barX + barWidth} ${geom.stumpRange[1] - cutSlant} L ${barX} ${geom.stumpRange[1]} Z`
                    }
                    className="fill-slate-200 dark:fill-slate-700"
                />
            ) : null}

            {/* Baseline bank bar */}
            {baseHeight > 0 ? (
                <rect
                    x={barX}
                    y={baseTop}
                    width={barWidth}
                    height={baseHeight}
                    rx={4}
                    className={
                        isTapped
                            ? 'fill-slate-300 stroke-blue-500 stroke-2 dark:fill-slate-600'
                            : 'fill-slate-200 dark:fill-slate-700'
                    }
                />
            ) : null}

            {/* Run block */}
            {blockHeight > 0 ? (
                <g>
                    <rect
                        x={barX}
                        y={blockTop}
                        width={barWidth}
                        height={blockHeight}
                        rx={4}
                        className={
                            state.badge === 'priciest'
                                ? 'fill-amber-500 dark:fill-amber-400'
                                : 'fill-blue-600 dark:fill-blue-500'
                        }
                    />
                    {state.runLabel && blockHeight >= 20 ? (
                        <text
                            x={barX + barWidth / 2}
                            y={blockTop + blockHeight / 2 + 4}
                            textAnchor="middle"
                            className="fill-white text-[11px] font-semibold tabular-nums"
                        >
                            {state.runLabel}
                        </text>
                    ) : null}
                </g>
            ) : null}

            {/* Clickable Save $X slot when viewing Now */}
            {showSlot && geom.slotRange && slot ? (
                <g
                    className="cursor-pointer"
                    onClick={e => {
                        e.stopPropagation();
                        onSelectSlot();
                    }}
                >
                    <rect
                        x={barX}
                        y={geom.slotRange[0]}
                        width={barWidth}
                        height={Math.max(22, geom.slotRange[1] - geom.slotRange[0])}
                        rx={4}
                        className="fill-emerald-500/15 stroke-emerald-600 dark:fill-emerald-400/15 dark:stroke-emerald-400"
                        strokeDasharray="4 3"
                        strokeWidth={1.5}
                    />
                    <text
                        x={barX + barWidth / 2}
                        y={(geom.slotRange[0] + geom.slotRange[1]) / 2 + 4}
                        textAnchor="middle"
                        className="fill-emerald-700 text-[11px] font-semibold tabular-nums dark:fill-emerald-300"
                    >
                        {slot.label}
                    </text>
                </g>
            ) : null}

            {/* Total label above bar */}
            <text
                x={barX + barWidth / 2}
                y={Math.max(12, geom.totalLabelY)}
                textAnchor="middle"
                className="fill-slate-600 text-[11px] font-medium tabular-nums dark:fill-slate-300"
            >
                {state.total}
            </text>
        </g>
    );
}

export function SmartShiftBankChart({
    verdict,
    selectedChoice,
    tappedPeriodKey,
    usesSolar,
    solarAttribution,
    onSelectBar,
    onSelectSlot,
}: SmartShiftBankChartProps) {
    const plotHeight = 220;
    const geometry = computeSmartShiftBarGeometry(
        verdict.rateBars,
        verdict.slot,
        plotHeight,
        selectedChoice,
    );

    const data: ChartDatum[] = verdict.rateBars.map(bar => {
        const state = selectedChoice === 'now' ? bar.now : bar.recommended;
        return {
            periodKey: bar.periodKey,
            name: bar.name,
            rate: bar.rate,
            baselinePosition: bar.baselinePosition,
            totalPosition: state.totalPosition,
            runKwh: state.runKwh,
            bar,
        };
    });

    const minVal = Math.min(0, ...data.map(d => Math.min(d.baselinePosition, d.totalPosition)));
    const maxVal = Math.max(0, ...data.map(d => Math.max(d.baselinePosition, d.totalPosition)));
    const domainPad = Math.max(2, (maxVal - minVal) * 0.15);

    const tappedBar = tappedPeriodKey
        ? verdict.rateBars.find(b => b.periodKey === tappedPeriodKey) ?? null
        : null;
    const tappedExplanation = tappedBar
        ? (selectedChoice === 'now' ? tappedBar.now : tappedBar.recommended).explanation
        : SMART_SHIFT_COPY.barHint;

    return (
        <SectionCard>
            <div className="space-y-4">
                <div className="flex flex-wrap items-baseline justify-between gap-2">
                    <div>
                        <h3 className="text-base font-semibold text-slate-900 dark:text-slate-100">
                            {verdict.chartTitle}
                        </h3>
                        <p className="text-xs text-slate-500 dark:text-slate-400">{verdict.chartSubtitle}</p>
                    </div>
                    {verdict.slot && selectedChoice === 'now' ? (
                        <button
                            type="button"
                            onClick={onSelectSlot}
                            aria-label={verdict.slot.accessibilityLabel}
                            className="rounded-full border border-emerald-500/50 bg-emerald-50 px-2.5 py-1 text-xs font-semibold text-emerald-700 transition-colors hover:bg-emerald-100 motion-reduce:transition-none dark:bg-emerald-950/40 dark:text-emerald-300"
                        >
                            {verdict.slot.label}
                        </button>
                    ) : null}
                </div>

                <div className="h-[240px] w-full">
                    <ResponsiveContainer width="100%" height="100%">
                        <ComposedChart data={data} margin={{ top: 20, right: 12, bottom: 8, left: 12 }}>
                            <XAxis
                                dataKey="name"
                                axisLine={false}
                                tickLine={false}
                                tick={{ fontSize: 12, fill: 'currentColor' }}
                            />
                            <YAxis hide domain={[minVal - domainPad, maxVal + domainPad]} />
                            <ReferenceLine
                                y={0}
                                stroke="currentColor"
                                strokeOpacity={0.35}
                                strokeDasharray="3 3"
                                label={{
                                    value: 'Net zero',
                                    position: 'insideTopLeft',
                                    fontSize: 11,
                                    fill: 'currentColor',
                                }}
                            />
                            <Bar
                                dataKey="totalPosition"
                                isAnimationActive={false}
                                shape={(shapeProps: unknown) => {
                                    const typed = shapeProps as CustomBarShapeProps;
                                    return (
                                        <TornBarShape
                                            {...typed}
                                            geometry={geometry}
                                            selectedChoice={selectedChoice}
                                            slot={verdict.slot}
                                            tappedPeriodKey={tappedPeriodKey}
                                            onSelectBar={onSelectBar}
                                            onSelectSlot={onSelectSlot}
                                        />
                                    );
                                }}
                            />
                        </ComposedChart>
                    </ResponsiveContainer>
                </div>

                {/* Keyboard-focusable period buttons */}
                <div className="grid grid-cols-1 gap-2 sm:grid-cols-2 lg:grid-cols-3">
                    {verdict.rateBars.map(bar => {
                        const state = selectedChoice === 'now' ? bar.now : bar.recommended;
                        const active = tappedPeriodKey === bar.periodKey;
                        return (
                            <button
                                key={bar.periodKey}
                                type="button"
                                aria-pressed={active}
                                onClick={() => onSelectBar(bar.periodKey)}
                                className={`flex items-center justify-between rounded-lg border px-3 py-2 text-left text-xs transition-colors motion-reduce:transition-none ${
                                    active
                                        ? 'border-blue-500 bg-blue-50/60 dark:border-blue-400 dark:bg-blue-950/30'
                                        : 'border-slate-200 bg-white hover:bg-slate-50 dark:border-slate-800 dark:bg-slate-900 dark:hover:bg-slate-800/60'
                                }`}
                            >
                                <div>
                                    <div className="font-semibold text-slate-900 dark:text-slate-100">
                                        {bar.name}
                                    </div>
                                    <div className="tabular-nums text-slate-500 dark:text-slate-400">
                                        {bar.rate}
                                    </div>
                                </div>
                                <div className="text-right">
                                    <div className="font-medium tabular-nums text-slate-800 dark:text-slate-200">
                                        {state.total}
                                    </div>
                                    {state.badgeLabel ? (
                                        <div
                                            className={`text-[11px] font-medium ${
                                                state.badge === 'cheapest'
                                                    ? 'text-emerald-700 dark:text-emerald-400'
                                                    : 'text-amber-700 dark:text-amber-400'
                                            }`}
                                        >
                                            {state.badgeLabel}
                                        </div>
                                    ) : null}
                                </div>
                            </button>
                        );
                    })}
                </div>

                <p
                    aria-live="polite"
                    className="rounded-lg bg-slate-50 px-3 py-2 text-xs text-slate-700 dark:bg-slate-900/70 dark:text-slate-300"
                >
                    {tappedExplanation}
                </p>

                {verdict.notes.length > 0 ? (
                    <ul className="space-y-1 text-xs text-slate-500 dark:text-slate-400">
                        {verdict.notes.map(note => (
                            <li key={note}>{note}</li>
                        ))}
                    </ul>
                ) : null}

                {usesSolar && solarAttribution ? (
                    <p className="text-xs text-slate-500 dark:text-slate-400">
                        <a
                            href={solarAttribution.url}
                            target="_blank"
                            rel="noreferrer"
                            className="underline hover:text-slate-700 dark:hover:text-slate-200"
                        >
                            {solarAttribution.label}
                        </a>
                    </p>
                ) : null}
            </div>
        </SectionCard>
    );
}
