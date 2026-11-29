'use client';

import type { TariffPeriodName } from '@/lib/tariff-contract';
import {
  FIXED_COMPARISON_DEFAULT_NAME,
  MONTH_DAYS,
  PERIOD_LABELS,
  emptyWindow,
  type FixedComparisonDraft,
  type ManualPlanDraft,
  type SeasonDraft,
  type WindowDraft,
} from '@/lib/rate-plan-editor';
import { monthAbbreviation } from '@/lib/rate-plan-presentation';
import { Button } from '@/components/ui/Button';
import { Input, Label, Select } from '@/components/ui/Form';

const PERIOD_NAMES = Object.keys(PERIOD_LABELS) as TariffPeriodName[];
const MONTHS = Array.from({ length: 12 }, (_, i) => i + 1);

interface WindowRowsProps {
  idPrefix: string;
  title: string;
  windows: WindowDraft[];
  currency: string;
  onChange: (windows: WindowDraft[]) => void;
}

function WindowRows({ idPrefix, title, windows, currency, onChange }: WindowRowsProps) {
  const update = (index: number, patch: Partial<WindowDraft>) =>
    onChange(windows.map((w, i) => (i === index ? { ...w, ...patch } : w)));
  return (
    <fieldset className="space-y-2">
      <legend className="text-xs font-semibold text-gray-700 dark:text-gray-300">{title}</legend>
      {windows.map((w, index) => {
        const id = `${idPrefix}-${index}`;
        const label = `${title} rate period ${index + 1}`;
        return (
          <div
            key={index}
            role="group"
            aria-label={label}
            className="grid grid-cols-2 gap-2 rounded-md border border-gray-200 p-2 sm:grid-cols-[1.3fr_1fr_1fr_1fr_1fr_auto] sm:items-end dark:border-slate-700"
          >
            <div className="col-span-2 space-y-1 sm:col-span-1">
              <Label htmlFor={`${id}-period`} className="text-xs">Rate period</Label>
              <Select id={`${id}-period`} value={w.touName} onChange={e => update(index, { touName: e.target.value as TariffPeriodName })}>
                {PERIOD_NAMES.map(name => (
                  <option key={name} value={name}>{PERIOD_LABELS[name]}</option>
                ))}
              </Select>
            </div>
            <div className="space-y-1">
              <Label htmlFor={`${id}-from`} className="text-xs">Starts</Label>
              <Input id={`${id}-from`} type="time" step={1800} value={w.from} onChange={e => update(index, { from: e.target.value })} />
            </div>
            <div className="space-y-1">
              <Label htmlFor={`${id}-to`} className="text-xs">Ends</Label>
              <Input id={`${id}-to`} type="time" step={1800} value={w.to} onChange={e => update(index, { to: e.target.value })} />
            </div>
            <div className="space-y-1">
              <Label htmlFor={`${id}-buy`} className="text-xs">Usage rate ({currency}/kWh)</Label>
              <Input id={`${id}-buy`} inputMode="decimal" placeholder="0.25" value={w.buy} onChange={e => update(index, { buy: e.target.value })} />
            </div>
            <div className="space-y-1">
              <Label htmlFor={`${id}-sell`} className="text-xs">Production rate ({currency}/kWh)</Label>
              <Input id={`${id}-sell`} inputMode="decimal" placeholder="0.00" value={w.sell} onChange={e => update(index, { sell: e.target.value })} />
            </div>
            <Button
              size="sm"
              variant="outline"
              className="col-span-2 sm:col-span-1"
              disabled={windows.length === 1}
              aria-label={`Remove ${label}`}
              onClick={() => onChange(windows.filter((_, i) => i !== index))}
            >
              Remove
            </Button>
          </div>
        );
      })}
      <Button size="sm" variant="outline" onClick={() => onChange([...windows, emptyWindow()])} aria-label={`Add a ${title.toLowerCase()} rate period`}>
        Add Rate Period
      </Button>
    </fieldset>
  );
}

