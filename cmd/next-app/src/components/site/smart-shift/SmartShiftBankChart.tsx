'use client';

import { SectionCard } from '@/components/ui/SectionCard';
import {
    computeSmartShiftBarGeometry,
    SMART_SHIFT_COPY,
    type SmartShiftBar,
    type SmartShiftChoiceID,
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

const CUT_SLANT = 12;
const CUT_GAP = 6;
const STUMP_HEIGHT = 20;
const LABEL_BAND_HEIGHT = 40;
const SVG_WIDTH = 560;
const PLOT_LEFT = 62;
const PLOT_RIGHT = SVG_WIDTH - 12;
const PLOT_HEIGHT = 220;

function tornStumpPath(x: number, width: number, zeroY: number, isAboveZero: boolean): string {
    if (isAboveZero) {
        // Sits flush ON zeroY, rising upward; diagonal cut rises left-to-right.
        const leftTop = zeroY - STUMP_HEIGHT + CUT_SLANT;
        const rightTop = zeroY - STUMP_HEIGHT;
        return `M ${x} ${zeroY} L ${x} ${leftTop} L ${x + width} ${rightTop} L ${x + width} ${zeroY} Z`;
    }
    // Hangs flush FROM zeroY, extending downward; diagonal cut rises left-to-right.
    const leftBottom = zeroY + STUMP_HEIGHT;
    const rightBottom = zeroY + STUMP_HEIGHT - CUT_SLANT;
    return `M ${x} ${zeroY} L ${x + width} ${zeroY} L ${x + width} ${rightBottom} L ${x} ${leftBottom} Z`;
}

function tornBaseStubPath(
    x: number,
    width: number,
    zeroY: number,
    baseRange: [number, number],
    isAboveZero: boolean,
): string {
    const [baseTop, baseBottom] = baseRange;
    if (isAboveZero) {
        // Parallel diagonal bottom edge separated from stump by CUT_GAP; flat top at baseTop.
        const leftBottom = zeroY - STUMP_HEIGHT + CUT_SLANT - CUT_GAP;
        const rightBottom = zeroY - STUMP_HEIGHT - CUT_GAP;
        return `M ${x} ${baseTop} L ${x + width} ${baseTop} L ${x + width} ${rightBottom} L ${x} ${leftBottom} Z`;
    }
    // Parallel diagonal top edge separated from stump by CUT_GAP; flat bottom at baseBottom.
    const leftTop = zeroY + STUMP_HEIGHT + CUT_GAP;
    const rightTop = zeroY + STUMP_HEIGHT - CUT_SLANT + CUT_GAP;
    return `M ${x} ${leftTop} L ${x + width} ${rightTop} L ${x + width} ${baseBottom} L ${x} ${baseBottom} Z`;
}

function barColumnLayout(count: number, left: number, right: number): {
    barWidth: number;
    columnWidth: number;
    centerOf: (index: number) => number;
} {
    const safeCount = Math.max(1, count);
    const spanWidth = Math.max(1, right - left);
    const columnWidth = spanWidth / safeCount;
    const barWidth = Math.max(44, Math.min(104, columnWidth * 0.56));
    return {
        barWidth,
        columnWidth,
        centerOf: (index: number) => left + columnWidth * index + columnWidth / 2,
    };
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
    const geometry = computeSmartShiftBarGeometry(
        verdict.rateBars,
        verdict.slot,
        PLOT_HEIGHT,
        selectedChoice,
    );

    const bars = verdict.rateBars;
    const { barWidth, centerOf } = barColumnLayout(bars.length, PLOT_LEFT, PLOT_RIGHT);

    const lowestPlotY = bars.reduce((maxY, bar) => {
        const g = geometry.bars[bar.periodKey];
        if (!g) return maxY;
        const stumpBottom = g.stumpRange ? g.stumpRange[1] : geometry.zeroY;
        return Math.max(maxY, geometry.zeroY, g.baseRange[1], g.blockRange[1], stumpBottom);
    }, geometry.zeroY);

    const nameLabelY = lowestPlotY + 20;
    const svgHeight = Math.ceil(Math.max(geometry.height, lowestPlotY) + LABEL_BAND_HEIGHT);

    const isOnlyNow = verdict.isNow && verdict.choices.length <= 1;
    const defaultBar: SmartShiftBar | null =
        isOnlyNow && bars.length > 0
            ? bars.reduce((best, bar) => (bar.now.runKwh > best.now.runKwh ? bar : best), bars[0])
            : null;
    const activeBar: SmartShiftBar | null = tappedPeriodKey
        ? bars.find(b => b.periodKey === tappedPeriodKey) ?? defaultBar
        : defaultBar;
    const tappedExplanation = activeBar
        ? (selectedChoice === 'now' ? activeBar.now : activeBar.recommended).explanation
        : isOnlyNow
          ? null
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
                        <button tabIndex={0}
                            type="button"
                            onClick={onSelectSlot}
                            aria-label={verdict.slot.accessibilityLabel}
                            className="rounded-full border border-emerald-500/50 bg-emerald-50 px-2.5 py-1 text-xs font-semibold text-emerald-700 transition-colors hover:bg-emerald-100 motion-reduce:transition-none dark:bg-emerald-950/40 dark:text-emerald-300"
                        >
                            {verdict.slot.label}
                        </button>
                    ) : null}
                </div>

                <div className="w-full overflow-x-auto">
                    <svg
                        viewBox={`0 0 ${SVG_WIDTH} ${svgHeight}`}
                        role="img"
                        aria-label={`${verdict.chartTitle}. ${verdict.chartSubtitle}`}
                        className="mx-auto block h-auto w-full max-w-[640px] select-none"
                    >
                        {/* Net zero dashed reference line at exact geometry.zeroY */}
                        <text
                            x={PLOT_LEFT - 8}
                            y={geometry.zeroY + 4}
                            textAnchor="end"
                            className="fill-slate-500 text-[11px] font-medium dark:fill-slate-400"
                        >
                            Net zero
                        </text>
                        <line
                            x1={PLOT_LEFT}
                            x2={PLOT_RIGHT}
                            y1={geometry.zeroY}
                            y2={geometry.zeroY}
                            stroke="currentColor"
                            strokeOpacity={0.35}
                            strokeDasharray="4 4"
                            strokeWidth={1.25}
                        />

                        {bars.map((bar, index) => {
                            const geom = geometry.bars[bar.periodKey];
                            if (!geom) return null;

                            const cx = centerOf(index);
                            const barX = cx - barWidth / 2;
                            const state = selectedChoice === 'now' ? bar.now : bar.recommended;
                            const isTapped = tappedPeriodKey === bar.periodKey;
                            const isAboveZero = bar.baselinePosition > 0;
                            const showSlot =
                                selectedChoice === 'now' &&
                                geom.slotRange !== null &&
                                verdict.slot?.periodKey === bar.periodKey;

                            const [baseTop, baseBottom] = geom.baseRange;
                            const [blockTop, blockBottom] = geom.blockRange;
                            const baseHeight = Math.max(0, baseBottom - baseTop);
                            const blockHeight = state.runKwh > 0 ? Math.max(3, blockBottom - blockTop) : 0;

                            return (
                                <g
                                    key={bar.periodKey}
                                    className="cursor-pointer"
                                    onClick={() => onSelectBar(bar.periodKey)}
                                >
                                    {/* Baseline bank (torn stump + parallel diagonal stub, or continuous bar) */}
                                    {geom.isTorn ? (
                                        <>
                                            <path
                                                d={tornStumpPath(barX, barWidth, geometry.zeroY, isAboveZero)}
                                                className={
                                                    isTapped
                                                        ? 'fill-slate-300 dark:fill-slate-600'
                                                        : 'fill-slate-200 dark:fill-slate-700'
                                                }
                                            />
                                            {baseHeight > 0 ? (
                                                <path
                                                    d={tornBaseStubPath(
                                                        barX,
                                                        barWidth,
                                                        geometry.zeroY,
                                                        geom.baseRange,
                                                        isAboveZero,
                                                    )}
                                                    className={
                                                        isTapped
                                                            ? 'fill-slate-300 dark:fill-slate-600'
                                                            : 'fill-slate-200 dark:fill-slate-700'
                                                    }
                                                />
                                            ) : null}
                                        </>
                                    ) : baseHeight > 0 ? (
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

                                    {/* Stacked run block */}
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
                                                    x={cx}
                                                    y={blockTop + blockHeight / 2 + 4}
                                                    textAnchor="middle"
                                                    className="fill-white text-[12px] font-semibold tabular-nums"
                                                >
                                                    {state.runLabel}
                                                </text>
                                            ) : null}
                                        </g>
                                    ) : null}

                                    {/* Clickable Save $X slot when viewing Now */}
                                    {showSlot && geom.slotRange && verdict.slot ? (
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
                                                x={cx}
                                                y={(geom.slotRange[0] + geom.slotRange[1]) / 2 + 4}
                                                textAnchor="middle"
                                                className="fill-emerald-700 text-[11px] font-semibold tabular-nums dark:fill-emerald-300"
                                            >
                                                {verdict.slot.label}
                                            </text>
                                        </g>
                                    ) : null}

                                    {/* Total label above the bar */}
                                    <text
                                        x={cx}
                                        y={Math.max(14, geom.totalLabelY)}
                                        textAnchor="middle"
                                        className="fill-slate-600 text-[12px] font-medium tabular-nums dark:fill-slate-300"
                                    >
                                        {state.total}
                                    </text>

                                    {/* Period label cleanly below plot */}
                                    <text
                                        x={cx}
                                        y={nameLabelY}
                                        textAnchor="middle"
                                        className="fill-slate-800 text-[12px] font-medium dark:fill-slate-200"
                                    >
                                        {bar.name}
                                    </text>
                                    <text
                                        x={cx}
                                        y={nameLabelY + 14}
                                        textAnchor="middle"
                                        className="fill-slate-500 text-[10px] tabular-nums dark:fill-slate-400"
                                    >
                                        {bar.rate}
                                    </text>
                                </g>
                            );
                        })}
                    </svg>
                </div>

                {/* Keyboard-focusable period buttons */}
                <div className="grid grid-cols-1 gap-2 sm:grid-cols-2 lg:grid-cols-3">
                    {bars.map(bar => {
                        const state = selectedChoice === 'now' ? bar.now : bar.recommended;
                        const active = tappedPeriodKey === bar.periodKey;
                        return (
                            <button tabIndex={0}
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

                {tappedExplanation ? (
                    <p
                        aria-live="polite"
                        className="rounded-lg bg-slate-50 px-3 py-2 text-xs text-slate-700 dark:bg-slate-900/70 dark:text-slate-300"
                    >
                        {tappedExplanation}
                    </p>
                ) : null}

                {verdict.notes.length > 0 ? (
                    <ul className="space-y-1 text-xs text-slate-500 dark:text-slate-400">
                        {verdict.notes.map(note => (
                            <li key={note}>{note}</li>
                        ))}
                    </ul>
                ) : null}

                {usesSolar && solarAttribution ? (
                    <p className="text-xs text-slate-500 dark:text-slate-400">
                        <a tabIndex={0}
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
