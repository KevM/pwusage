import type {
  PublicUtilityPlanDTO,
  SiteTariffsTimelineResponse,
  TariffAlignedSeasonComparison,
  TariffAlignedTimeRow,
  TariffComparisonSlotRate,
  TariffIntervalRestorationProvenance,
  TariffPeriodDTO,
  TariffReviewAffectedInterval,
  TariffSelectionCandidateKind,
  TariffSelectionChoiceKind,
  TariffSelectionPreviewResponse,
  TariffSelectionRequest,
  TariffUpdatedByDTO,
  TariffVerificationSummary,
} from './tariff-contract';
import type { TariffSource } from './db-types';
import type { TeslaSyncStatus } from './tesla-tariff-sync-repo';
import { formatCalendarDate, MONTH_DAYS, PERIOD_LABELS } from './rate-plan-editor';

/**
 * Owner-facing copy for the web rate plan editor, matching iOS's RatePlanSourcePresentation,
 * RatePlanReviewPresentation and TeslaSyncCopy word for word where they overlap.
 */

export const RESTORE_ACTION_TITLE = 'Restore Original Tesla Rate Plan';
export const ACKNOWLEDGEMENT_LABEL = 'I reviewed these changes';
export const VERIFICATION_LABEL = 'I checked these details against my utility bill';
export const POWERWALL_WARNING =
  'This changes the rates PWUsage uses for bills and savings estimates. ' +
  'Your Powerwall will continue using the plan saved in Tesla. Check the prices, time periods, ' +
  'export rates, and effective date against your utility bill.';
export const REFERENCE_NOTE =
  "This changes only the fixed comparison plan used for savings. The rates for your energy and your Powerwall don't change.";
export const REFRESHED_NOTICE =
  'Your rate plans changed since you opened this review. Check the updated comparison before applying it.';
export const PUBLIC_SOURCE_FOOTER = 'Estimated from public utility rates in the OpenEI Utility Rate Database.';
export const PUBLIC_PLANS_US_ONLY = 'Public utility rate plans are currently available for US homes.';
export const FIXED_COMPARISON_FOOTER =
  'Savings compare each plan with this fixed plan. Changing it never changes the plan for your energy.';

export function sourceLabel(source: TariffSource, candidateKind?: TariffSelectionCandidateKind | null): string {
  if (candidateKind === 'ai_handoff') return 'Imported with AI assistant';
  switch (source) {
    case 'tesla':
      return 'From Tesla';
    case 'estimated':
      return 'From public utility rates';
    case 'manual':
      return 'Entered by you';
  }
}

function person(isCurrentUser: boolean | undefined, email: string | null | undefined): string {
  if (isCurrentUser) return 'you';
  if (email) return email;
  return 'a household member';
}

/** Null from older rows that don't record who chose a plan. */
export function chooserLabel(
  choiceKind: TariffSelectionChoiceKind | undefined,
  updatedBy: TariffUpdatedByDTO | null
): string | null {
  if (choiceKind === 'automatic') return 'Chosen automatically';
  if (choiceKind === 'owner') return `Chosen by ${person(updatedBy?.isCurrentUser, updatedBy?.email)}`;
  return null;
}

/** Someone else's verification never reads as the viewer's own. */
export function verificationLabel(verification: TariffVerificationSummary | null | undefined): string | null {
  if (!verification) return null;
  return `Verified by ${person(verification.verifiedByCurrentUser, verification.verifiedByEmail)}`;
}

/** An owner's override with a selection record can be put back to the Tesla plan it replaced. */
export function canRestoreTesla(period: TariffPeriodDTO, timeline: SiteTariffsTimelineResponse): boolean {
  return (
    period.choiceKind === 'owner' &&
    period.source !== 'tesla' &&
    typeof period.selectionId === 'number' &&
    timeline.periods.some(p => p.periodId === period.periodId)
  );
}

export type PublicPlanAvailability =
  | { kind: 'available'; utilityName: string }
  | { kind: 'needs_utility' }
  | { kind: 'needs_country' }
  | { kind: 'outside_us' };

