'use client';

import type { TariffPeriodName } from '@/lib/tariff-contract';
import {
  FIXED_COMPARISON_DEFAULT_NAME,
  MONTH_DAYS,
  PERIOD_LABELS,
  addScheduleSlot,
  emptySeason,
  seasonPeriods,
  type FixedComparisonDraft,
  type ManualPlanDraft,
  type RateDraft,
  type ScheduleSlotDraft,
  type SeasonDraft,
} from '@/lib/rate-plan-editor';
import { monthAbbreviation } from '@/lib/rate-plan-presentation';
import { Button } from '@/components/ui/Button';
import { Checkbox, Input, Label, Select } from '@/components/ui/Form';

const PERIOD_NAMES = Object.keys(PERIOD_LABELS) as TariffPeriodName[];
const MONTHS = Array.from({ length: 12 }, (_, i) => i + 1);

function ScheduleRows({
  idPrefix,
  title,
  slots,
  onChange,
}: {
  idPrefix: string;
  title: string;
  slots: ScheduleSlotDraft[];
  onChange: (slots: ScheduleSlotDraft[]) => void;
}) {
  const update = (index: number, patch: Partial<ScheduleSlotDraft>) =>
    onChange(slots.map((slot, i) => (i === index ? { ...slot, ...patch } : slot)));
  return (
    <fieldset className="space-y-2">
      <legend className="text-xs font-semibold text-gray-700 dark:text-gray-300">{title}</legend>
      {slots.map((slot, index) => {
        const id = `${idPrefix}-${index}`;
        const label = `${title} rate period ${index + 1}`;
        return (
          <div
            key={index}
            role="group"
            aria-label={label}
            className="grid grid-cols-2 gap-2 sm:grid-cols-[1.4fr_1fr_1fr_auto] sm:items-end"
          >
            <div className="col-span-2 space-y-1 sm:col-span-1">
              <Label htmlFor={`${id}-period`} className="text-xs">Rate period</Label>
              <Select id={`${id}-period`} value={slot.touName} onChange={e => update(index, { touName: e.target.value as TariffPeriodName })}>
                {PERIOD_NAMES.map(name => (
                  <option key={name} value={name}>{PERIOD_LABELS[name]}</option>
                ))}
              </Select>
            </div>
            <div className="space-y-1">
              <Label htmlFor={`${id}-from`} className="text-xs">Starts</Label>
              <Input id={`${id}-from`} type="time" step={1800} value={slot.from} onChange={e => update(index, { from: e.target.value })} />
            </div>
            <div className="space-y-1">
              <Label htmlFor={`${id}-to`} className="text-xs">Ends</Label>
              <Input id={`${id}-to`} type="time" step={1800} value={slot.to} onChange={e => update(index, { to: e.target.value })} />
            </div>
            <Button
              size="sm"
              variant="outline"
              className="col-span-2 sm:col-span-1"
              disabled={slots.length === 1}
              aria-label={`Remove ${label}`}
              onClick={() => onChange(slots.filter((_, i) => i !== index))}
            >
              Remove
            </Button>
          </div>
        );
      })}
      <Button
        size="sm"
        variant="outline"
        onClick={() => onChange(addScheduleSlot(slots))}
        aria-label={`Add a ${title.toLowerCase()} rate period`}
      >
        Add Rate Period
      </Button>
    </fieldset>
  );
}

