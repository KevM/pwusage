'use client';

import { useMemo, useState } from 'react';
import {
    ComposedChart,
    Line,
    ReferenceArea,
    ReferenceDot,
    ReferenceLine,
    ResponsiveContainer,
    Tooltip,
    XAxis,
    YAxis,
} from 'recharts';
import { Button } from '@/components/ui/Button';
import { SectionCard } from '@/components/ui/SectionCard';
import type { BillOutlookPoint } from '@/lib/bill-outlook-history';
import {
    formatCurrencyExact,
    formatOutlookDateShort,
    getLaneSummary,
    selectNearestOutlookPoint,
} from '@/lib/bill-outlook-presentation';
import type { BillOutlookViewModel } from '@/lib/bill-outlook-service';
import { formatTouName } from '@/lib/format-utils';

export interface OutlookLaneChartPoint {
    timeMs: number;
    isoDate: string;
    recordedKwh: number | null;
    projectedKwh: number | null;
}

export interface OutlookLane {
    key: string;
    tariffName: string;
    periodName: string;
    data: OutlookLaneChartPoint[];
    yDomain: [number, number];
}

export function buildScrubberPoints(model: BillOutlookViewModel): BillOutlookPoint[] {
    return [...model.recordedPoints, ...model.projectedPoints.slice(1)];
}

export function buildOutlookLanes(model: BillOutlookViewModel): {
    lanes: OutlookLane[];
    distinctTariffsCount: number;
} {
    const periodMap = new Map<string, { tariffName: string; periodName: string }>();
    for (const point of [...model.recordedPoints, ...model.projectedPoints]) {
        for (const period of point.periods) {
            const key = JSON.stringify([period.tariffName, period.periodName]);
            if (!periodMap.has(key)) {
                periodMap.set(key, {
                    tariffName: period.tariffName,
                    periodName: period.periodName,
                });
            }
        }
    }

    const entries = [...periodMap.entries()].sort((a, b) => a[0].localeCompare(b[0]));
    const distinctTariffs = new Set(entries.map(([, meta]) => meta.tariffName));

    const lanes: OutlookLane[] = entries.map(([key, meta]) => {
        const byTime = new Map<number, OutlookLaneChartPoint>();
        const values: number[] = [0];

        const periodKwh = (point: BillOutlookPoint): number => {
            const match = point.periods.find(
                (p) => p.tariffName === meta.tariffName && p.periodName === meta.periodName,
            );
            return match?.netGridKwh ?? 0;
        };

        for (const point of model.recordedPoints) {
            const timeMs = Date.parse(point.date);
            const kwh = periodKwh(point);
            values.push(kwh);
            byTime.set(timeMs, {
                timeMs,
                isoDate: point.date,
                recordedKwh: kwh,
                projectedKwh: null,
            });
        }

        for (const point of model.projectedPoints) {
            const timeMs = Date.parse(point.date);
            const kwh = periodKwh(point);
            values.push(kwh);
            const existing = byTime.get(timeMs);
            if (existing) {
                existing.projectedKwh = kwh;
            } else {
                byTime.set(timeMs, {
                    timeMs,
                    isoDate: point.date,
                    recordedKwh: null,
                    projectedKwh: kwh,
                });
            }
        }

        const low = Math.min(...values);
        const high = Math.max(...values);
        const pad = Math.max(2, (high - low) * 0.25);

        return {
            key,
            tariffName: meta.tariffName,
            periodName: meta.periodName,
            data: [...byTime.values()].sort((a, b) => a.timeMs - b.timeMs),
            yDomain: [low - pad, high + pad],
        };
    });

    return { lanes, distinctTariffsCount: distinctTariffs.size };
}

interface BillOutlookLanesCardProps {
    model: BillOutlookViewModel;
}

