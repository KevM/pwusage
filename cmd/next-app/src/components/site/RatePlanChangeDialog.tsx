'use client';

import { useMemo, useReducer, useRef, useState } from 'react';
import type {
  PublicUtilityPlanDTO,
  SiteTariffsTimelineResponse,
  TariffPeriodDTO,
  TariffSelectionCommitResponse,
  TariffSelectionRequest,
  TariffSelectionScope,
} from '@/lib/tariff-contract';
import type { RatePlanClient } from '@/lib/rate-plan-client';
import {
  EMPTY_DATES,
  allDayManualDraft,
  canVerifyAgainstBill,
  dateBounds,
  datesProblem,
  draftDates,
  hasMinuteBoundaries,
  manualDraftFromSeasons,
  parseFixedComparisonDraft,
  parseManualDraft,
  reviewReducer,
  type DateDraft,
  type FixedComparisonDraft,
  type ManualPlanDraft,
  type TimelineGap,
} from '@/lib/rate-plan-editor';
import { publicPlanAvailability, rangeLabel } from '@/lib/rate-plan-presentation';
import { useDeferredCommit } from '@/lib/use-deferred-commit';
import { Button } from '@/components/ui/Button';
import { Dialog } from '@/components/ui/Dialog';
import { Input, Label, Radio } from '@/components/ui/Form';
import { FixedComparisonFields, ManualRatePlanFields } from './ManualRatePlanFields';
import { PublicPlanChooser } from './PublicPlanChooser';
import { RatePlanReviewPanel } from './RatePlanReviewPanel';

export type RatePlanEditorIntent =
  | { kind: 'change'; scope: TariffSelectionScope }
  | { kind: 'fill_gap'; scope: TariffSelectionScope; gap: TimelineGap }
  | { kind: 'restore'; period: TariffPeriodDTO };

type Method = 'public' | 'manual';

interface RatePlanChangeDialogProps {
  timeline: SiteTariffsTimelineResponse;
  intent: RatePlanEditorIntent;
  client: RatePlanClient;
  onClose: () => void;
  onApplied: (response: TariffSelectionCommitResponse, request: TariffSelectionRequest) => void;
  /** A country or utility the owner chose here; it reloads the plans on offer. */
  onTimelineUpdated: (timeline: SiteTariffsTimelineResponse) => void;
  /** Today in the site's time zone; injectable for tests. */
  now?: Date;
}

const isDateOrEmpty = (value: string) => value === '' || /^\d{4}-\d{2}-\d{2}$/.test(value);

function dialogTitle(intent: RatePlanEditorIntent): string {
  if (intent.kind === 'restore') return 'Restore Tesla Plan';
  if (intent.kind === 'fill_gap') return intent.scope === 'actual' ? 'Fill Gap in Your Rate Plan' : 'Fill Gap in Fixed Comparison Plan';
  return intent.scope === 'actual' ? 'Change Rate Plan' : 'Change Fixed Comparison Plan';
}

function intro(intent: RatePlanEditorIntent): string {
  if (intent.kind === 'restore') {
    return `Puts back the Tesla plan that ${intent.period.name} replaced, for the dates you choose. Your Powerwall isn’t changed.`;
  }
  const scope = intent.kind === 'change' || intent.kind === 'fill_gap' ? intent.scope : 'actual';
  return scope === 'actual'
    ? 'Choose when the plan applies, then pick it. You’ll review every change before it’s saved. This changes PWUsage bills and savings, not your Powerwall.'
    : 'Choose when the fixed comparison plan applies, then pick it. You’ll review every change before it’s saved. It never changes the plan for your energy.';
}

