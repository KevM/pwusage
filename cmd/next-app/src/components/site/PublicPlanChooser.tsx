'use client';

import { useEffect, useMemo, useState } from 'react';
import type { PublicUtilityPlanDTO, PublicUtilityPlansResponse, SiteTariffsTimelineResponse, TariffSelectionScope } from '@/lib/tariff-contract';
import type { RatePlanClient } from '@/lib/rate-plan-client';
import { ISO_3166_1_ALPHA_2_CODES } from '@/lib/rate-plan-eligibility';
import { formatCalendarDate } from '@/lib/rate-plan-editor';
import {
  PUBLIC_PLANS_US_ONLY,
  PUBLIC_SOURCE_FOOTER,
  fixedPublicPlans,
  formatRate,
  publicPlanAvailability,
  revisionLabel,
} from '@/lib/rate-plan-presentation';
import { Button } from '@/components/ui/Button';
import { Input, Label, Radio, Select } from '@/components/ui/Form';

type PlansState =
  | { status: 'idle' }
  | { status: 'loading'; date: string }
  | { status: 'loaded'; date: string; response: PublicUtilityPlansResponse }
  | { status: 'failed'; date: string; message: string };

interface PublicPlanChooserProps {
  timeline: SiteTariffsTimelineResponse;
  scope: TariffSelectionScope;
  /** The chosen start date once valid; plans are those in effect on it. */
  startDate: string | null;
  selectedLabel: string | null;
  onSelect: (plan: PublicUtilityPlanDTO | null) => void;
  client: RatePlanClient;
  onTimelineUpdated: (timeline: SiteTariffsTimelineResponse) => void;
}

interface CountryOption {
  code: string;
  name: string;
}

export function countryOptions(): CountryOption[] {
  const names = new Intl.DisplayNames(['en'], { type: 'region' });
  const options = [...ISO_3166_1_ALPHA_2_CODES].map(code => ({ code, name: names.of(code) ?? code }));
  options.sort((a, b) => a.name.localeCompare(b.name));
  const us = options.findIndex(o => o.code === 'US');
  return us > 0 ? [options[us], ...options.slice(0, us), ...options.slice(us + 1)] : options;
}

/** Explicit country choice for a site whose country is unknown, or a correction for one outside the US. */
function CountryChooser({
  client,
  onTimelineUpdated,
  intro,
}: {
  client: RatePlanClient;
  onTimelineUpdated: (timeline: SiteTariffsTimelineResponse) => void;
  intro: string;
}) {
  const options = useMemo(() => countryOptions(), []);
  const [code, setCode] = useState('');
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const save = async () => {
    if (!code || saving) return;
    setSaving(true);
    setError(null);
    const result = await client.setCountry(code);
    setSaving(false);
    if (result.ok) onTimelineUpdated(result.data);
    else setError(result.message);
  };

  return (
    <div className="space-y-2">
      <p className="text-sm text-gray-800 dark:text-gray-200">{intro}</p>
      <div className="flex flex-col gap-2 sm:flex-row sm:items-end">
        <div className="flex-1 space-y-1">
          <Label htmlFor="rate-plan-country">Your home’s country</Label>
          <Select id="rate-plan-country" value={code} onChange={event => setCode(event.target.value)}>
            <option value="">Choose a country</option>
            {options.map(option => (
              <option key={option.code} value={option.code}>
                {option.name}
              </option>
            ))}
          </Select>
        </div>
        <Button onClick={save} disabled={!code || saving} aria-busy={saving || undefined}>
          {saving ? 'Saving…' : 'Save Country'}
        </Button>
      </div>
      <p className="text-xs text-gray-700 dark:text-gray-300">Only the country you choose is saved. It’s used to offer public utility rates.</p>
      {error && (
        <p role="alert" className="text-xs text-red-700 dark:text-red-300">{error}</p>
      )}
    </div>
  );
}

