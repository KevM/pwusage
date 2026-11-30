'use client';

import React from 'react';
import {
    LineChart,
    Line,
    Area,
    XAxis,
    YAxis,
    CartesianGrid,
    Tooltip,
    ResponsiveContainer,
    ReferenceLine,
} from 'recharts';
import { buildSocCheckpoints } from '@/lib/soc-checkpoints';
import { energyHex } from '@/lib/energy-colors';

export interface HistoryPowerPoint {
    timestamp: Date | string;
    powerWatts: number;
    solarWatts?: number;
    batteryWatts?: number;
    gridWatts?: number;
    batterySoc?: number | null;
}

interface NILMChartProps {
    data: HistoryPowerPoint[];
    isDarkMode?: boolean;
    siteTimezone?: string;
    displayMode?: 'SITE' | 'BROWSER';
    emptyMessage?: string;
}

// Helper to safely parse dates
const parseDate = (val: string | Date | number) => {
    if (typeof val === 'number') return new Date(val);
    if (val instanceof Date) return val;
    return new Date(String(val).replace(' ', 'T'));
};

interface CustomTickProps {
    x?: number;
    y?: number;
    payload?: { value: number };
    themeColors: { axis: string; text: string };
}

interface ThemeColors {
    gridLines: string;
    axis: string;
    cursor: string;
    text: string;
    solar: string;
    battery: string;
    soc: string;
    load: string;
    gridTrace: string;
}

interface TooltipProps {
    active?: boolean;
    payload?: {
        value: number | string;
        payload: HistoryPowerPoint & {
            batterySoc?: number | null;
            batterySocInterpolated?: number | null;
        };
    }[];
    label?: string | number;
    isDarkMode?: boolean;
    themeColors?: ThemeColors;
}

function BatteryGlyph({ level, color, stroke }: { level: number; color: string; stroke: string }) {
    const clamped = Math.max(0, Math.min(100, level));
    const fillWidth = (clamped / 100) * 14;
    return (
        <svg width="22" height="13" viewBox="0 0 22 13" aria-hidden="true">
            <rect x="1" y="1.5" width="16" height="10" rx="1.8" fill="none" stroke={stroke} strokeWidth="1.4" />
            <rect x="17.5" y="4" width="3" height="5" rx="1" fill={stroke} />
            <rect x="2.5" y="3" width={fillWidth} height="7" rx="0.8" fill={color} />
        </svg>
    );
}