/** Dates and a plan, then the server's review, then one apply. Cancel saves nothing. */
export function RatePlanChangeDialog({ timeline, intent, client, onClose, onApplied, onTimelineUpdated, now }: RatePlanChangeDialogProps) {
  const scope: TariffSelectionScope = intent.kind === 'restore' ? 'actual' : intent.scope;
  const bounds = useMemo(() => dateBounds(timeline.timezone, now), [timeline.timezone, now]);
  const availability = publicPlanAvailability(timeline);
  const [dates, setDatesState] = useState<DateDraft>(EMPTY_DATES);
  const [method, setMethodState] = useState<Method>(availability.kind === 'outside_us' ? 'manual' : 'public');
  const [publicPlan, setPublicPlanState] = useState<PublicUtilityPlanDTO | null>(null);
  const [manual, setManualState] = useState<ManualPlanDraft>(allDayManualDraft);
  const [fixed, setFixedState] = useState<FixedComparisonDraft>({ name: '', buy: '', sell: '' });
  const [problem, setProblem] = useState<string | null>(null);
  const [copyNote, setCopyNote] = useState<string | null>(null);
  const [review, dispatch] = useReducer(reviewReducer, { phase: 'idle' });
  const reviewButtonRef = useRef<HTMLButtonElement>(null);

  // Every edit to the draft discards any review, so a changed draft always needs a new preview.
  const edited = () => {
    setProblem(null);
    dispatch({ type: 'reset' });
  };
  const setDates = (next: DateDraft) => {
    setDatesState(next);
    edited();
  };
  const setMethod = (next: Method) => {
    setMethodState(next);
    edited();
  };
  const setPublicPlan = (next: PublicUtilityPlanDTO | null) => {
    setPublicPlanState(next);
    edited();
  };
  const setManual = (next: ManualPlanDraft) => {
    setManualState(next);
    edited();
  };
  const setFixed = (next: FixedComparisonDraft) => {
    setFixedState(next);
    edited();
  };

  const startField = useDeferredCommit(dates.start, value => setDates({ ...dates, start: value }), isDateOrEmpty);
  const validDates = draftDates(dates, bounds);
  const currentPlan = timeline.periods.find(p => p.isCurrentToday) ?? timeline.periods[0] ?? null;

  const buildRequest = (): { request: TariffSelectionRequest } | { problem: string } => {
    const range = draftDates(dates, bounds);
    if (!range) return { problem: datesProblem(dates, bounds) ?? 'Choose the dates.' };
    const base = { scope, effectiveFrom: range.from, effectiveTo: range.to };
    if (intent.kind === 'restore') {
      return { request: { ...base, candidate: { kind: 'restore_tesla', originalSelectionId: intent.period.selectionId as number } } };
    }
    if (method === 'public') {
      if (!publicPlan) return { problem: 'Choose a plan.' };
      return { request: { ...base, candidate: { kind: 'public', label: publicPlan.label } } };
    }
    const parsed = scope === 'reference' ? parseFixedComparisonDraft(fixed) : parseManualDraft(manual);
    if (!parsed.ok) return { problem: parsed.problem };
    return { request: { ...base, candidate: { kind: 'manual', name: parsed.name, seasons: parsed.seasons } } };
  };

  const built = review.phase === 'idle' ? null : review.request;

  const startReview = async () => {
    const result = buildRequest();
    if ('problem' in result) {
      setProblem(result.problem);
      return;
    }
    const { request } = result;
    dispatch({ type: 'previewStarted', request });
    const preview = await client.previewSelection(request);
    if (preview.ok) dispatch({ type: 'previewLoaded', request, preview: preview.data });
    else dispatch({ type: 'previewFailed', request, message: preview.message });
  };

  const apply = async () => {
    if (review.phase !== 'reviewing') return;
    const { request, preview, verified } = review;
    dispatch({ type: 'applyStarted' });
    const result = await client.commitSelection({
      ...request,
      expectedReviewHash: preview.reviewHash,
      verifiedAgainstBill: canVerifyAgainstBill(request) && verified,
    });
    if (result.ok) onApplied(result.data, request);
    else if ('stale' in result) dispatch({ type: 'applyStale', preview: result.stale });
    else dispatch({ type: 'applyFailed', message: result.message });
  };

  const backToEdit = () => {
    dispatch({ type: 'reset' });
    queueMicrotask(() => reviewButtonRef.current?.focus());
  };

  const applying = review.phase === 'applying';
  const suggested =
    intent.kind === 'fill_gap' && intent.gap.from
      ? { from: intent.gap.from, to: intent.gap.to, label: 'Missing dates' }
      : intent.kind === 'restore'
        ? { from: intent.period.effectiveFrom, to: intent.period.effectiveTo, label: `${intent.period.name} covers` }
        : null;

  return (
    <Dialog onClose={onClose} labelledBy="rate-plan-change-title" dismissible={!applying} className="max-w-3xl p-4 sm:p-6">
      <div className="space-y-4">
        <div className="flex items-start justify-between gap-3 border-b border-gray-100 pb-3 dark:border-slate-800">
          <h2 id="rate-plan-change-title" className="text-lg font-semibold text-gray-900 dark:text-white">
            {dialogTitle(intent)}
          </h2>
          <Button variant="outline" size="sm" onClick={onClose} disabled={applying}>
            Cancel
          </Button>
        </div>

        {(review.phase === 'reviewing' || review.phase === 'applying') && built ? (
          <RatePlanReviewPanel review={review} request={built} dispatch={dispatch} onApply={apply} onEdit={backToEdit} />
        ) : (
          <div className="space-y-5">
            <p className="text-sm text-gray-800 dark:text-gray-200">{intro(intent)}</p>

            <fieldset className="space-y-3">
              <legend className="text-sm font-semibold text-gray-900 dark:text-white">Effective Dates</legend>
              {suggested && (
                <div className="flex flex-col gap-2 rounded-lg border border-dashed border-gray-300 px-3 py-2 text-xs text-gray-800 sm:flex-row sm:items-center sm:justify-between dark:border-slate-700 dark:text-gray-200">
                  <span>
                    {suggested.label} {rangeLabel(suggested.from, suggested.to)}
                  </span>
                  <Button
                    size="sm"
                    variant="outline"
                    onClick={() =>
                      setDates({
                        start: suggested.from,
                        endChoice: suggested.to ? 'date' : 'ongoing',
                        endDate: suggested.to ?? '',
                      })
                    }
                  >
                    Use These Dates
                  </Button>
                </div>
              )}
              <div className="grid gap-3 sm:grid-cols-2">
                <div className="space-y-1">
                  <Label htmlFor="rate-plan-start">Starts</Label>
                  <Input id="rate-plan-start" type="date" min={bounds.min} max={bounds.maxStart} {...startField} />
                </div>
                <fieldset className="space-y-1">
                  <legend className="text-sm font-medium text-gray-700 dark:text-gray-300">Ends</legend>
                  <div className="flex flex-wrap gap-4 pt-2 text-sm text-gray-900 dark:text-gray-100">
                    <label className="flex items-center gap-2">
                      <Radio checked={dates.endChoice === 'ongoing'} onChange={() => setDates({ ...dates, endChoice: 'ongoing' })} />
                      Ongoing
                    </label>
                    <label className="flex items-center gap-2">
                      <Radio checked={dates.endChoice === 'date'} onChange={() => setDates({ ...dates, endChoice: 'date' })} />
                      On a date
                    </label>
                  </div>
                </fieldset>
              </div>
              {dates.endChoice === 'date' && (
                <div className="space-y-1 sm:w-1/2">
                  <Label htmlFor="rate-plan-end">End date</Label>
                  <Input
                    id="rate-plan-end"
                    type="date"
                    min={dates.start || bounds.min}
                    value={dates.endDate}
                    onChange={event => setDates({ ...dates, endDate: event.target.value })}
                  />
                </div>
              )}
              <p className="text-xs text-gray-700 dark:text-gray-300">
                Use the dates on your utility bill, on your home’s calendar ({timeline.timezone}). You can choose a date in the past.
              </p>
            </fieldset>

            {intent.kind !== 'restore' && (
              <>
                <fieldset className="space-y-2">
                  <legend className="text-sm font-semibold text-gray-900 dark:text-white">Plan</legend>
                  <div className="flex flex-wrap gap-4 text-sm text-gray-900 dark:text-gray-100">
                    <label className="flex items-center gap-2">
                      <Radio checked={method === 'public'} onChange={() => setMethod('public')} />
                      Public utility plan
                    </label>
                    <label className="flex items-center gap-2">
                      <Radio checked={method === 'manual'} onChange={() => setMethod('manual')} />
                      Enter rates myself
                    </label>
                  </div>
                </fieldset>
                {method === 'public' ? (
                  <PublicPlanChooser
                    timeline={timeline}
                    scope={scope}
                    startDate={validDates?.from ?? null}
                    selectedLabel={publicPlan?.label ?? null}
                    onSelect={setPublicPlan}
                    client={client}
                    onTimelineUpdated={onTimelineUpdated}
                  />
                ) : scope === 'reference' ? (
                  <FixedComparisonFields draft={fixed} currency={timeline.currency} onChange={setFixed} />
                ) : (
                  <ManualRatePlanFields
                    draft={manual}
                    currency={timeline.currency}
                    onChange={setManual}
                    copySourceName={currentPlan?.name ?? null}
                    copyNote={copyNote}
                    onCopyFromCurrent={() => {
                      if (!currentPlan) return;
                      setManual(manualDraftFromSeasons(currentPlan.name, currentPlan.seasons));
                      setCopyNote(
                        hasMinuteBoundaries(currentPlan.seasons)
                          ? `Times in ${currentPlan.name} that aren’t on the half hour were rounded down, since plans you enter use half-hour periods. Check them against your bill.`
                          : null
                      );
                    }}
                  />
                )}
              </>
            )}

            {review.phase === 'loading' && (
              <p role="status" className="text-sm text-gray-700 dark:text-gray-300">Preparing your review…</p>
            )}
            {review.phase === 'failed' && (
              <p role="alert" className="rounded-lg border border-red-200 bg-red-50 px-3 py-2 text-sm text-red-900 dark:border-red-800 dark:bg-red-900/20 dark:text-red-200">
                Couldn’t prepare the review. {review.message}
              </p>
            )}
            {problem && (
              <p role="alert" className="text-sm text-red-700 dark:text-red-300">{problem}</p>
            )}

            <div className="flex flex-col-reverse gap-2 border-t border-gray-100 pt-3 sm:flex-row sm:justify-end dark:border-slate-800">
              <Button variant="outline" onClick={onClose}>
                Cancel
              </Button>
              <Button ref={reviewButtonRef} onClick={startReview} disabled={review.phase === 'loading'} aria-busy={review.phase === 'loading' || undefined}>
                Review Change
              </Button>
            </div>
          </div>
        )}
      </div>
    </Dialog>
  );
}
