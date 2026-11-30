'use client';

import { useEffect, useRef } from 'react';
import type {
  TariffAlignedSeasonComparison,
  TariffAlignedTimeRow,
  TariffReviewAffectedInterval,
  TariffReviewPlanSnapshot,
  TariffSelectionPreviewResponse,
  TariffSelectionRequest,
} from '@/lib/tariff-contract';
import { canApplyReview, canVerifyAgainstBill, type ReviewAction, type ReviewState } from '@/lib/rate-plan-editor';
import {
  ACKNOWLEDGEMENT_LABEL,
  POWERWALL_WARNING,
  REFERENCE_NOTE,
  REFRESHED_NOTICE,
  VERIFICATION_LABEL,
  fallbackNote,
  intervalHeadline,
  keepsPlanLine,
  rangeLabel,
  rateChange,
  recalculationNote,
  restorationNote,
  revisionLabel,
  scopeLabel,
  seasonLabel,
  sourceLabel,
  timeLabel,
  verificationLabel,
} from '@/lib/rate-plan-presentation';
import { Button } from '@/components/ui/Button';
import { Checkbox } from '@/components/ui/Form';

type ActiveReview = Extract<ReviewState, { phase: 'reviewing' | 'applying' }>;

interface RatePlanReviewPanelProps {
  review: ActiveReview;
  request: TariffSelectionRequest;
  dispatch: (action: ReviewAction) => void;
  onApply: () => void;
  onEdit: () => void;
}

function PlanLine({ title, plan }: { title: string; plan: TariffReviewPlanSnapshot | null }) {
  const verified = plan ? verificationLabel(plan.verification) : null;
  return (
    <div className="flex flex-col gap-0.5 sm:flex-row sm:items-baseline sm:justify-between sm:gap-4">
      <dt className="text-gray-700 dark:text-gray-300">{title}</dt>
      <dd className="sm:text-right">
        <span className="font-medium text-gray-900 dark:text-white">{plan?.name ?? 'No plan'}</span>
        {plan && (
          <span className="block text-xs text-gray-700 dark:text-gray-300">
            {[sourceLabel(plan.source), ...(verified ? [verified] : [])].join(' · ')}
          </span>
        )}
      </dd>
    </div>
  );
}

function RateRow({ row, currency }: { row: TariffAlignedTimeRow; currency: string }) {
  const usage = rateChange(row.before, row.after, 'buyRate', currency);
  const production = rateChange(row.before, row.after, 'sellRate', currency);
  const changedClass = 'font-semibold text-amber-800 dark:text-amber-300';
  return (
    <tr className="align-top">
      <th scope="row" className="py-1 pr-3 text-left font-normal tabular-nums text-gray-700 dark:text-gray-300 whitespace-nowrap">
        {timeLabel(row)}
      </th>
      <td className={`py-1 pr-3 tabular-nums ${row.buyRateChanged ? changedClass : 'text-gray-900 dark:text-gray-100'}`}>
        {row.buyRateChanged && <span className="sr-only">Changes: </span>}
        {usage}
      </td>
      <td className={`py-1 tabular-nums ${row.sellRateChanged ? changedClass : 'text-gray-900 dark:text-gray-100'}`}>
        {row.sellRateChanged && <span className="sr-only">Changes: </span>}
        {production}
      </td>
    </tr>
  );
}

function DayRows({ title, rows, currency }: { title: string; rows: TariffAlignedTimeRow[]; currency: string }) {
  if (rows.length === 0) return null;
  return (
    <div className="overflow-x-auto">
      <table className="w-full min-w-[28rem] text-xs">
        <caption className="pb-1 text-left text-xs font-semibold text-gray-700 dark:text-gray-300">{title}</caption>
        <thead>
          <tr className="text-left text-gray-700 dark:text-gray-300">
            <th scope="col" className="pb-1 pr-3 font-medium">Time</th>
            <th scope="col" className="pb-1 pr-3 font-medium">Usage rate</th>
            <th scope="col" className="pb-1 font-medium">Production rate</th>
          </tr>
        </thead>
        <tbody>
          {rows.map((row, index) => (
            <RateRow key={index} row={row} currency={currency} />
          ))}
        </tbody>
      </table>
    </div>
  );
}