function UtilityChooser({
  client,
  onTimelineUpdated,
}: {
  client: RatePlanClient;
  onTimelineUpdated: (timeline: SiteTariffsTimelineResponse) => void;
}) {
  const [query, setQuery] = useState('');
  const [results, setResults] = useState<string[] | null>(null);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const search = async (event: React.FormEvent) => {
    event.preventDefault();
    const q = query.trim();
    if (q.length < 2 || busy) {
      setError('Enter at least 2 characters.');
      return;
    }
    setBusy(true);
    setError(null);
    const result = await client.searchUtilities(q);
    setBusy(false);
    if (result.ok) setResults(result.data.utilities);
    else setError(result.message);
  };

  const choose = async (name: string) => {
    setBusy(true);
    setError(null);
    const result = await client.setUtility(name);
    setBusy(false);
    if (result.ok) onTimelineUpdated(result.data);
    else setError(result.message);
  };

  return (
    <div className="space-y-2">
      <p className="text-sm text-gray-800 dark:text-gray-200">Find your electric utility to see its public rate plans.</p>
      <form onSubmit={search} className="flex flex-col gap-2 sm:flex-row sm:items-end">
        <div className="flex-1 space-y-1">
          <Label htmlFor="rate-plan-utility-search">Utility name</Label>
          <Input id="rate-plan-utility-search" value={query} onChange={event => setQuery(event.target.value)} maxLength={64} />
        </div>
        <Button type="submit" variant="outline" disabled={busy}>
          Search
        </Button>
      </form>
      {error && <p role="alert" className="text-xs text-red-700 dark:text-red-300">{error}</p>}
      {results && (
        <div aria-live="polite">
          {results.length === 0 ? (
            <p className="text-xs text-gray-700 dark:text-gray-300">No utilities match that name.</p>
          ) : (
            <ul className="space-y-1">
              {results.map(name => (
                <li key={name} className="flex items-center justify-between gap-2 text-sm">
                  <span className="text-gray-900 dark:text-white">{name}</span>
                  <Button size="sm" variant="outline" disabled={busy} onClick={() => choose(name)} aria-label={`Use ${name}`}>
                    Use
                  </Button>
                </li>
              ))}
            </ul>
          )}
        </div>
      )}
    </div>
  );
}

function planDetail(plan: PublicUtilityPlanDTO, currency: string, scope: TariffSelectionScope): string {
  const parts: string[] = [revisionLabel(plan.revisionStart || plan.startDate)];
  if (scope === 'reference') {
    const rate = plan.seasons[0]?.weekdayPeriods[0]?.buyRate;
    if (typeof rate === 'number') parts.unshift(`${formatRate(rate, currency)} / kWh`);
  } else {
    parts.unshift(plan.kind === 'fixed' ? 'Fixed rate' : 'Time of Use');
  }
  if (plan.isDefault) parts.push('Standard plan');
  return parts.join(' · ');
}

/**
 * Public utility plans in effect on the chosen start date, for a US site with a utility. An
 * unknown country is asked for first; outside the US, manual entry stays available.
 */
