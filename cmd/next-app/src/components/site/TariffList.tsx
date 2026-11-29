'use client';

import { Fragment, useEffect, useMemo, useRef, useState } from 'react';
import type {
  SiteTariffsTimelineResponse,
  TariffPeriodDTO,
  TariffSelectionCommitResponse,
  TariffSelectionRequest,
  TimePeriodWindowInput,
} from '@/lib/tariff-contract';
import { createRatePlanClient, type RatePlanClient } from '@/lib/rate-plan-client';
import { PERIOD_LABELS, dateBounds, formatCalendarDate, timelineGaps, type TimelineGap } from '@/lib/rate-plan-editor';
import {
  FIXED_COMPARISON_FOOTER,
  RESTORE_ACTION_TITLE,
  TESLA_SYNC_POST_APPLY_PROMPT,
  TESLA_SYNC_SEPARATE_NOTE,
  TESLA_SYNC_TITLE,
  canRestoreTesla,
  chooserLabel,
  formatRate,
  lastTeslaSyncLabel,
  monthAbbreviation,
  offersTeslaSyncAfterApplying,
  rangeLabel,
  sourceLabel,
  timeLabel,
  verificationLabel,
} from '@/lib/rate-plan-presentation';
import { Card, CardHeader, CardTitle, CardContent } from '@/components/ui/Card';
import { Table, TableBody, TableCell, TableHead, TableHeader, TableRow } from '@/components/ui/Table';
import { Button } from '@/components/ui/Button';
import { AiRatePlanHandoffModal } from './AiRatePlanHandoffModal';
import { RatePlanChangeDialog, type RatePlanEditorIntent } from './RatePlanChangeDialog';
import { TeslaSyncDialog } from './TeslaSyncDialog';

function formatDay(iso: string): string {
  return new Date(iso).toLocaleDateString('en-US', { month: 'short', day: 'numeric', year: 'numeric', timeZone: 'UTC' });
}

/** Says which plan is newer, matching the iOS banner. */
export function teslaDivergenceCopy(sync: SiteTariffsTimelineResponse['teslaSync']): { title: string; detail: string } {
  const planName = sync.latestTariffName ? `"${sync.latestTariffName}"` : 'Its plan';
  const ours = sync.activeManualUpdatedAt ? Date.parse(sync.activeManualUpdatedAt) : NaN;
  const theirs = sync.latestUpdatedAt ? Date.parse(sync.latestUpdatedAt) : NaN;
  if (!Number.isNaN(ours) && !Number.isNaN(theirs)) {
    return ours >= theirs
      ? { title: "Your custom plan is newer than Tesla's", detail: `${planName} in your Tesla account hasn't changed since ${formatDay(sync.latestUpdatedAt as string)}.` }
      : { title: 'Tesla changed its plan after your custom plan', detail: `${planName} was updated in your Tesla account on ${formatDay(sync.latestUpdatedAt as string)}; yours was saved ${formatDay(sync.activeManualUpdatedAt as string)}.` };
  }
  return { title: "Tesla's plan differs from your custom plan", detail: `${planName} is saved in your Tesla account.` };
}

interface TariffListProps {
  timeline: SiteTariffsTimelineResponse | null;
  onRefresh: () => Promise<void>;
  refreshLoading: boolean;
  refreshStatus: { type: 'success' | 'error'; message: string } | null;
  onRetryReattribution?: () => Promise<void>;
  retryLoading?: boolean;
  onTimelineUpdated?: (next: SiteTariffsTimelineResponse) => void;
  /** Injected in tests; defaults to the site's rate plan routes. */
  client?: RatePlanClient;
  /** Today's date source; injected in tests. */
  now?: Date;
}

function formatSeasonRange(fromMonth: number, toMonth: number): string {
  if (fromMonth === 1 && toMonth === 12) return 'Jan – Dec';
  return `${monthAbbreviation(fromMonth)} – ${monthAbbreviation(toMonth)}`;
}