/** Public plans need a US site and a chosen utility; an unknown country asks the owner first. */
export function publicPlanAvailability(timeline: SiteTariffsTimelineResponse): PublicPlanAvailability {
  const eligibility = timeline.rateCountry?.eligibility ?? timeline.estimates?.eligibility ?? 'unknown';
  if (eligibility === 'outside_us') return { kind: 'outside_us' };
  if (eligibility !== 'us') return { kind: 'needs_country' };
  const utilityName = timeline.estimates?.utilityName ?? '';
  return utilityName ? { kind: 'available', utilityName } : { kind: 'needs_utility' };
}

/** The utility's fixed plans, standard plan first, for the fixed comparison plan. */
export function fixedPublicPlans(plans: PublicUtilityPlanDTO[]): PublicUtilityPlanDTO[] {
  const fixed = plans.filter(plan => plan.kind === 'fixed');
  return [...fixed.filter(plan => plan.isDefault), ...fixed.filter(plan => !plan.isDefault)];
}

export function revisionLabel(revisionStart: string): string {
  return `Published rates since ${formatCalendarDate(revisionStart)}`;
}

export function rangeLabel(from: string, to: string | null): string {
  const first = formatCalendarDate(from);
  if (to === null) return `From ${first}, ongoing`;
  return from === to ? first : `${first} – ${formatCalendarDate(to)}`;
}

export function formatRate(value: number, currency: string): string {
  try {
    return new Intl.NumberFormat('en-US', {
      style: 'currency',
      currency: currency || 'USD',
      minimumFractionDigits: 2,
      maximumFractionDigits: 5,
    }).format(value);
  } catch {
    return value.toFixed(5);
  }
}

export function recalculationNote(preview: TariffSelectionPreviewResponse): string {
  if (!preview.recalculatesHistory || !preview.recalculationRange) return 'No past bills or savings change.';
  if (preview.recalculatesFromHistoryStart) {
    return 'All past bills and savings estimates will be recalculated in the background.';
  }
  return `Bills and savings estimates from ${formatCalendarDate(preview.recalculationRange.fromDate)} will be recalculated in the background.`;
}

export function intervalHeadline(interval: TariffReviewAffectedInterval): string {
  if (interval.after === null && interval.kind !== 'restore_unavailable') {
    return 'No fixed comparison plan for these dates';
  }
  switch (interval.kind) {
    case 'fill_gap':
      return 'Adds a plan where there was none';
    case 'replace':
      return `Replaces ${interval.before?.name ?? 'the current plan'}`;
    case 'restore':
      return 'Restores the saved Tesla plan';
    case 'restore_unavailable':
      return 'No saved Tesla plan for these dates';
  }
}

/** Restoring writes only dates with a saved Tesla plan; the rest keep their current plan. */
export function keepsPlanLine(interval: TariffReviewAffectedInterval): string | null {
  if (interval.kind !== 'restore_unavailable') return null;
  return interval.before ? `${interval.before.name} stays for these dates.` : 'These dates stay without a plan.';
}

/** Why a gap shows a plan under Before: billing borrows it for days without a plan. */
export function fallbackNote(interval: TariffReviewAffectedInterval): string | null {
  if (!interval.beforeIsFallback || !interval.before) return null;
  return `These dates have no plan of their own, so bills use ${interval.before.name} for them now.`;
}

export function restorationNote(restoration: TariffIntervalRestorationProvenance): string | null {
  switch (restoration.status) {
    case 'not_applicable':
      return null;
    case 'preserves_tesla_original':
      return `${restoration.original.name} from Tesla is kept, so you can restore it later.`;
    case 'restoring_original':
      return `Restores ${restoration.original.name}, the Tesla plan saved for these dates.`;
    case 'unavailable':
      return restoration.reason;
  }
}

export function clockLabel(hour: number, minute: number): string {
  const h = hour % 24;
  const suffix = h >= 12 ? 'PM' : 'AM';
  const display = h % 12 === 0 ? 12 : h % 12;
  return `${display}:${String(minute).padStart(2, '0')} ${suffix}`;
}

