'use client';

import { useCallback, useEffect, useRef, useState } from 'react';
import type { SiteTariffsTimelineResponse, TariffSeasonInput } from '@/lib/tariff-contract';
import type { TeslaSyncPreview, TeslaSyncResult } from '@/lib/tesla-tariff-sync-service';
import type { RatePlanClient } from '@/lib/rate-plan-client';
import { PERIOD_LABELS } from '@/lib/rate-plan-editor';
import {
  TESLA_SYNC_CONFLICT,
  TESLA_SYNC_EFFECT,
  TESLA_SYNC_PUBLIC_PLANS,
  TESLA_SYNC_TITLE,
  formatRate,
  monthAbbreviation,
  sourceLabel,
  teslaAdjustmentLine,
  teslaSendingStatus,
  teslaSyncResultMessage,
  teslaSyncWasSent,
  timeLabel,
} from '@/lib/rate-plan-presentation';
import { Button } from '@/components/ui/Button';
import { Checkbox } from '@/components/ui/Form';
import { Dialog } from '@/components/ui/Dialog';

export type TeslaSyncPhase =
  | { phase: 'loading' }
  | { phase: 'review'; preview: TeslaSyncPreview; notice: string | null }
  | { phase: 'sending'; preview: TeslaSyncPreview }
  | { phase: 'unavailable'; reason: string; message: string }
  | { phase: 'finished'; result: TeslaSyncResult }
  | { phase: 'failed'; message: string };

interface TeslaSyncDialogProps {
  client: RatePlanClient;
  currency: string;
  onClose: () => void;
  onTimeline: (timeline: SiteTariffsTimelineResponse) => void;
  /** Starting state; tests render each phase without a network. */
  initial?: TeslaSyncPhase;
}

function PlanRows({ title, name, detail, seasons, currency }: { title: string; name: string; detail?: string; seasons: TariffSeasonInput[]; currency: string }) {
  return (
    <section className="space-y-2 rounded-lg border border-gray-200 p-3 dark:border-slate-700">
      <h3 className="text-xs font-semibold uppercase tracking-wide text-gray-700 dark:text-gray-300">{title}</h3>
      <p className="font-semibold text-gray-900 dark:text-white">{name}</p>
      {detail && <p className="text-xs text-gray-700 dark:text-gray-300">{detail}</p>}
      {seasons.map((season, index) => (
        <div key={index} className="space-y-1 text-xs">
          <p className="font-medium text-gray-900 dark:text-white">
            {season.name} · {monthAbbreviation(season.fromMonth)} – {monthAbbreviation(season.toMonth)}
          </p>
          {(
            [
              ['Weekdays', season.weekdayPeriods],
              ['Weekends', season.weekendPeriods],
            ] as const
          ).map(([day, windows]) =>
            windows.length === 0 ? null : (
              <div key={day}>
                <p className="font-medium text-gray-700 dark:text-gray-300">{day}</p>
                <ul className="tabular-nums text-gray-900 dark:text-gray-100">
                  {windows.map((w, i) => (
                    <li key={i}>
                      {PERIOD_LABELS[w.touName]} {timeLabel(w)} · Buy {formatRate(w.buyRate, currency)} · Sell {formatRate(w.sellRate, currency)}
                    </li>
                  ))}
                </ul>
              </div>
            )
          )}
        </div>
      ))}
    </section>
  );
}

function SendingStatus() {
  const [elapsed, setElapsed] = useState(0);
  useEffect(() => {
    const started = Date.now();
    const timer = setInterval(() => setElapsed((Date.now() - started) / 1000), 1000);
    return () => clearInterval(timer);
  }, []);
  return (
    <p role="status" className="py-6 text-center text-sm font-medium text-gray-900 dark:text-white">
      <span aria-hidden="true" className="mr-2 inline-block animate-spin">⟳</span>
      {teslaSendingStatus(elapsed)}
    </p>
  );
}

const needsReconnect = (reason: string) => reason === 'needs_reauth' || reason === 'not_allowed';

function ReconnectLink() {
  return (
    <p className="text-sm">
      <a tabIndex={0} href="/login" className="font-medium text-primary underline">
        Reconnect Tesla
      </a>
    </p>
  );
}

/**
 * Tesla's plan beside the plan PWUsage would send, then one explicitly confirmed send. This is
 * the only path on the web that writes to the Powerwall.
 */