/** Who chose and who verified, separate from where the plan came from. */
function provenanceParts(period: TariffPeriodDTO): string[] {
  const parts: string[] = [];
  const chooser = chooserLabel(period.choiceKind, period.updatedBy);
  if (chooser) parts.push(chooser);
  // An AI import already says where it came from in its source badge.
  else if (period.updatedBy && period.candidateKind !== 'ai_handoff') {
    parts.push(period.updatedBy.isCurrentUser ? 'Edited by you' : period.updatedBy.email ? `Edited by ${period.updatedBy.email}` : 'Edited by former member');
  }
  const verified = verificationLabel(period.verification);
  if (verified) parts.push(verified);
  return parts;
}

function SourceBadge({ period }: { period: TariffPeriodDTO }) {
  const tone =
    period.source === 'manual'
      ? 'bg-emerald-100 dark:bg-emerald-900/30 text-emerald-800 dark:text-emerald-200'
      : period.source === 'estimated'
        ? 'bg-orange-100 dark:bg-orange-900/30 text-orange-800 dark:text-orange-200'
        : 'bg-gray-100 dark:bg-slate-800 text-gray-700 dark:text-gray-300';
  return (
    <span className={`inline-flex items-center rounded-full px-2.5 py-0.5 text-xs font-medium ${tone}`}>
      {sourceLabel(period.source, period.candidateKind)}
    </span>
  );
}

function SeasonTable({ season, currency }: { season: TariffPeriodDTO['seasons'][number]; currency: string }) {
  const rows: Array<{ key: string; days: string; window: TimePeriodWindowInput }> = [
    ...season.weekdayPeriods.map((window, i) => ({ key: `wd-${i}`, days: 'Mon – Fri', window })),
    ...season.weekendPeriods.map((window, i) => ({ key: `we-${i}`, days: 'Sat – Sun', window })),
  ];
  return (
    <div className="rounded-lg border border-gray-200 dark:border-slate-700 overflow-hidden">
      <div className="flex items-center justify-between bg-gray-50 dark:bg-slate-800/60 px-4 py-2 border-b border-gray-200 dark:border-slate-700">
        <span className="text-sm font-medium text-gray-900 dark:text-white">{season.name}</span>
        <span className="text-xs text-gray-600 dark:text-gray-300">{formatSeasonRange(season.fromMonth, season.toMonth)}</span>
      </div>
      <div className="overflow-x-auto">
        <Table>
          <TableHeader>
            <TableRow className="bg-gray-100/70 dark:bg-slate-800/40">
              <TableHead className="pl-4 text-gray-700 dark:text-gray-300">Rate Period</TableHead>
              <TableHead className="text-gray-700 dark:text-gray-300">Time</TableHead>
              <TableHead className="text-gray-700 dark:text-gray-300">Days</TableHead>
              <TableHead className="text-gray-700 dark:text-gray-300">Buy</TableHead>
              <TableHead className="pr-4 text-gray-700 dark:text-gray-300">Sell</TableHead>
            </TableRow>
          </TableHeader>
          <TableBody className="divide-y divide-gray-100 dark:divide-slate-800">
            {rows.map(({ key, days, window }) => (
              <TableRow key={key}>
                <TableCell className="pl-4 font-medium">{PERIOD_LABELS[window.touName] ?? window.touName}</TableCell>
                <TableCell className="text-gray-700 dark:text-gray-300">{timeLabel(window)}</TableCell>
                <TableCell className="text-gray-700 dark:text-gray-300">{days}</TableCell>
                <TableCell className="text-red-700 dark:text-red-400">{formatRate(window.buyRate, currency)}</TableCell>
                <TableCell className="pr-4 text-green-700 dark:text-green-400">{formatRate(window.sellRate, currency)}</TableCell>
              </TableRow>
            ))}
          </TableBody>
        </Table>
      </div>
    </div>
  );
}