export function PublicPlanChooser({
  timeline,
  scope,
  startDate,
  selectedLabel,
  onSelect,
  client,
  onTimelineUpdated,
}: PublicPlanChooserProps) {
  const availability = publicPlanAvailability(timeline);
  const [plans, setPlans] = useState<PlansState>({ status: 'idle' });
  const [correctingCountry, setCorrectingCountry] = useState(false);
  const utilityName = availability.kind === 'available' ? availability.utilityName : null;

  useEffect(() => {
    if (!startDate || !utilityName) return;
    let cancelled = false;
    // eslint-disable-next-line react-hooks/set-state-in-effect -- the request starts here; its answer lands below
    setPlans({ status: 'loading', date: startDate });
    onSelect(null);
    client.loadPublicPlans(startDate).then(result => {
      if (cancelled) return;
      setPlans(
        result.ok
          ? { status: 'loaded', date: startDate, response: result.data }
          : { status: 'failed', date: startDate, message: result.message }
      );
    });
    return () => {
      cancelled = true;
    };
    // onSelect is the parent's setter; a new start date is what reloads the plans.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [startDate, utilityName, client]);

  if (availability.kind === 'needs_country') {
    return (
      <CountryChooser
        client={client}
        onTimelineUpdated={onTimelineUpdated}
        intro="Public utility rates are available for US homes. Choose your home’s country to see them."
      />
    );
  }
  if (availability.kind === 'outside_us') {
    return correctingCountry ? (
      <CountryChooser client={client} onTimelineUpdated={onTimelineUpdated} intro="Choose the country your home is in." />
    ) : (
      <div className="space-y-2 text-sm text-gray-800 dark:text-gray-200">
        <p>{PUBLIC_PLANS_US_ONLY} You can enter your rates yourself.</p>
        <Button size="sm" variant="outline" onClick={() => setCorrectingCountry(true)}>
          Change Country
        </Button>
      </div>
    );
  }
  if (availability.kind === 'needs_utility') {
    return <UtilityChooser client={client} onTimelineUpdated={onTimelineUpdated} />;
  }

  const visible =
    plans.status === 'loaded'
      ? scope === 'reference'
        ? fixedPublicPlans(plans.response.plans)
        : plans.response.plans
      : [];

  return (
    <fieldset className="space-y-2">
      <legend className="text-sm font-medium text-gray-900 dark:text-white">
        {scope === 'reference' ? `${utilityName} Fixed Plans` : `${utilityName} Plans`}
      </legend>
      {!startDate && <p className="text-sm text-gray-700 dark:text-gray-300">Choose the dates first.</p>}
      {startDate && plans.status === 'loading' && (
        <p role="status" className="text-sm text-gray-700 dark:text-gray-300">Loading plans…</p>
      )}
      {startDate && plans.status === 'failed' && (
        <div className="space-y-2">
          <p role="alert" className="text-sm text-red-700 dark:text-red-300">{plans.message}</p>
          <Button
            size="sm"
            variant="outline"
            onClick={() => {
              setPlans({ status: 'loading', date: startDate });
              client.loadPublicPlans(startDate).then(result =>
                setPlans(
                  result.ok
                    ? { status: 'loaded', date: startDate, response: result.data }
                    : { status: 'failed', date: startDate, message: result.message }
                )
              );
            }}
          >
            Try Again
          </Button>
        </div>
      )}
      {startDate && plans.status === 'loaded' && visible.length === 0 && (
        <p className="text-sm text-gray-700 dark:text-gray-300">
          {scope === 'reference'
            ? `No fixed residential plans are listed on ${formatCalendarDate(startDate)}. You can enter rates yourself.`
            : `No residential plans are listed on ${formatCalendarDate(startDate)}.`}
        </p>
      )}
      {plans.status === 'loaded' && visible.length > 0 && (
        <ul className="max-h-72 space-y-1 overflow-y-auto rounded-lg border border-gray-200 p-1 dark:border-slate-700">
          {visible.map(plan => {
            const id = `public-plan-${plan.label}`;
            return (
              <li key={plan.label}>
                <label
                  htmlFor={id}
                  className={`flex cursor-pointer items-start gap-3 rounded-md px-2 py-2 hover:bg-gray-50 dark:hover:bg-slate-800 ${
                    selectedLabel === plan.label ? 'bg-gray-50 dark:bg-slate-800' : ''
                  }`}
                >
                  <Radio id={id} className="mt-0.5" checked={selectedLabel === plan.label} onChange={() => onSelect(plan)} />
                  <span>
                    <span className="block text-sm font-medium text-gray-900 dark:text-white">{plan.name}</span>
                    <span className="block text-xs text-gray-700 dark:text-gray-300">{planDetail(plan, plans.response.currency, scope)}</span>
                  </span>
                </label>
              </li>
            );
          })}
        </ul>
      )}
      <p className="text-xs text-gray-700 dark:text-gray-300">{PUBLIC_SOURCE_FOOTER}</p>
    </fieldset>
  );
}