const TooltipContent = ({
    active,
    payload,
    label,
    isDarkMode = true,
    themeColors,
    siteTimezone,
    displayMode,
}: TooltipProps & { siteTimezone?: string; displayMode?: string }) => {
    if (active && payload && payload.length) {
        const time = Number(label);
        const options: Intl.DateTimeFormatOptions = {
            hour: '2-digit',
            minute: '2-digit',
            timeZone: (displayMode === 'SITE' && siteTimezone) ? siteTimezone : undefined,
        };
        const dateOptions: Intl.DateTimeFormatOptions = {
            weekday: 'short',
            month: 'short',
            day: 'numeric',
            year: 'numeric',
            timeZone: (displayMode === 'SITE' && siteTimezone) ? siteTimezone : undefined,
        };
        const timeStr = new Intl.DateTimeFormat([], options).format(time);
        const dateStr = new Intl.DateTimeFormat([], dateOptions).format(time);

        const colors = {
            bg: isDarkMode ? 'rgba(17, 24, 39, 1)' : 'rgba(255, 255, 255, 1)',
            border: isDarkMode ? '#374151' : '#e5e7eb',
            text: isDarkMode ? '#f3f4f6' : '#111827',
            subText: isDarkMode ? '#d1d5db' : '#374151',
            dateText: isDarkMode ? '#9ca3af' : '#6b7280',
            solar: themeColors ? themeColors.solar : energyHex('solar', isDarkMode),
            battery: themeColors ? themeColors.battery : energyHex('battery', isDarkMode),
            load: themeColors ? themeColors.load : energyHex('load', isDarkMode),
            grid: themeColors ? themeColors.gridTrace : energyHex('grid', isDarkMode),
        };

        return (
            <div
                className="rounded-xl shadow-2xl z-50 min-w-[200px]"
                style={{
                    backgroundColor: colors.bg,
                    border: `1px solid ${colors.border}`,
                    padding: '12px',
                    color: colors.text,
                }}
            >
                <div className="flex justify-between items-start mb-3 border-b pb-2" style={{ borderColor: colors.border }}>
                    <div>
                        <p style={{ color: colors.subText, fontWeight: 500 }}>{timeStr}</p>
                        <p style={{ color: colors.dateText, fontSize: '10px' }}>{dateStr}</p>
                    </div>
                </div>

                <div className="flex items-center justify-between gap-4 mb-1">
                    <span style={{ color: colors.load }}>Home</span>
                    <span style={{ color: colors.load, fontWeight: 'bold', fontSize: '14px' }}>{(Number(payload[0].value) / 1000).toFixed(2)} kW</span>
                </div>
                {payload[0].payload.solarWatts !== undefined && (
                    <div className="flex items-center justify-between gap-4 mb-1">
                        <span style={{ color: colors.solar }}>Solar</span>
                        <span style={{ color: colors.solar, fontWeight: 'bold', fontSize: '14px' }}>{(Number(payload[0].payload.solarWatts) / 1000).toFixed(2)} kW</span>
                    </div>
                )}
                {payload[0].payload.batteryWatts !== undefined && (
                    <div className="flex items-center justify-between gap-4 mb-1">
                        <span style={{ color: colors.battery }}>Battery</span>
                        <span style={{ color: colors.battery, fontWeight: 'bold', fontSize: '14px' }}>{(Number(payload[0].payload.batteryWatts) / 1000).toFixed(2)} kW</span>
                    </div>
                )}
                {payload[0].payload.gridWatts !== undefined && (
                    <div className="flex items-center justify-between gap-4 mb-1">
                        <span style={{ color: colors.grid }}>Grid</span>
                        <span style={{ color: colors.grid, fontWeight: 'bold', fontSize: '14px' }}>{(Number(payload[0].payload.gridWatts) / 1000).toFixed(2)} kW</span>
                    </div>
                )}
                {typeof payload[0].payload.batterySocInterpolated === 'number' && (
                    <div className="flex items-center justify-between gap-4 mb-1">
                        <span style={{ color: themeColors?.battery ?? colors.battery }}>Battery SoC</span>
                        <span style={{ color: themeColors?.battery ?? colors.battery, fontWeight: 'bold', fontSize: '14px' }}>{payload[0].payload.batterySocInterpolated.toFixed(1)}%</span>
                    </div>
                )}
            </div>
        );
    }
    return null;
};

const CustomTick = ({
    x,
    y,
    payload,
    themeColors,
    siteTimezone,
    displayMode,
}: CustomTickProps & { siteTimezone?: string; displayMode?: string }) => {
    if (!payload || x === undefined || y === undefined) return null;
    const time = payload.value;
    const tz = (displayMode === 'SITE' && siteTimezone) ? siteTimezone : undefined;

    const fmt = new Intl.DateTimeFormat('en-US', {
        hour: 'numeric',
        minute: 'numeric',
        hour12: false,
        timeZone: tz,
    });
    const parts = fmt.formatToParts(time);
    const p: Record<string, string> = {};
    parts.forEach(part => { p[part.type] = part.value; });

    const hour = parseInt(p.hour, 10);
    const minute = parseInt(p.minute, 10);

    const isWholeHour = minute === 0;
    const isMajor = isWholeHour && (hour % 4 === 0);
    const isMinor = isWholeHour && !isMajor;

    const lineHeight = isMajor ? 10 : 5;
    const lineOpacity = isMajor ? 0.6 : 0.2;

    const label = isMajor
        ? new Intl.DateTimeFormat([], { hour: 'numeric', timeZone: tz }).format(time).toLowerCase().replace(' ', '')
        : null;

    if (!isMajor && !isMinor) return null;

    return (
        <g transform={`translate(${x},${y})`}>
            <line x1={0} y1={0} x2={0} y2={lineHeight} stroke={themeColors.axis} strokeOpacity={lineOpacity} />
            {label && (
                <text
                    x={0}
                    y={lineHeight + 12}
                    textAnchor="middle"
                    fill={themeColors.text}
                    fontSize={10}
                    fontWeight="normal"
                >
                    {label}
                </text>
            )}
        </g>
    );
};