function PlanCard({
  period,
  currency,
  action,
}: {
  period: TariffPeriodDTO;
  currency: string;
  action?: React.ReactNode;
}) {
  const metadata = [rangeLabel(period.effectiveFrom, period.effectiveTo), ...provenanceParts(period)];
  return (
    <Card className="border-gray-200 dark:border-slate-700 shadow-sm">
      <CardHeader
        className="pb-3 border-b border-gray-100 dark:border-slate-800"
        action={
          <div className="flex flex-wrap items-center gap-2">
            {period.isCurrentToday && (
              <span className="inline-flex items-center rounded-full bg-green-100 dark:bg-green-900/30 px-2.5 py-0.5 text-xs font-medium text-green-800 dark:text-green-200">
                Active today
              </span>
            )}
            <SourceBadge period={period} />
          </div>
        }
      >
        <div className="space-y-1">
          <CardTitle className="text-lg font-semibold">{period.name}</CardTitle>
          <p className="text-xs text-gray-600 dark:text-gray-300">{metadata.join(' · ')}</p>
        </div>
      </CardHeader>
      <CardContent className="pt-4 space-y-4">
        {period.seasons.map(season => (
          <SeasonTable key={`${period.periodId}-${season.name}-${season.fromMonth}`} season={season} currency={currency} />
        ))}
        {action && <div className="flex flex-wrap justify-end gap-2">{action}</div>}
      </CardContent>
    </Card>
  );
}

function GapRow({ gap, text, onFill }: { gap: TimelineGap; text: string; onFill: () => void }) {
  const range = gap.from ? rangeLabel(gap.from, gap.to) : null;
  return (
    <div className="flex flex-col gap-2 rounded-lg border border-dashed border-gray-300 dark:border-slate-700 bg-gray-50/70 dark:bg-slate-900/40 px-4 py-2 text-xs text-gray-700 dark:text-gray-300 sm:flex-row sm:items-center sm:justify-between">
      <span>{range ? `${range} · ${text}` : text}</span>
      <Button size="sm" variant="outline" onClick={onFill} aria-label={range ? `Fill gap, ${range}` : 'Fill gap'}>
        Fill Gap
      </Button>
    </div>
  );
}

/** A flat comparison plan reads as one price; anything else shows its full schedule. */
function flatRate(period: TariffPeriodDTO): { buy: number; sell: number } | null {
  const windows = period.seasons.flatMap(s => [...s.weekdayPeriods, ...s.weekendPeriods]);
  if (windows.length === 0) return null;
  const { buyRate, sellRate } = windows[0];
  return windows.every(w => w.buyRate === buyRate && w.sellRate === sellRate) ? { buy: buyRate, sell: sellRate } : null;
}

function ReferenceRow({ period, currency }: { period: TariffPeriodDTO; currency: string }) {
  const flat = flatRate(period);
  return (
    <li className="space-y-1 rounded-lg border border-gray-200 px-4 py-3 dark:border-slate-700">
      <div className="flex flex-wrap items-center justify-between gap-2">
        <span className="font-medium text-gray-900 dark:text-white">{period.name}</span>
        <SourceBadge period={period} />
      </div>
      <p className="text-xs text-gray-600 dark:text-gray-300">
        {[rangeLabel(period.effectiveFrom, period.effectiveTo), ...provenanceParts(period)].join(' · ')}
      </p>
      {flat ? (
        <p className="text-sm tabular-nums text-gray-900 dark:text-gray-100">
          {formatRate(flat.buy, currency)} / kWh · Export credit {formatRate(flat.sell, currency)} / kWh
        </p>
      ) : (
        <div className="space-y-2 pt-1">
          {period.seasons.map(season => (
            <SeasonTable key={`${period.periodId}-${season.name}-${season.fromMonth}`} season={season} currency={currency} />
          ))}
        </div>
      )}
    </li>
  );
}