function SeasonFields({
  index,
  season,
  currency,
  canRemove,
  onChange,
  onRemove,
}: {
  index: number;
  season: SeasonDraft;
  currency: string;
  canRemove: boolean;
  onChange: (season: SeasonDraft) => void;
  onRemove: () => void;
}) {
  const id = `manual-season-${index}`;
  return (
    <section aria-label={season.name || `Season ${index + 1}`} className="space-y-3 rounded-lg border border-gray-200 p-3 dark:border-slate-700">
      <div className="grid grid-cols-2 gap-2 sm:grid-cols-[2fr_1fr_0.7fr_1fr_0.7fr_auto] sm:items-end">
        <div className="col-span-2 space-y-1 sm:col-span-1">
          <Label htmlFor={`${id}-name`} className="text-xs">Season name</Label>
          <Input id={`${id}-name`} value={season.name} maxLength={64} onChange={e => onChange({ ...season, name: e.target.value })} />
        </div>
        <div className="space-y-1">
          <Label htmlFor={`${id}-from`} className="text-xs">From</Label>
          <Select id={`${id}-from`} value={season.fromMonth} onChange={e => onChange({ ...season, fromMonth: Number(e.target.value) })}>
            {MONTHS.map(m => <option key={m} value={m}>{monthAbbreviation(m)}</option>)}
          </Select>
        </div>
        <div className="space-y-1">
          <Label htmlFor={`${id}-from-day`} className="text-xs">From day</Label>
          <Input id={`${id}-from-day`} inputMode="numeric" placeholder="1" value={season.fromDay} onChange={e => onChange({ ...season, fromDay: e.target.value })} />
        </div>
        <div className="space-y-1">
          <Label htmlFor={`${id}-to`} className="text-xs">Through</Label>
          <Select id={`${id}-to`} value={season.toMonth} onChange={e => onChange({ ...season, toMonth: Number(e.target.value) })}>
            {MONTHS.map(m => <option key={m} value={m}>{monthAbbreviation(m)}</option>)}
          </Select>
        </div>
        <div className="space-y-1">
          <Label htmlFor={`${id}-to-day`} className="text-xs">Through day</Label>
          <Input id={`${id}-to-day`} inputMode="numeric" placeholder={String(MONTH_DAYS[season.toMonth - 1])} value={season.toDay} onChange={e => onChange({ ...season, toDay: e.target.value })} />
        </div>
        <Button size="sm" variant="outline" className="col-span-2 sm:col-span-1" disabled={!canRemove} onClick={onRemove} aria-label={`Remove season ${season.name || index + 1}`}>
          Remove Season
        </Button>
      </div>
      <WindowRows idPrefix={`${id}-wd`} title="Weekdays" windows={season.weekday} currency={currency} onChange={weekday => onChange({ ...season, weekday })} />
      <WindowRows idPrefix={`${id}-we`} title="Weekends and holidays" windows={season.weekend} currency={currency} onChange={weekend => onChange({ ...season, weekend })} />
    </section>
  );
}

/** Seasons and rate periods copied from a utility bill. The server checks coverage and overlaps. */
export function ManualRatePlanFields({
  draft,
  currency,
  onChange,
  copySourceName,
  onCopyFromCurrent,
}: {
  draft: ManualPlanDraft;
  currency: string;
  onChange: (draft: ManualPlanDraft) => void;
  /** The plan whose rates "Start from" copies; its dates are never copied. */
  copySourceName: string | null;
  onCopyFromCurrent: () => void;
}) {
  return (
    <div className="space-y-3">
      <p className="text-xs text-gray-700 dark:text-gray-300">
        Copy the prices and time periods from your utility bill. Seasons must cover the whole year (leave a day blank for the whole month), and each day’s rate periods must cover all 24 hours. An end of 12:00 AM means midnight.
      </p>
      {copySourceName && (
        <Button size="sm" variant="outline" onClick={onCopyFromCurrent}>
          Start from {copySourceName}
        </Button>
      )}
      <div className="space-y-1">
        <Label htmlFor="manual-plan-name">Rate plan name</Label>
        <Input id="manual-plan-name" value={draft.name} maxLength={64} onChange={e => onChange({ ...draft, name: e.target.value })} />
      </div>
      {draft.seasons.map((season, index) => (
        <SeasonFields
          key={index}
          index={index}
          season={season}
          currency={currency}
          canRemove={draft.seasons.length > 1}
          onChange={next => onChange({ ...draft, seasons: draft.seasons.map((s, i) => (i === index ? next : s)) })}
          onRemove={() => onChange({ ...draft, seasons: draft.seasons.filter((_, i) => i !== index) })}
        />
      ))}
      <Button
        size="sm"
        variant="outline"
        disabled={draft.seasons.length >= 6}
        onClick={() =>
          onChange({
            ...draft,
            seasons: [...draft.seasons, { name: `Season ${draft.seasons.length + 1}`, fromMonth: 1, fromDay: '', toMonth: 12, toDay: '', weekday: [emptyWindow()], weekend: [emptyWindow()] }],
          })
        }
      >
        Add Season
      </Button>
    </div>
  );
}

/** A flat price per kWh, the plan savings are compared against. */
export function FixedComparisonFields({
  draft,
  currency,
  onChange,
}: {
  draft: FixedComparisonDraft;
  currency: string;
  onChange: (draft: FixedComparisonDraft) => void;
}) {
  return (
    <div className="space-y-3">
      <p className="text-xs text-gray-700 dark:text-gray-300">This is the flat rate you would pay without solar or your current rate plan.</p>
      <div className="space-y-1">
        <Label htmlFor="fixed-plan-name">Name</Label>
        <Input id="fixed-plan-name" placeholder={FIXED_COMPARISON_DEFAULT_NAME} value={draft.name} maxLength={64} onChange={e => onChange({ ...draft, name: e.target.value })} />
      </div>
      <div className="grid gap-3 sm:grid-cols-2">
        <div className="space-y-1">
          <Label htmlFor="fixed-plan-buy">Price per kWh ({currency})</Label>
          <Input id="fixed-plan-buy" inputMode="decimal" placeholder="0.32" value={draft.buy} onChange={e => onChange({ ...draft, buy: e.target.value })} />
        </div>
        <div className="space-y-1">
          <Label htmlFor="fixed-plan-sell">Export credit per kWh ({currency})</Label>
          <Input id="fixed-plan-sell" inputMode="decimal" placeholder="0.00" value={draft.sell} onChange={e => onChange({ ...draft, sell: e.target.value })} />
        </div>
      </div>
    </div>
  );
}