/** Exact boundaries, to the minute: Tesla schedules can change at times like 6:07. */
export function timeLabel(row: Pick<TariffAlignedTimeRow, 'fromHour' | 'fromMinute' | 'toHour' | 'toMinute'>): string {
  const startsAtMidnight = row.fromHour === 0 && row.fromMinute === 0;
  const endsAtMidnight = (row.toHour === 24 || row.toHour === 0) && row.toMinute === 0;
  if (startsAtMidnight && endsAtMidnight) return 'All day';
  return `${clockLabel(row.fromHour, row.fromMinute)} – ${clockLabel(row.toHour, row.toMinute)}`;
}

export function monthAbbreviation(month: number): string {
  return new Date(Date.UTC(2000, month - 1, 1)).toLocaleDateString('en-US', { month: 'short', timeZone: 'UTC' });
}

/**
 * A season's dates: "Jun – Sep" when it runs whole months, "Jun 10 – Sep 30" when either end
 * falls mid-month, so a moved boundary is never hidden.
 */
export function seasonDateLabel(season: { fromMonth: number; fromDay?: number; toMonth: number; toDay?: number }): string {
  const fromDay = season.fromDay ?? 1;
  const toDay = season.toDay ?? MONTH_DAYS[season.toMonth - 1];
  const wholeMonths = fromDay === 1 && toDay === MONTH_DAYS[season.toMonth - 1];
  if (wholeMonths) return `${monthAbbreviation(season.fromMonth)} – ${monthAbbreviation(season.toMonth)}`;
  return `${monthAbbreviation(season.fromMonth)} ${fromDay} – ${monthAbbreviation(season.toMonth)} ${toDay}`;
}

export function seasonLabel(season: TariffAlignedSeasonComparison): string {
  const names = [season.beforeSeasonName, season.afterSeasonName].filter((n): n is string => !!n);
  const name = names.length === 2 && names[0] !== names[1] ? names.join(' → ') : (names[0] ?? '');
  const dates = `${monthAbbreviation(season.fromMonth)} ${season.fromDay} – ${monthAbbreviation(season.toMonth)} ${season.toDay}`;
  return name ? `${name} · ${dates}` : dates;
}

/** "Peak $0.30 → Off-Peak $0.12", or "None" for a side with no rate. */
export function rateChange(
  before: TariffComparisonSlotRate | null,
  after: TariffComparisonSlotRate | null,
  rate: 'buyRate' | 'sellRate',
  currency: string
): string {
  const side = (slot: TariffComparisonSlotRate | null) =>
    slot ? `${PERIOD_LABELS[slot.touName]} ${formatRate(slot[rate], currency)}` : 'None';
  const oldText = side(before);
  const newText = side(after);
  return oldText === newText ? newText : `${oldText} → ${newText}`;
}

export function scopeLabel(scope: TariffSelectionRequest['scope']): string {
  return scope === 'actual' ? 'Your rate plan' : 'Fixed comparison plan';
}

// ---------------------------------------------------------------------------------------------
// Sync to Tesla

export const TESLA_SYNC_TITLE = 'Sync to Tesla';
export const TESLA_SYNC_EFFECT =
  'Your Powerwall will start scheduling against these prices. You can change this in the Tesla app at any time.';
export const TESLA_SYNC_PUBLIC_PLANS =
  'These rates are estimated from public utility rates. Tesla will use them as shown.';
export const TESLA_SYNC_POST_APPLY_PROMPT = 'Also update your Powerwall?';
export const TESLA_SYNC_SEPARATE_NOTE =
  'Saving a plan here changes PWUsage bills and savings only. Sync to Tesla sends it to your Powerwall separately.';

const TESLA_SYNC_CONFIRMED = 'Tesla now has this plan.';
const TESLA_SYNC_UNCONFIRMED = "Sent to Tesla. It hasn't confirmed yet; PWUsage will check again.";
const TESLA_SYNC_IN_FLIGHT = 'Already sending this plan to Tesla.';
const TESLA_SYNC_NOT_ALLOWED = "Tesla didn't allow this account to change the Powerwall's rate plan. Nothing changed.";
const TESLA_SYNC_RECONNECT = 'Reconnect Tesla to sync this plan.';
const TESLA_SYNC_COULD_NOT_REACH = "Couldn't reach Tesla. Nothing changed on your Powerwall.";
export const TESLA_SYNC_CONFLICT =
  'Tesla or your rate plan changed since you reviewed it. Review the plan again before syncing.';