export function BillOutlookLanesCard({ model }: BillOutlookLanesCardProps) {
    const [selectedDateIso, setSelectedDateIso] = useState<string | null>(null);

    const scrubberPoints = useMemo(() => buildScrubberPoints(model), [model]);
    const { lanes, distinctTariffsCount } = useMemo(() => buildOutlookLanes(model), [model]);

    if (lanes.length === 0) {
        return null;
    }

    const selectedPoint = selectedDateIso
        ? selectNearestOutlookPoint(scrubberPoints, selectedDateIso)
        : null;
    const selectedIndex = selectedPoint
        ? scrubberPoints.findIndex((point) => point.date === selectedPoint.date)
        : -1;
    const defaultScrubIndex = Math.max(0, model.recordedPoints.length - 1);
    const activeScrubIndex = selectedIndex >= 0 ? selectedIndex : defaultScrubIndex;

    const cycleStartMs = Date.parse(model.cycleStart);
    const cycleEndMs = Math.max(Date.parse(model.cycleEnd), cycleStartMs + 3_600_000);
    const nowMs = Date.parse(model.now);
    const observedThroughMs = model.observedThrough ? Date.parse(model.observedThrough) : null;

    const stepSelection = (direction: -1 | 1) => {
        if (scrubberPoints.length === 0) return;
        const baseIndex = selectedIndex >= 0 ? selectedIndex : defaultScrubIndex;
        const nextIndex = selectedIndex < 0
            ? baseIndex
            : Math.min(Math.max(baseIndex + direction, 0), scrubberPoints.length - 1);
        setSelectedDateIso(scrubberPoints[nextIndex].date);
    };

    const isProjectedSelection = selectedPoint !== null &&
        observedThroughMs !== null &&
        Date.parse(selectedPoint.date) > observedThroughMs;

    const scrubberValueText = scrubberPoints[activeScrubIndex]
        ? `${formatOutlookDateShort(scrubberPoints[activeScrubIndex].date, model.timeZone)}, ${formatCurrencyExact(scrubberPoints[activeScrubIndex].estimatedCost, model.currency)}`
        : '';

    return (
        <SectionCard>
            <div className="space-y-4">
                <div className="flex flex-wrap items-center justify-between gap-2">
                    <h3 className="text-base font-semibold text-slate-900 dark:text-slate-100">
                        Bill outlook
                    </h3>
                    <div className="flex items-center gap-4 text-xs text-slate-600 dark:text-slate-300">
                        <span className="inline-flex items-center gap-1.5">
                            <span className="inline-block h-0.5 w-5 bg-slate-900 dark:bg-slate-100" />
                            Recorded
                        </span>
                        {model.projectedPoints.length > 1 ? (
                            <span className="inline-flex items-center gap-1.5">
                                <span className="inline-block h-0.5 w-5 border-t-2 border-dashed border-slate-900 dark:border-slate-100" />
                                Estimated
                            </span>
                        ) : null}
                    </div>
                </div>

                <div className="space-y-4">
                    {lanes.map((lane) => {
                        const laneSummary = getLaneSummary(
                            lane.tariffName,
                            lane.periodName,
                            model.periodsSoFar,
                            selectedPoint ? selectedPoint.periods : null,
                        );
                        const selectedDotY = selectedPoint
                            ? (selectedPoint.periods.find(
                                (p) => p.tariffName === lane.tariffName && p.periodName === lane.periodName,
                            )?.netGridKwh ?? 0)
                            : null;

                        return (
                            <div key={lane.key} className="space-y-1.5">
                                <div className="flex flex-wrap items-baseline justify-between gap-2">
                                    <div>
                                        <span className="text-xs font-semibold text-slate-900 dark:text-slate-100">
                                            {formatTouName(lane.periodName)}
                                        </span>
                                        {distinctTariffsCount > 1 ? (
                                            <span className="ml-2 text-xs text-slate-500 dark:text-slate-400">
                                                {lane.tariffName}
                                            </span>
                                        ) : null}
                                    </div>
                                    {laneSummary ? (
                                        <span className="text-xs font-medium text-slate-700 tabular-nums dark:text-slate-300">
                                            {laneSummary}
                                        </span>
                                    ) : null}
                                </div>

                                <div
                                    className="h-[125px] w-full text-slate-900 dark:text-slate-100"
                                    aria-label={`${formatTouName(lane.periodName)} export cushion and import gap in kilowatt-hours`}
                                >
                                    <ResponsiveContainer width="100%" height="100%">
                                        <ComposedChart
                                            data={lane.data}
                                            syncId="bill-outlook"
                                            margin={{ top: 6, right: 6, bottom: 6, left: 6 }}
                                            onMouseMove={(state) => {
                                                const activeIndex = typeof state?.activeTooltipIndex === 'number'
                                                    ? state.activeTooltipIndex
                                                    : -1;
                                                const point = activeIndex >= 0 ? lane.data[activeIndex] : undefined;
                                                if (point) {
                                                    setSelectedDateIso(point.isoDate);
                                                }
                                            }}
                                            onClick={(state) => {
                                                const activeIndex = typeof state?.activeTooltipIndex === 'number'
                                                    ? state.activeTooltipIndex
                                                    : -1;
                                                const point = activeIndex >= 0 ? lane.data[activeIndex] : undefined;
                                                if (point) {
                                                    setSelectedDateIso(point.isoDate);
                                                }
                                            }}
                                        >
                                            <XAxis
                                                dataKey="timeMs"
                                                type="number"
                                                domain={[cycleStartMs, cycleEndMs]}
                                                hide
                                            />
                                            <YAxis domain={lane.yDomain} hide />
                                            <Tooltip content={() => null} />
                                            <ReferenceArea
                                                y1={0}
                                                y2={lane.yDomain[1]}
                                                fill="#f97316"
                                                fillOpacity={0.14}
                                                ifOverflow="extendDomain"
                                            />
                                            <ReferenceArea
                                                y1={lane.yDomain[0]}
                                                y2={0}
                                                fill="#22c55e"
                                                fillOpacity={0.12}
                                                ifOverflow="extendDomain"
                                            />
                                            <ReferenceLine
                                                y={0}
                                                stroke="#64748b"
                                                strokeOpacity={0.6}
                                                strokeWidth={1}
                                            />
                                            <Line
                                                type="monotone"
                                                dataKey="recordedKwh"
                                                stroke="currentColor"
                                                strokeWidth={2.5}
                                                dot={false}
                                                connectNulls={false}
                                                isAnimationActive={false}
                                            />
                                            <Line
                                                type="monotone"
                                                dataKey="projectedKwh"
                                                stroke="currentColor"
                                                strokeWidth={2}
                                                strokeDasharray="4 3"
                                                dot={false}
                                                connectNulls={false}
                                                isAnimationActive={false}
                                            />
                                            {Number.isFinite(nowMs) && nowMs >= cycleStartMs && nowMs < cycleEndMs ? (
                                                <ReferenceLine
                                                    x={nowMs}
                                                    stroke="#64748b"
                                                    strokeDasharray="2 3"
                                                    label={{ value: 'Now', position: 'insideTopLeft', fontSize: 11, fill: '#64748b' }}
                                                />
                                            ) : null}
                                            <ReferenceLine x={cycleEndMs} stroke="#64748b" strokeOpacity={0.6} />
                                            {selectedPoint && selectedDotY !== null ? (
                                                <ReferenceLine
                                                    x={Date.parse(selectedPoint.date)}
                                                    stroke="currentColor"
                                                    strokeOpacity={0.5}
                                                />
                                            ) : null}
                                            {selectedPoint && selectedDotY !== null ? (
                                                <ReferenceDot
                                                    x={Date.parse(selectedPoint.date)}
                                                    y={selectedDotY}
                                                    r={4}
                                                    fill="currentColor"
                                                    stroke="none"
                                                />
                                            ) : null}
                                        </ComposedChart>
                                    </ResponsiveContainer>
                                </div>
                            </div>
                        );
                    })}
                </div>

                <div className="flex items-center justify-between text-xs text-slate-500 dark:text-slate-400">
                    <span>{formatOutlookDateShort(model.cycleStart, model.timeZone)}</span>
                    <span>{formatOutlookDateShort(model.cycleEnd, model.timeZone)}</span>
                </div>

                {scrubberPoints.length > 0 ? (
                    <div className="flex items-center gap-2">
                        <Button
                            type="button"
                            size="sm"
                            variant="outline"
                            onClick={() => stepSelection(-1)}
                            disabled={selectedIndex === 0}
                            aria-label="Previous day"
                        >
                            Prev
                        </Button>
                        <input tabIndex={0}
                            type="range"
                            min={0}
                            max={Math.max(0, scrubberPoints.length - 1)}
                            value={activeScrubIndex}
                            onChange={(event) => {
                                const index = Number(event.target.value);
                                const point = scrubberPoints[index];
                                if (point) {
                                    setSelectedDateIso(point.date);
                                }
                            }}
                            aria-label="Inspect bill outlook date"
                            aria-valuetext={scrubberValueText}
                            className="h-2 flex-1 cursor-pointer accent-slate-900 dark:accent-slate-100"
                        />
                        <Button
                            type="button"
                            size="sm"
                            variant="outline"
                            onClick={() => stepSelection(1)}
                            disabled={selectedIndex === scrubberPoints.length - 1}
                            aria-label="Next day"
                        >
                            Next
                        </Button>
                    </div>
                ) : null}

                <div
                    aria-live="polite"
                    className="rounded-lg border border-slate-200 bg-slate-50 px-3 py-2.5 text-xs dark:border-slate-800 dark:bg-slate-900/50"
                >
                    {selectedPoint ? (
                        <div className="space-y-1">
                            <div className="flex items-center justify-between gap-2">
                                <span className="font-semibold text-slate-900 dark:text-slate-100">
                                    {formatOutlookDateShort(selectedPoint.date, model.timeZone)}
                                </span>
                                <span className="font-semibold text-slate-900 tabular-nums dark:text-slate-100">
                                    {formatCurrencyExact(selectedPoint.estimatedCost, model.currency)}
                                </span>
                            </div>
                            <div className="flex flex-wrap items-center justify-between gap-2 text-slate-600 dark:text-slate-300">
                                <span>
                                    {isProjectedSelection
                                        ? 'Estimated from expected energy use'
                                        : 'Estimated from recorded energy'}
                                </span>
                                <button tabIndex={0}
                                    type="button"
                                    onClick={() => setSelectedDateIso(null)}
                                    className="font-medium text-slate-900 underline-offset-2 hover:underline dark:text-slate-100"
                                >
                                    Show totals so far
                                </button>
                            </div>
                        </div>
                    ) : (
                        <p className="text-slate-600 dark:text-slate-300">
                            Showing totals so far. Scrub or select a date to inspect daily progress.
                        </p>
                    )}
                </div>
            </div>
        </SectionCard>
    );
}