function PriceRows({
  idPrefix,
  season,
  currency,
  onChange,
}: {
  idPrefix: string;
  season: SeasonDraft;
  currency: string;
  onChange: (rates: SeasonDraft['rates']) => void;
}) {
  const update = (period: TariffPeriodName, patch: Partial<RateDraft>) =>
    onChange({ ...season.rates, [period]: { buy: '', sell: '', ...season.rates[period], ...patch } });
  return (
    <fieldset className="space-y-2">
      <legend className="sr-only">Prices</legend>
      <p className="text-xs text-gray-700 dark:text-gray-300">One price per rate period, in {currency} per kWh.</p>
      {seasonPeriods(season).map(period => {
        const id = `${idPrefix}-${period}`;
        const rate = season.rates[period] ?? { buy: '', sell: '' };
        return (
          <div key={period} role="group" aria-label={`${PERIOD_LABELS[period]} prices`} className="grid grid-cols-[1fr_1fr] gap-2 sm:grid-cols-[1.4fr_1fr_1fr] sm:items-end">
            <p className="col-span-2 text-sm font-medium text-gray-900 sm:col-span-1 sm:pb-2.5 dark:text-white">{PERIOD_LABELS[period]}</p>
            <div className="space-y-1">
              <Label htmlFor={`${id}-buy`} className="text-xs">Buy</Label>
              <Input id={`${id}-buy`} inputMode="decimal" placeholder="0.25" value={rate.buy} onChange={e => update(period, { buy: e.target.value })} />
            </div>
            <div className="space-y-1">
              <Label htmlFor={`${id}-sell`} className="text-xs">Sell</Label>
              <Input id={`${id}-sell`} inputMode="decimal" placeholder="0.00" value={rate.sell} onChange={e => update(period, { sell: e.target.value })} />
            </div>
          </div>
        );
      })}
      <p className="text-xs text-gray-700 dark:text-gray-300">Sell prices estimate export credits. Leave Sell blank for 0.</p>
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
  const stepHeading = 'text-sm font-semibold text-gray-900 dark:text-white';
  return (
    <section aria-label={season.name || `Season ${index + 1}`} className="space-y-4 rounded-lg border border-gray-200 p-3 dark:border-slate-700">
      <div className="space-y-2">
        <h4 className={stepHeading}>Season</h4>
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
      </div>

      <div className="space-y-3 border-t border-gray-100 pt-3 dark:border-slate-800">
        <h4 className={stepHeading}>Schedule</h4>
        <ScheduleRows idPrefix={`${id}-wd`} title="Weekdays" slots={season.weekday} onChange={weekday => onChange({ ...season, weekday })} />
        <label className="flex items-center gap-2 text-sm text-gray-900 dark:text-gray-100">
          <Checkbox
            checked={season.weekendSameAsWeekday}
            onChange={e =>
              onChange({
                ...season,
                weekendSameAsWeekday: e.target.checked,
                // Starting a separate weekend schedule begins from the weekday one.
                weekend: e.target.checked ? season.weekend : season.weekday.map(slot => ({ ...slot })),
              })
            }
          />
          Weekends and holidays use the weekday schedule
        </label>
        {!season.weekendSameAsWeekday && (
          <ScheduleRows idPrefix={`${id}-we`} title="Weekends and holidays" slots={season.weekend} onChange={weekend => onChange({ ...season, weekend })} />
        )}
      </div>

      <div className="space-y-2 border-t border-gray-100 pt-3 dark:border-slate-800">
        <h4 className={stepHeading}>Prices</h4>
        <PriceRows idPrefix={`${id}-price`} season={season} currency={currency} onChange={rates => onChange({ ...season, rates })} />
      </div>
    </section>
  );
}

/** Seasons and rate periods copied from a utility bill. The server checks coverage and overlaps. */
export function ManualRatePlanFields({
  draft,
  currency,
  onChange,
  copySourceName,
  copyNote = null,
  onCopyFromCurrent,
}: {
  draft: ManualPlanDraft;
  currency: string;
  onChange: (draft: ManualPlanDraft) => void;
  /** The plan whose rates "Start from" copies; its dates are never copied. */
  copySourceName: string | null;
  /** Said after a copy changed something, such as rounding times to the half hour. */
  copyNote?: string | null;
  onCopyFromCurrent: () => void;
}) {
  return (
    <div className="space-y-3">
      <p className="text-xs text-gray-700 dark:text-gray-300">
        Copy your plan from your utility bill: set each season’s months, then when each rate period runs, then one price per rate period. Seasons must cover the whole year (leave a day blank for the whole month), and each day’s schedule must cover all 24 hours. An end of 12:00 AM means midnight.
      </p>
      {copySourceName && (
        <Button size="sm" variant="outline" onClick={onCopyFromCurrent}>
          Start from {copySourceName}
        </Button>
      )}
      {copyNote && (
        <p role="status" className="rounded-lg border border-amber-200 bg-amber-50 px-3 py-2 text-xs text-amber-900 dark:border-amber-800 dark:bg-amber-900/20 dark:text-amber-200">
          {copyNote}
        </p>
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
            seasons: [...draft.seasons, emptySeason(`Season ${draft.seasons.length + 1}`)],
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