export default function NILMChart({
    data,
    isDarkMode = true,
    siteTimezone,
    displayMode,
    emptyMessage = 'No graph data available to display.',
}: NILMChartProps) {
    const [isCompactSocView, setIsCompactSocView] = React.useState(false);
    const [visibleSeries, setVisibleSeries] = React.useState({
        load: true,
        solar: true,
        battery: true,
        grid: true,
    });

    const toggleSeries = (key: keyof typeof visibleSeries) => {
        setVisibleSeries(prev => {
            if (prev[key] && Object.values(prev).filter(Boolean).length <= 1) {
                return prev;
            }
            return { ...prev, [key]: !prev[key] };
        });
    };

    const isToggleDisabled = (key: keyof typeof visibleSeries) => {
        return visibleSeries[key] && Object.values(visibleSeries).filter(Boolean).length <= 1;
    };

    React.useEffect(() => {
        const media = window.matchMedia('(max-width: 1024px)');
        const update = () => setIsCompactSocView(media.matches);
        update();
        media.addEventListener('change', update);
        return () => media.removeEventListener('change', update);
    }, []);

    const sharedYAxisWidth = 72;
    const sharedChartMargin = { top: 0, right: 10, left: 0, bottom: 0 };

    const themeColors = React.useMemo(() => ({
        gridLines: isDarkMode ? '#374151' : '#e5e7eb',
        axis: isDarkMode ? '#9CA3AF' : '#6B7280',
        cursor: isDarkMode ? '#6B7280' : '#9CA3AF',
        text: isDarkMode ? '#9CA3AF' : '#6B7280',
        solar: energyHex('solar', isDarkMode),
        battery: energyHex('battery', isDarkMode),
        soc: isDarkMode ? '#86efac' : '#166534',
        load: energyHex('load', isDarkMode),
        gridTrace: energyHex('grid', isDarkMode),
    }), [isDarkMode]);

    const getDisplayTime = React.useCallback((val: string | Date | number) => {
        return parseDate(val);
    }, []);

    const formattedData = React.useMemo(() => {
        const baseRows = data.map(d => {
            const dt = getDisplayTime(d.timestamp);
            return {
                ...d,
                time: dt.getTime(),
                datetime: dt.toLocaleString(),
                batterySocInterpolated: typeof d.batterySoc === 'number' ? d.batterySoc : null as number | null,
            };
        });

        const knownIndexes: number[] = [];
        for (let i = 0; i < baseRows.length; i++) {
            if (typeof baseRows[i].batterySocInterpolated === 'number') knownIndexes.push(i);
        }
        if (knownIndexes.length === 0) return baseRows;

        const firstKnown = knownIndexes[0];
        const lastKnown = knownIndexes[knownIndexes.length - 1];

        for (let i = 0; i < firstKnown; i++) {
            baseRows[i].batterySocInterpolated = baseRows[firstKnown].batterySocInterpolated;
        }
        for (let i = lastKnown + 1; i < baseRows.length; i++) {
            baseRows[i].batterySocInterpolated = baseRows[lastKnown].batterySocInterpolated;
        }

        for (let k = 0; k < knownIndexes.length - 1; k++) {
            const leftIdx = knownIndexes[k];
            const rightIdx = knownIndexes[k + 1];
            const left = baseRows[leftIdx].batterySocInterpolated;
            const right = baseRows[rightIdx].batterySocInterpolated;
            if (left === null || right === null) continue;

            const span = rightIdx - leftIdx;
            if (span <= 1) continue;

            for (let i = leftIdx + 1; i < rightIdx; i++) {
                const t = (i - leftIdx) / span;
                baseRows[i].batterySocInterpolated = left + (right - left) * t;
            }
        }

        const windowRadius = 2;
        for (let i = 0; i < baseRows.length; i++) {
            let sum = 0;
            let count = 0;
            for (let j = i - windowRadius; j <= i + windowRadius; j++) {
                if (j < 0 || j >= baseRows.length) continue;
                const v = baseRows[j].batterySocInterpolated;
                if (typeof v === 'number') {
                    sum += v;
                    count++;
                }
            }
            baseRows[i].batterySocInterpolated = count > 0 ? sum / count : null;
        }

        return baseRows;
    }, [data, getDisplayTime]);

    const xAxisTicks = React.useMemo(() => {
        if (!formattedData.length) return [];

        const start = formattedData[0].time;
        const end = formattedData[formattedData.length - 1].time;
        const ticks = new Set<number>();

        const tz = (displayMode === 'SITE' && siteTimezone) ? siteTimezone : undefined;
        const startDate = new Date(start);

        const fmt = new Intl.DateTimeFormat('en-US', {
            year: 'numeric', month: 'numeric', day: 'numeric',
            hour: 'numeric', minute: 'numeric', second: 'numeric',
            hour12: false, timeZone: tz,
        });
        const parts = fmt.formatToParts(startDate);
        const p: Record<string, number> = {};
        parts.forEach(part => { if (part.type !== 'literal') p[part.type] = parseInt(part.value, 10); });

        let current = start;
        const minuteOffset = (p.minute || 0) * 60 * 1000;
        if (minuteOffset > 0) current += (3600 * 1000 - minuteOffset);

        while (current <= end) {
            ticks.add(current);
            current += 3600 * 1000;
        }

        return Array.from(ticks).sort((a, b) => a - b);
    }, [formattedData, displayMode, siteTimezone]);

    const socCheckpoints = React.useMemo(() => {
        if (formattedData.length === 0) return [];

        const tz = (displayMode === 'SITE' && siteTimezone) ? siteTimezone : undefined;
        const hmFormatter = new Intl.DateTimeFormat('en-US', {
            hour: 'numeric',
            minute: 'numeric',
            hour12: false,
            timeZone: tz,
        });

        const samples = formattedData
            .map((row) => {
                if (typeof row.batterySocInterpolated !== 'number') return null;
                const parts = hmFormatter.formatToParts(row.time);
                const p: Record<string, string> = {};
                parts.forEach((part) => { p[part.type] = part.value; });
                const hour = parseInt(p.hour, 10);
                const minute = parseInt(p.minute, 10);
                return {
                    time: row.time,
                    soc: row.batterySocInterpolated,
                    isAnchor: minute === 0 && hour % 4 === 0,
                };
            })
            .filter((row): row is { time: number; soc: number; isAnchor: boolean } => row !== null);

        if (samples.length === 0) return [];
        const anchorTimestamps = samples.filter((s) => s.isAnchor).map((s) => s.time);
        return buildSocCheckpoints({
            samples: samples.map((s) => ({ timestamp: s.time, soc: s.soc })),
            startTime: samples[0].time,
            endTime: samples[samples.length - 1].time,
            anchorTimestamps,
            baseAnchorMs: 4 * 60 * 60 * 1000,
            rapidAnchorMs: 2 * 60 * 60 * 1000,
            deltaThreshold: 20,
            rapidSegmentDeltaThreshold: 20,
        });
    }, [formattedData, displayMode, siteTimezone]);

    if (!data || data.length === 0) {
        return (
            <div className="w-full h-[500px] flex items-center justify-center rounded-xl border bg-gray-50 border-gray-200 text-gray-600 dark:bg-gray-900/50 dark:border-gray-800 dark:text-gray-400">
                {emptyMessage}
            </div>
        );
    }

    const socMinTime = formattedData[0]?.time ?? 0;
    const socMaxTime = formattedData[formattedData.length - 1]?.time ?? socMinTime;
    const socRange = Math.max(1, socMaxTime - socMinTime);

    return (
        <div className="w-full h-full">
            <div role="group" aria-label="Chart series" className="flex flex-wrap items-center gap-4 mb-4 text-xs font-medium select-none">
                {([
                    ['load', 'Home', themeColors.load],
                    ['solar', 'Solar', themeColors.solar],
                    ['battery', 'Battery', themeColors.battery],
                    ['grid', 'Grid', themeColors.gridTrace],
                ] as const).map(([series, label, color]) => (
                    <button
                        tabIndex={0}
                        key={series}
                        type="button"
                        aria-pressed={visibleSeries[series]}
                        // The last visible series cannot be turned off; it stays focusable.
                        aria-disabled={isToggleDisabled(series) || undefined}
                        className={`flex items-center gap-2 rounded cursor-pointer transition-opacity ${visibleSeries[series] ? 'opacity-100' : 'opacity-60 hover:opacity-80'} ${isToggleDisabled(series) ? 'cursor-not-allowed' : ''}`}
                        onClick={() => {
                            if (!isToggleDisabled(series)) toggleSeries(series);
                        }}
                    >
                        <span
                            aria-hidden="true"
                            className={`w-3 h-3 rounded-full ${visibleSeries[series] ? '' : 'ring-1 ring-offset-1 ring-offset-transparent'}`}
                            style={{
                                backgroundColor: visibleSeries[series] ? color : 'transparent',
                                borderColor: color,
                                borderWidth: visibleSeries[series] ? 0 : 1,
                            }}
                        />
                        <span className={visibleSeries[series] ? '' : 'line-through'} style={{ color: themeColors.text }}>{label}</span>
                    </button>
                ))}
            </div>

            <div style={{ width: '100%', height: 520 }}>
                <style>{`
                /* Hide the outline a mouse click leaves, never the keyboard focus ring. */
                .recharts-wrapper :focus:not(:focus-visible), .recharts-wrapper:focus:not(:focus-visible) {
                    outline: none !important;
                }
            `}</style>
                <ResponsiveContainer width="100%" height="82%">
                    <LineChart
                        data={formattedData}
                        syncId="history-power-and-soc"
                        margin={sharedChartMargin}
                    >
                        <CartesianGrid strokeDasharray="3 3" stroke={themeColors.gridLines} vertical={false} />
                        <XAxis
                            dataKey="time"
                            type="number"
                            domain={['dataMin', 'dataMax']}
                            ticks={xAxisTicks}
                            tick={<CustomTick themeColors={themeColors} siteTimezone={siteTimezone} displayMode={displayMode} />}
                            interval={0}
                            stroke={themeColors.axis}
                            height={40}
                        />
                        <YAxis
                            stroke={themeColors.axis}
                            tickFormatter={(val) => `${(val / 1000).toFixed(1)} kW`}
                            width={sharedYAxisWidth}
                        />

                        <Tooltip
                            content={<TooltipContent isDarkMode={isDarkMode} themeColors={themeColors} siteTimezone={siteTimezone} displayMode={displayMode} />}
                            cursor={{ stroke: themeColors.cursor, strokeWidth: 1, strokeDasharray: '3 3' }}
                            wrapperStyle={{ outline: 'none' }}
                        />
                        <Line
                            type="linear"
                            dataKey="powerWatts"
                            name="Home use (kW)"
                            stroke={themeColors.load}
                            dot={false}
                            strokeWidth={2}
                            animationDuration={500}
                            hide={!visibleSeries.load}
                            isAnimationActive={false}
                        />

                        <Line
                            type="linear"
                            dataKey="solarWatts"
                            name="Solar (kW)"
                            stroke={themeColors.solar}
                            dot={false}
                            strokeWidth={2}
                            animationDuration={500}
                            hide={!visibleSeries.solar}
                            isAnimationActive={false}
                        />

                        <Line
                            type="linear"
                            dataKey="batteryWatts"
                            name="Battery (kW)"
                            stroke={themeColors.battery}
                            dot={false}
                            strokeWidth={2}
                            animationDuration={500}
                            hide={!visibleSeries.battery}
                            isAnimationActive={false}
                        />

                        <Line
                            type="linear"
                            dataKey="gridWatts"
                            name="Grid (kW)"
                            stroke={themeColors.gridTrace}
                            dot={false}
                            strokeWidth={2}
                            animationDuration={500}
                            hide={!visibleSeries.grid}
                            isAnimationActive={false}
                        />
                    </LineChart>
                </ResponsiveContainer>
                {isCompactSocView ? (
                    <div className="relative w-full h-[54px] mt-1">
                        <div
                            className="absolute top-1 bottom-0"
                            style={{ left: `${sharedYAxisWidth}px`, right: '10px' }}
                        >
                            {socCheckpoints.map((cp, idx) => {
                                const marker = cp.delta === null ? '' : (cp.delta >= 0 ? '▲' : '▼');
                                const markerColor = cp.delta === null ? themeColors.text : (cp.delta >= 0 ? themeColors.soc : '#b91c1c');
                                const isFirst = idx === 0;
                                const isLast = idx === socCheckpoints.length - 1;
                                const xTransform = isFirst ? 'none' : (isLast ? 'translateX(-100%)' : 'translateX(-50%)');
                                return (
                                    <div
                                        key={`${cp.timestamp}-${idx}`}
                                        className="absolute"
                                        style={{
                                            left: `${((cp.timestamp - socMinTime) / socRange) * 100}%`,
                                            top: '2px',
                                            transform: xTransform,
                                        }}
                                    >
                                        <div className="flex flex-col items-center gap-0.5">
                                            <BatteryGlyph level={cp.soc} color={themeColors.soc} stroke={themeColors.axis} />
                                            <div className="text-[10px] leading-none" style={{ color: themeColors.text }}>{Math.round(cp.soc)}%</div>
                                            {marker && (
                                                <div className="text-[9px] leading-none" style={{ color: markerColor }}>{marker}</div>
                                            )}
                                        </div>
                                    </div>
                                );
                            })}
                        </div>
                    </div>
                ) : (
                    <ResponsiveContainer width="100%" height="18%">
                        <LineChart data={formattedData} syncId="history-power-and-soc" margin={sharedChartMargin}>
                            <defs>
                                <linearGradient id="socFillGradient" x1="0" y1="0" x2="0" y2="1">
                                    <stop offset="0%" stopColor={themeColors.soc} stopOpacity={0.28} />
                                    <stop offset="100%" stopColor={themeColors.soc} stopOpacity={0.03} />
                                </linearGradient>
                            </defs>
                            <CartesianGrid strokeDasharray="3 3" stroke={themeColors.gridLines} vertical={false} />
                            <XAxis dataKey="time" type="number" domain={['dataMin', 'dataMax']} hide />
                            <YAxis
                                stroke={themeColors.axis}
                                domain={[0, 103]}
                                ticks={[0, 100]}
                                tickFormatter={(val) => `${val}%`}
                                width={sharedYAxisWidth}
                            />
                            <ReferenceLine
                                y={50}
                                stroke={themeColors.axis}
                                strokeDasharray="4 4"
                                strokeOpacity={0.35}
                            />
                            <Area
                                type="monotone"
                                dataKey="batterySocInterpolated"
                                stroke="none"
                                fill="url(#socFillGradient)"
                                isAnimationActive={false}
                            />
                            <Line
                                type="monotone"
                                dataKey="batterySocInterpolated"
                                name="Battery SoC (%)"
                                stroke={themeColors.soc}
                                dot={false}
                                strokeWidth={1.85}
                                connectNulls={true}
                                isAnimationActive={false}
                            />
                        </LineChart>
                    </ResponsiveContainer>
                )}
            </div>
        </div>
    );
}