function SeasonComparison({ season, currency }: { season: TariffAlignedSeasonComparison; currency: string }) {
  return (
    <div className="space-y-2 border-t border-gray-200 pt-2 dark:border-slate-700">
      <p className="text-sm font-medium text-gray-900 dark:text-white">{seasonLabel(season)}</p>
      <DayRows title="Weekdays" rows={season.weekdayRows} currency={currency} />
      <DayRows title="Weekends" rows={season.weekendRows} currency={currency} />
    </div>
  );
}

function IntervalSection({ interval, currency }: { interval: TariffReviewAffectedInterval; currency: string }) {
  const keeps = keepsPlanLine(interval);
  const notes = [fallbackNote(interval), restorationNote(interval.restoration)].filter((n): n is string => !!n);
  return (
    <section className="space-y-3 rounded-lg border border-gray-200 p-3 dark:border-slate-700">
      <header>
        <h4 className="text-sm font-semibold text-gray-900 dark:text-white">
          {rangeLabel(interval.effectiveFrom, interval.effectiveTo)}
        </h4>
        <p className="text-xs text-gray-700 dark:text-gray-300">{intervalHeadline(interval)}</p>
      </header>
      {keeps ? (
        <p className="text-sm text-gray-800 dark:text-gray-200">{keeps}</p>
      ) : (
        <dl className="space-y-2 text-sm">
          <PlanLine title="Before" plan={interval.before} />
          <PlanLine title="After" plan={interval.after} />
        </dl>
      )}
      {notes.map(note => (
        <p key={note} className="text-xs text-gray-700 dark:text-gray-300">{note}</p>
      ))}
      {interval.kind !== 'restore_unavailable' && (
        <>
          {!interval.hasRateChanges && !interval.hasPeriodNameChanges && interval.before !== null && (
            <p className="text-xs text-gray-700 dark:text-gray-300">Rates and time periods are the same.</p>
          )}
          {interval.seasons.map((season, index) => (
            <SeasonComparison key={index} season={season} currency={currency} />
          ))}
        </>
      )}
    </section>
  );
}

function Summary({ preview }: { preview: TariffSelectionPreviewResponse }) {
  const candidate = preview.candidatePlan;
  return (
    <section aria-label="Change" className="space-y-2 rounded-lg bg-gray-50 p-3 text-sm dark:bg-slate-800/60">
      <dl className="grid grid-cols-[auto_1fr] gap-x-4 gap-y-1">
        <dt className="text-gray-700 dark:text-gray-300">Dates</dt>
        <dd className="text-gray-900 dark:text-white">{rangeLabel(preview.effectiveFrom, preview.effectiveTo)}</dd>
        <dt className="text-gray-700 dark:text-gray-300">Plan</dt>
        <dd className="text-gray-900 dark:text-white">{scopeLabel(preview.scope)}</dd>
      </dl>
      {candidate && (
        <div>
          <p className="font-semibold text-gray-900 dark:text-white">{candidate.name}</p>
          <p className="text-xs text-gray-700 dark:text-gray-300">
            {[sourceLabel(candidate.source), ...(candidate.revisionStart ? [revisionLabel(candidate.revisionStart)] : [])].join(' · ')}
          </p>
        </div>
      )}
      <p className="text-xs text-gray-700 dark:text-gray-300">
        Rates are per {preview.unit} in {preview.currency}, on your home’s calendar ({preview.timezone}).
      </p>
    </section>
  );
}

/**
 * The server's before-and-after review of one exact request. Nothing is saved until the owner
 * acknowledges it and applies; checking against a bill is a separate, optional choice.
 */