export function TeslaSyncDialog({ client, currency, onClose, onTimeline, initial }: TeslaSyncDialogProps) {
  const [state, setState] = useState<TeslaSyncPhase>(initial ?? { phase: 'loading' });
  const [confirmed, setConfirmed] = useState(false);
  const startedLoad = useRef(initial !== undefined);
  const headingRef = useRef<HTMLHeadingElement>(null);

  const load = useCallback(
    async (notice: string | null = null) => {
      setState({ phase: 'loading' });
      setConfirmed(false);
      const result = await client.teslaSyncPreview();
      if (result.ok) setState({ phase: 'review', preview: result.data, notice });
      else if ('unavailable' in result) setState({ phase: 'unavailable', ...result.unavailable });
      else setState({ phase: 'failed', message: result.message });
    },
    [client]
  );

  useEffect(() => {
    if (startedLoad.current) return;
    startedLoad.current = true;
    void load();
  }, [load]);

  useEffect(() => {
    if (state.phase === 'finished' || state.phase === 'unavailable') headingRef.current?.focus();
  }, [state.phase]);

  const send = async () => {
    if (state.phase !== 'review' || !confirmed) return;
    const { preview } = state;
    setState({ phase: 'sending', preview });
    const result = await client.teslaSyncCommit(preview.fingerprint);
    if (!result.ok) {
      setState({ phase: 'finished', result: { outcome: 'failed', message: result.message } });
      return;
    }
    if (result.data.timeline) onTimeline(result.data.timeline);
    if (result.data.outcome === 'conflict') {
      await load(result.data.message ?? TESLA_SYNC_CONFLICT);
      return;
    }
    setState({ phase: 'finished', result: result.data });
  };

  const sending = state.phase === 'sending';

  return (
    <Dialog onClose={onClose} labelledBy="tesla-sync-title" dismissible={!sending} className="max-w-3xl p-4 sm:p-6">
      <div className="space-y-4">
        <div className="flex items-start justify-between gap-3 border-b border-gray-100 pb-3 dark:border-slate-800">
          <h2 id="tesla-sync-title" ref={headingRef} tabIndex={-1} className="text-lg font-semibold text-gray-900 outline-none dark:text-white">
            {TESLA_SYNC_TITLE}
          </h2>
          <Button variant="outline" size="sm" onClick={onClose} disabled={sending}>
            {state.phase === 'finished' ? 'Done' : 'Cancel'}
          </Button>
        </div>

        {state.phase === 'loading' && (
          <p role="status" className="py-6 text-center text-sm text-gray-700 dark:text-gray-300">Checking Tesla…</p>
        )}

        {state.phase === 'failed' && (
          <div className="space-y-3">
            <p role="alert" className="text-sm text-red-700 dark:text-red-300">Couldn’t check Tesla. {state.message}</p>
            <Button size="sm" variant="outline" onClick={() => void load()}>Try Again</Button>
          </div>
        )}

        {state.phase === 'unavailable' && (
          <div className="space-y-3 text-sm text-gray-900 dark:text-gray-100">
            <p>{state.message}</p>
            {needsReconnect(state.reason) && <ReconnectLink />}
          </div>
        )}

        {(state.phase === 'review' || state.phase === 'sending') && (
          <div className="space-y-4">
            {state.phase === 'review' && state.notice && (
              <p role="status" className="rounded-lg border border-amber-200 bg-amber-50 px-3 py-2 text-xs text-amber-900 dark:border-amber-800 dark:bg-amber-900/20 dark:text-amber-200">
                {state.notice}
              </p>
            )}
            <p className="text-sm text-gray-800 dark:text-gray-200">
              This sends PWUsage’s plan for today to your Powerwall. It’s separate from saving a plan in PWUsage.
            </p>
            <div className="grid gap-3 md:grid-cols-2">
              <PlanRows title="Tesla now" name={state.preview.current.name} seasons={state.preview.current.seasons} currency={currency} />
              <PlanRows
                title="PWUsage will send"
                name={state.preview.proposed.name}
                detail={sourceLabel(state.preview.proposed.source)}
                seasons={state.preview.proposed.seasons}
                currency={currency}
              />
            </div>
            {state.preview.adjustments.length > 0 && (
              <section className="space-y-1 text-xs text-gray-800 dark:text-gray-200">
                <h3 className="font-semibold text-gray-900 dark:text-white">Stored differently</h3>
                <ul className="list-disc space-y-0.5 pl-4">
                  {state.preview.adjustments.map((a, i) => (
                    <li key={i}>{teslaAdjustmentLine(a, currency)}</li>
                  ))}
                </ul>
              </section>
            )}
            {state.preview.estimated && <p className="text-xs text-gray-800 dark:text-gray-200">{TESLA_SYNC_PUBLIC_PLANS}</p>}
            {state.preview.problems.length > 0 ? (
              <section className="space-y-1 text-sm">
                <h3 className="font-semibold text-gray-900 dark:text-white">Fix these before syncing</h3>
                <ul className="list-disc space-y-0.5 pl-4 text-red-700 dark:text-red-300">
                  {state.preview.problems.map((p, i) => (
                    <li key={i}>{p.message}</li>
                  ))}
                </ul>
              </section>
            ) : sending ? (
              <SendingStatus />
            ) : (
              <div className="space-y-3 border-t border-gray-100 pt-3 dark:border-slate-800">
                <p className="rounded-lg border border-amber-200 bg-amber-50 px-3 py-2 text-xs text-amber-900 dark:border-amber-800 dark:bg-amber-900/20 dark:text-amber-200">
                  {TESLA_SYNC_EFFECT}
                </p>
                <label className="flex items-start gap-2 text-sm text-gray-900 dark:text-gray-100">
                  <Checkbox className="mt-0.5" checked={confirmed} onChange={e => setConfirmed(e.target.checked)} />
                  <span>Change my Powerwall’s rate plan to the plan PWUsage will send</span>
                </label>
                <div className="flex flex-col-reverse gap-2 sm:flex-row sm:justify-end">
                  <Button variant="outline" onClick={onClose}>Cancel</Button>
                  <Button onClick={send} disabled={!confirmed}>{TESLA_SYNC_TITLE}</Button>
                </div>
              </div>
            )}
          </div>
        )}

        {state.phase === 'finished' && (
          <div className="space-y-3">
            <p
              role={teslaSyncWasSent(state.result.outcome) ? 'status' : 'alert'}
              className={`rounded-lg border px-3 py-2 text-sm ${
                teslaSyncWasSent(state.result.outcome)
                  ? 'border-green-200 bg-green-50 text-green-900 dark:border-green-800 dark:bg-green-900/20 dark:text-green-200'
                  : 'border-red-200 bg-red-50 text-red-900 dark:border-red-800 dark:bg-red-900/20 dark:text-red-200'
              }`}
            >
              {teslaSyncResultMessage(state.result.outcome, state.result.message)}
            </p>
            {needsReconnect(state.result.outcome) && <ReconnectLink />}
            <div className="flex justify-end">
              <Button onClick={onClose}>Done</Button>
            </div>
          </div>
        )}
      </div>
    </Dialog>
  );
}