/** The server writes first, then reads Tesla back for up to 20 seconds. */
export function teslaSendingStatus(elapsedSeconds: number): string {
  return elapsedSeconds < 4
    ? 'Sending your plan to Tesla…'
    : 'Waiting for Tesla to confirm. This can take up to 20 seconds.';
}

/** Tesla's own words are shown as given, without a doubled full stop. */
function rejectedMessage(message: string | undefined): string {
  const reason = (message ?? '').trim().replace(/^\.+|\.+$/g, '').trim();
  if (!reason) return "Tesla didn't accept this plan. Nothing changed on your Powerwall.";
  return `Tesla didn't accept this plan: ${reason}. Nothing changed on your Powerwall.`;
}

export function teslaSyncResultMessage(outcome: string, message?: string): string {
  switch (outcome) {
    case 'confirmed':
      return TESLA_SYNC_CONFIRMED;
    case 'unconfirmed':
      return TESLA_SYNC_UNCONFIRMED;
    case 'rejected':
      return rejectedMessage(message);
    case 'not_allowed':
      return TESLA_SYNC_NOT_ALLOWED;
    case 'needs_reauth':
      return message ?? TESLA_SYNC_RECONNECT;
    case 'in_flight':
      return TESLA_SYNC_IN_FLIGHT;
    case 'conflict':
      return message ?? TESLA_SYNC_CONFLICT;
    default:
      return message ?? TESLA_SYNC_COULD_NOT_REACH;
  }
}

/** True when Tesla has, or may soon have, the plan. */
export function teslaSyncWasSent(outcome: string): boolean {
  return outcome === 'confirmed' || outcome === 'unconfirmed';
}

export interface TeslaAdjustmentLike {
  period: keyof typeof PERIOD_LABELS;
  side: 'buy' | 'sell';
  to: number;
  reason: 'raised_to_sell' | 'negative_to_zero';
}

export function teslaAdjustmentLine(adjustment: TeslaAdjustmentLike, currency: string): string {
  const period = PERIOD_LABELS[adjustment.period];
  const price = formatRate(adjustment.to, currency);
  if (adjustment.reason === 'raised_to_sell') {
    return `Tesla will store ${period} buy as ${price} (raised to match the ${price} export rate).`;
  }
  const side = adjustment.side === 'sell' ? 'export' : 'buy';
  return `Tesla will store ${period} ${side} as ${price} (negative prices become zero).`;
}

/** The last Sync to Tesla attempt, for the status beside the mismatch notice. */
export function lastTeslaSyncLabel(lastSync: { status: TeslaSyncStatus; at: string } | null): string | null {
  if (!lastSync) return null;
  const when = new Date(lastSync.at).toLocaleString('en-US', {
    month: 'short',
    day: 'numeric',
    hour: 'numeric',
    minute: '2-digit',
  });
  switch (lastSync.status) {
    case 'sending':
      return `Sending to Tesla since ${when}`;
    case 'confirmed':
      return `Last Sync to Tesla confirmed ${when}`;
    case 'unconfirmed':
      return `Last Sync to Tesla not confirmed yet · sent ${when}`;
    case 'rejected':
      return `Tesla didn't accept the last sync · ${when}`;
    case 'not_allowed':
      return `Tesla didn't allow the last sync · ${when}`;
    case 'failed':
      return `Last Sync to Tesla didn't finish · ${when}`;
  }
}

/** Offer Sync to Tesla right after a saved change to the plan for today, while Tesla can take it. */
export function offersTeslaSyncAfterApplying(
  request: TariffSelectionRequest,
  timeline: SiteTariffsTimelineResponse,
  today: string
): boolean {
  if (request.scope !== 'actual' || !timeline.teslaSync.syncAvailable) return false;
  if (request.effectiveFrom > today) return false;
  return request.effectiveTo === null || today <= request.effectiveTo;
}
