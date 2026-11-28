'use client';

import type { SolarSystemDayItem } from '@/lib/solar-system-presentation';

interface SolarDayStripProps {
  days: SolarSystemDayItem[];
  countsText: string;
}

export function SolarDayStrip({ days, countsText }: SolarDayStripProps) {
  if (days.length === 0 && !countsText) {
    return null;
  }

  return (
    <div className="space-y-2">
      {days.length > 0 && (
        <div
          className="flex flex-wrap gap-0.5"
          aria-label={countsText || `${days.length} days`}
        >
          {days.slice(-90).map((item) => {
            let colorClass = 'bg-gray-200 dark:bg-slate-700';
            if (item.type === 'clear') {
              colorClass = 'bg-amber-400 dark:bg-amber-400';
            } else if (item.type === 'cloudy') {
              colorClass = 'bg-sky-300 dark:bg-sky-600';
            } else if (item.type === 'none') {
              colorClass = 'bg-gray-300 dark:bg-slate-600';
            }
            return (
              <span
                key={item.day}
                title={`${item.day}${item.type ? ` · ${item.type}` : ''}`}
                className={`h-2.5 w-1.5 rounded-xs ${colorClass}`}
              />
            );
          })}
        </div>
      )}
      {countsText && (
        <p className="text-xs text-gray-500 dark:text-gray-400">{countsText}</p>
      )}
    </div>
  );
}