export function RatePlanReviewPanel({ review, request, dispatch, onApply, onEdit }: RatePlanReviewPanelProps) {
  const { preview } = review;
  const headingRef = useRef<HTMLHeadingElement>(null);
  const applying = review.phase === 'applying';
  const isRestoration = request.candidate.kind === 'restore_tesla';
  const verifiable = canVerifyAgainstBill(request);
  const canApply = canApplyReview(review, request);

  // A fresh or refreshed review moves focus to its heading so a screen reader starts at the top.
  useEffect(() => {
    headingRef.current?.focus();
  }, [preview.reviewHash]);

  return (
    <div className="space-y-4">
      <h3 ref={headingRef} tabIndex={-1} className="text-base font-semibold text-gray-900 outline-none dark:text-white">
        Review Change
      </h3>
      {review.refreshed && (
        <p role="status" className="rounded-lg border border-amber-200 bg-amber-50 px-3 py-2 text-xs text-amber-900 dark:border-amber-800 dark:bg-amber-900/20 dark:text-amber-200">
          {REFRESHED_NOTICE}
        </p>
      )}
      <Summary preview={preview} />
      {preview.affectedIntervals.map((interval, index) => (
        <IntervalSection key={`${interval.effectiveFrom}-${index}`} interval={interval} currency={preview.currency} />
      ))}
      {preview.unchangedOutsidePeriods.length > 0 && (
        <section className="space-y-1 text-sm">
          <h4 className="font-semibold text-gray-900 dark:text-white">Stays the Same</h4>
          <ul className="space-y-1">
            {preview.unchangedOutsidePeriods.map((period, index) => (
              <li key={index}>
                <span className="text-gray-900 dark:text-white">{period.plan.name}</span>
                <span className="block text-xs text-gray-700 dark:text-gray-300">{rangeLabel(period.effectiveFrom, period.effectiveTo)}</span>
              </li>
            ))}
          </ul>
        </section>
      )}
      <section className="space-y-1.5 text-xs text-gray-800 dark:text-gray-200">
        <p>{recalculationNote(preview)}</p>
        {preview.holidaysUseWeekendSchedule && <p>Holidays use the weekend schedule.</p>}
        {preview.approximationNotes.map(note => (
          <p key={`${note.kind}-${note.message}`}>{note.message}</p>
        ))}
        <p className="rounded-lg border border-amber-200 bg-amber-50 px-3 py-2 text-amber-900 dark:border-amber-800 dark:bg-amber-900/20 dark:text-amber-200">
          {preview.scope === 'actual' ? POWERWALL_WARNING : REFERENCE_NOTE}
        </p>
      </section>
      <fieldset className="space-y-2 border-t border-gray-100 pt-3 text-sm dark:border-slate-800">
        <legend className="sr-only">Confirm</legend>
        <label className="flex items-start gap-2 text-gray-900 dark:text-gray-100">
          <Checkbox
            className="mt-0.5"
            checked={review.acknowledged}
            onChange={event => dispatch({ type: 'setAcknowledged', value: event.target.checked })}
          />
          <span>{ACKNOWLEDGEMENT_LABEL}</span>
        </label>
        {verifiable && (
          <label className="flex items-start gap-2 text-gray-900 dark:text-gray-100">
            <Checkbox
              className="mt-0.5"
              checked={review.verified}
              onChange={event => dispatch({ type: 'setVerified', value: event.target.checked })}
            />
            <span>
              {VERIFICATION_LABEL}
              <span className="block text-xs text-gray-700 dark:text-gray-300">Optional. Records that you checked; leave it off if you haven’t.</span>
            </span>
          </label>
        )}
      </fieldset>
      {review.applyError && (
        <p role="alert" className="rounded-lg border border-red-200 bg-red-50 px-3 py-2 text-xs text-red-900 dark:border-red-800 dark:bg-red-900/20 dark:text-red-200">
          {review.applyError}
        </p>
      )}
      <p className="text-xs text-gray-700 dark:text-gray-300">
        {isRestoration && !preview.restoration.canApplyRestoration
          ? 'There’s no saved Tesla plan to restore for these dates.'
          : 'Applying saves this change in PWUsage only.'}
      </p>
      <div className="flex flex-col-reverse gap-2 sm:flex-row sm:justify-end">
        <Button variant="outline" onClick={onEdit} disabled={applying}>
          Edit Change
        </Button>
        <Button onClick={onApply} disabled={!canApply || applying} aria-busy={applying || undefined}>
          {applying ? 'Applying…' : 'Apply Change'}
        </Button>
      </div>
    </div>
  );
}