export function TariffList({
  timeline,
  onRefresh,
  refreshLoading,
  refreshStatus,
  onRetryReattribution,
  retryLoading = false,
  onTimelineUpdated,
  client: injectedClient,
  now,
}: TariffListProps) {
  const [aiModalOpen, setAiModalOpen] = useState(false);
  const [editor, setEditor] = useState<RatePlanEditorIntent | null>(null);
  const [teslaSyncOpen, setTeslaSyncOpen] = useState(false);
  const [savedNotice, setSavedNotice] = useState<string | null>(null);
  const [offerTeslaSync, setOfferTeslaSync] = useState(false);
  const siteId = timeline?.siteId ?? '';
  const client = useMemo(() => injectedClient ?? createRatePlanClient(siteId), [injectedClient, siteId]);
  const currency = timeline?.currency || 'USD';
  const periods = timeline?.periods ?? [];
  const referencePeriods = timeline?.referencePeriods ?? [];
  const reattribution = timeline?.reattribution ?? null;
  const differsFromManual = timeline?.teslaSync.differsFromActiveManual ?? false;
  const today = timeline ? dateBounds(timeline.timezone, now).today : '';
  const gaps = timeline ? timelineGaps(periods, today) : [];
  const referenceGaps = timeline ? timelineGaps(referencePeriods, today) : [];
  const updateTimeline = (next: SiteTariffsTimelineResponse) => onTimelineUpdated?.(next);

  // A send Tesla hadn't confirmed: check Tesla once, quietly, so the answer shows without a manual check.
  const pulledForUnconfirmed = useRef(false);
  useEffect(() => {
    if (pulledForUnconfirmed.current || timeline?.teslaSync.lastSync?.status !== 'unconfirmed') return;
    pulledForUnconfirmed.current = true;
    void client.refreshFromTesla().then(result => {
      if (result.ok && result.data.timeline) onTimelineUpdated?.(result.data.timeline);
    });
  }, [client, timeline?.teslaSync.lastSync?.status, onTimelineUpdated]);

  const applied = (response: TariffSelectionCommitResponse, request: TariffSelectionRequest) => {
    setEditor(null);
    updateTimeline(response.timeline);
    const range = response.reattributionRange;
    const what = request.scope === 'actual' ? 'Your rate plan' : 'Your fixed comparison plan';
    setSavedNotice(
      response.unchanged
        ? `${what} already matched. Nothing changed.`
        : range
          ? `${what} was saved. Bills and savings estimates from ${formatCalendarDate(range.fromDate)} are being recalculated.`
          : `${what} was saved.`
    );
    setOfferTeslaSync(!response.unchanged && offersTeslaSyncAfterApplying(request, response.timeline, today));
  };

  const openEditor = (intent: RatePlanEditorIntent) => {
    setSavedNotice(null);
    setEditor(intent);
  };

  const openTeslaSync = () => {
    setOfferTeslaSync(false);
    setTeslaSyncOpen(true);
  };

  const headerActions = (
    <div className="flex flex-wrap items-center gap-2">
      {timeline && (
        <Button variant="outline" size="sm" onClick={() => setAiModalOpen(true)} className="shrink-0">
          Check with Your AI Assistant
        </Button>
      )}
      <Button onClick={onRefresh} disabled={refreshLoading} size="sm" className="gap-2 shrink-0">
        {refreshLoading ? (
          <>
            <span aria-hidden="true" className="inline-block animate-spin">⟳</span>
            Checking…
          </>
        ) : (
          'Check Tesla'
        )}
      </Button>
    </div>
  );

  const lastSync = timeline ? lastTeslaSyncLabel(timeline.teslaSync.lastSync) : null;

  const headerIntro = (
    <div className="space-y-3 pb-4 mb-4 border-b border-gray-100 dark:border-slate-800">
      <div className="flex flex-col md:flex-row md:items-center justify-between gap-4">
        <p className="text-sm text-gray-600 dark:text-gray-300">
          Rates come from your Powerwall settings in the Tesla app, public utility rates, or plans you enter. {TESLA_SYNC_SEPARATE_NOTE}
        </p>
        {refreshStatus && (
          <div
            role={refreshStatus.type === 'error' ? 'alert' : 'status'}
            className={`p-2 rounded text-xs shrink-0 ${
              refreshStatus.type === 'success'
                ? 'bg-green-50 dark:bg-green-900/20 text-green-800 dark:text-green-200'
                : 'bg-red-50 dark:bg-red-900/20 text-red-800 dark:text-red-200'
            }`}
          >
            {refreshStatus.message}
          </div>
        )}
      </div>

      {savedNotice && (
        <p role="status" className="rounded-lg border border-green-200 dark:border-green-800 bg-green-50/70 dark:bg-green-900/20 px-3 py-2 text-xs text-green-900 dark:text-green-200">
          {savedNotice}
        </p>
      )}

      {offerTeslaSync && (
        <div className="flex flex-col gap-2 rounded-lg border border-blue-200 dark:border-blue-800 bg-blue-50/70 dark:bg-blue-900/20 px-3 py-2 text-xs text-blue-900 dark:text-blue-200 sm:flex-row sm:items-center sm:justify-between">
          <span className="font-medium">{TESLA_SYNC_POST_APPLY_PROMPT}</span>
          <div className="flex gap-2">
            <Button size="sm" onClick={openTeslaSync}>{TESLA_SYNC_TITLE}</Button>
            <Button size="sm" variant="outline" onClick={() => setOfferTeslaSync(false)}>Not Now</Button>
          </div>
        </div>
      )}

      {reattribution && (reattribution.status === 'pending' || reattribution.status === 'running') && (
        <div role="status" className="rounded-lg border border-blue-200 dark:border-blue-800 bg-blue-50/70 dark:bg-blue-900/20 px-3 py-2 text-xs text-blue-900 dark:text-blue-200">
          Updating historical rates · {reattribution.processedDays} of {reattribution.totalDays} days
        </div>
      )}

      {reattribution && reattribution.status === 'failed' && (
        <div className="flex items-center justify-between gap-3 rounded-lg border border-red-200 dark:border-red-800 bg-red-50/80 dark:bg-red-900/20 px-3 py-2 text-xs text-red-900 dark:text-red-200">
          <span>Could not finish updating history. Retry to recalculate affected days.</span>
          {onRetryReattribution && (
            <Button size="sm" variant="outline" disabled={retryLoading} onClick={onRetryReattribution}>
              {retryLoading ? 'Retrying...' : 'Retry'}
            </Button>
          )}
        </div>
      )}

      {differsFromManual && timeline && (() => {
        const copy = teslaDivergenceCopy(timeline.teslaSync);
        return (
          <div className="flex flex-col gap-2 rounded-lg border border-amber-200 dark:border-amber-800 bg-amber-50/70 dark:bg-amber-900/20 px-3 py-2 text-xs text-amber-900 dark:text-amber-200 sm:flex-row sm:items-center sm:justify-between">
            <div>
              <p className="font-medium">{copy.title}</p>
              <p>{copy.detail} Your custom plan stays active.</p>
              {lastSync && <p>{lastSync}</p>}
            </div>
            {timeline.teslaSync.syncAvailable && (
              <Button size="sm" onClick={openTeslaSync} className="shrink-0">
                {TESLA_SYNC_TITLE}
              </Button>
            )}
          </div>
        );
      })()}
      {!differsFromManual && lastSync && timeline?.teslaSync.lastSync?.status !== 'confirmed' && (
        <p className="text-xs text-gray-700 dark:text-gray-300">{lastSync}</p>
      )}
    </div>
  );

  const topGap = gaps.find(g => g.afterPeriodId === null);
  const gapBelow = (periodId: number) => gaps.find(g => g.afterPeriodId === periodId) ?? null;
  const referenceTopGap = referenceGaps.find(g => g.afterPeriodId === null);
  const referenceGapBelow = (periodId: number) => referenceGaps.find(g => g.afterPeriodId === periodId) ?? null;

  return (
    <>
      <Card>
        <CardHeader action={headerActions}>
          <CardTitle>Rate Plan</CardTitle>
        </CardHeader>
        <CardContent className="space-y-6">
          {headerIntro}
          <section aria-labelledby="your-rate-plan-heading" className="space-y-4">
            <div className="flex flex-wrap items-center justify-between gap-2">
              <h3 id="your-rate-plan-heading" className="text-base font-semibold text-gray-900 dark:text-white">Your rate plan</h3>
              {timeline && (
                <Button size="sm" onClick={() => openEditor({ kind: 'change', scope: 'actual' })} aria-label="Change Plan for your rate plan">
                  Change Plan
                </Button>
              )}
            </div>
            {periods.length === 0 ? (
              <>
                <p className="text-gray-500 dark:text-gray-400">
                  No rate plan found for this site yet. Check Tesla, or choose Change Plan to add one.
                </p>
              </>
            ) : (
              <div className="space-y-6">
                {topGap && topGap.from && (
                  <GapRow gap={topGap} text="No plan of its own · Uses nearest prior plan" onFill={() => openEditor({ kind: 'fill_gap', scope: 'actual', gap: topGap })} />
                )}
                {periods.map(period => {
                  const gap = gapBelow(period.periodId);
                  return (
                    <Fragment key={period.periodId}>
                      <PlanCard
                        period={period}
                        currency={currency}
                        action={
                          timeline && canRestoreTesla(period, timeline) ? (
                            <Button size="sm" variant="outline" onClick={() => openEditor({ kind: 'restore', period })} aria-label={`${RESTORE_ACTION_TITLE} for ${period.name}`}>
                              {RESTORE_ACTION_TITLE}
                            </Button>
                          ) : undefined
                        }
                      />
                      {gap && (
                        <GapRow gap={gap} text="Uses nearest prior plan" onFill={() => openEditor({ kind: 'fill_gap', scope: 'actual', gap })} />
                      )}
                    </Fragment>
                  );
                })}
              </div>
            )}
          </section>

          {timeline && (
            <section aria-labelledby="fixed-comparison-heading" className="space-y-3 border-t border-gray-100 pt-6 dark:border-slate-800">
              <div className="flex flex-wrap items-center justify-between gap-2">
                <h3 id="fixed-comparison-heading" className="text-base font-semibold text-gray-900 dark:text-white">Fixed comparison plan</h3>
                <Button size="sm" variant="outline" onClick={() => openEditor({ kind: 'change', scope: 'reference' })} aria-label="Change Plan for the fixed comparison plan">
                  Change Plan
                </Button>
              </div>
              <p className="text-xs text-gray-700 dark:text-gray-300">{FIXED_COMPARISON_FOOTER}</p>
              {referencePeriods.length === 0 ? (
                <GapRow gap={{ from: null, to: null, afterPeriodId: null }} text="No fixed comparison yet" onFill={() => openEditor({ kind: 'fill_gap', scope: 'reference', gap: { from: null, to: null, afterPeriodId: null } })} />
              ) : (
                <ul className="space-y-3">
                  {referenceTopGap && referenceTopGap.from && (
                    <li>
                      <GapRow gap={referenceTopGap} text="No fixed comparison yet" onFill={() => openEditor({ kind: 'fill_gap', scope: 'reference', gap: referenceTopGap })} />
                    </li>
                  )}
                  {referencePeriods.map(period => {
                    const gap = referenceGapBelow(period.periodId);
                    return (
                      <Fragment key={period.periodId}>
                        <ReferenceRow period={period} currency={currency} />
                        {gap && (
                          <li>
                            <GapRow gap={gap} text="No fixed comparison yet" onFill={() => openEditor({ kind: 'fill_gap', scope: 'reference', gap })} />
                          </li>
                        )}
                      </Fragment>
                    );
                  })}
                </ul>
              )}
            </section>
          )}
        </CardContent>
      </Card>
      {timeline && (
        <AiRatePlanHandoffModal
          timeline={timeline}
          isOpen={aiModalOpen}
          onClose={() => setAiModalOpen(false)}
          onApplied={next => onTimelineUpdated?.(next)}
        />
      )}
      {timeline && editor && (
        <RatePlanChangeDialog
          timeline={timeline}
          intent={editor}
          client={client}
          now={now}
          onClose={() => setEditor(null)}
          onApplied={applied}
          onTimelineUpdated={updateTimeline}
        />
      )}
      {timeline && teslaSyncOpen && (
        <TeslaSyncDialog client={client} currency={currency} onClose={() => setTeslaSyncOpen(false)} onTimeline={updateTimeline} />
      )}
    </>
  );
}
