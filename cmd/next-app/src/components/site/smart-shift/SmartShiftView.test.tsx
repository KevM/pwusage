// @vitest-environment happy-dom

import { act, cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { HISTORY_CHANGED_EVENT, type HistoryChangedDetail } from '@/lib/data-sync-client';
import type { DayRecordJson } from '@/lib/day-records';
import type { SiteLoadProfile } from '@/lib/smart-shift-jobs';
import { smartShiftJobCookieName } from '@/lib/smart-shift-job-pick';
import { buildSmartShiftPresentation } from '@/lib/smart-shift-presentation';
import type { SmartShiftViewModel } from '@/lib/smart-shift-service';
import {
  getSiteStore,
  resetSiteStoresForTests,
  type SiteStoreInitialData,
} from '@/lib/site-store/site-store';
import {
  reconcileRefreshedSmartShift,
  resolveServerUpdate,
  SmartShiftView,
} from './SmartShiftView';

const { routerRefreshMock } = vi.hoisted(() => ({
  routerRefreshMock: vi.fn(),
}));

vi.mock('next/navigation', () => ({
  useRouter: () => ({
    refresh: routerRefreshMock,
    push: vi.fn(),
    replace: vi.fn(),
  }),
}));

function makeJob(id: string, name: string, isSelected: boolean, sortOrder: number): SiteLoadProfile {
  return {
    id,
    name,
    kind: 'appliance',
    energyKwh: 3,
    durationHours: 2,
    carSettings: null,
    size: 'medium',
    actionVerb: 'run',
    symbol: null,
    isSelected,
    isLastEv: false,
    sortOrder,
  };
}

function makeCarJob(id: string, name: string, isSelected: boolean, sortOrder: number): SiteLoadProfile {
  return {
    id,
    name,
    kind: 'car',
    energyKwh: 16,
    durationHours: 2,
    carSettings: {
      capacityKwh: 80,
      initialStateOfCharge: 40,
      targetStateOfCharge: 60,
      chargingLevel: 'level2',
    },
    size: null,
    actionVerb: 'charge',
    symbol: null,
    isSelected,
    isLastEv: true,
    sortOrder,
  };
}

function makeReadyModel(
  jobs: SiteLoadProfile[],
  selectedJobId: string,
  overrides: Partial<SmartShiftViewModel> = {},
): SmartShiftViewModel {
  const nowSec = Math.floor(Date.parse('2026-11-28T16:00:00Z') / 1000);
  const recEnd = nowSec + 2 * 3600;
  return {
    state: 'ready',
    site: { id: 's1', name: 'Home', timezone: 'UTC' },
    currencyCode: 'USD',
    nowSec,
    billingCycleEndSec: nowSec + 5 * 86400,
    balanceSourceTimeSec: nowSec,
    minorUnit: 0.01,
    jobs,
    selectedJobId,
    timing: {
      hasTariff: true,
      hasCycleData: true,
      activeIsCheapest: true,
      periods: [],
      pricingPeriods: [
        {
          name: 'OFF_PEAK',
          marginalCost: 0.15,
          basis: 'buyRate',
          cycleNetExportKwh: -10,
          isActive: true,
          nextStartPhrase: null,
          buyRate: 0.15,
          sellRate: 0.04,
        },
      ],
      tariffTimeline: [
        {
          start: nowSec - 3600,
          end: recEnd + 3600,
          periodKey: 'OFF_PEAK',
          name: 'OFF_PEAK',
          buyRate: 0.15,
          sellRate: 0.04,
        },
      ],
      nextStartPhraseByKey: {},
    },
    evaluations: jobs.map((job) => ({
      profileId: job.id,
      projection: 'flat',
      comparison: {
        costNow: 0.45,
        recommendedStart: nowSec,
        recommendedEnd: recEnd,
        recommendedCost: 0.45,
        savings: 0,
        bestAlternativeSavings: 0,
        estimatedSolarContribution: 0,
        horizonStart: nowSec,
        horizonEnd: nowSec + 86400,
        evaluatedStarts: [nowSec],
        assumptions: [],
        hasUnobservedBalance: false,
        periodSwitches: [],
        projectionEnd: recEnd,
        projectionEndsAtRateChange: false,
        safetyEnd: recEnd,
        usesHistory: false,
        lanes: [
          {
            periodKey: 'OFF_PEAK',
            startKwh: -10,
            recommended: [],
            startNow: [],
            projectedKwh: -10,
            projectedAfterRecommendedKwh: -13,
            projectedAfterStartNowKwh: -13,
          },
        ],
        safety: { kind: 'nowSafe' },
      },
      summary: {
        kind: 'nowBest',
        costNow: 0.45,
      },
    })),
    unavailableReason: null,
    usesSolar: false,
    solarAttribution: null,
    forecastStatus: 'none',
    forecastFetchedAtSec: null,
    energyDataThrough: '2026-11-28T16:00:00Z',
    calculatedAt: '2026-11-28T16:00:00Z',
    ...overrides,
  };
}

function dayRecord(day: string, fetchedAt: string): DayRecordJson {
  return {
    day,
    dayStart: `${day}T00:00:00.000Z`,
    status: 'open',
    final: false,
    fetchedAt,
    solarWh: [10],
    gridWh: [10],
    loadWh: [10],
  };
}

function storeInitial(overrides: Partial<SiteStoreInitialData> = {}): SiteStoreInitialData {
  return {
    site: { id: 's1', name: 'Home', timezone: 'UTC', billingStartDay: 1 },
    tariffs: [],
    priorCycle: null,
    today: dayRecord('2026-11-28', '2026-11-28T16:00:00Z'),
    todayEtag: '"t1"',
    yesterday: dayRecord('2026-11-27', '2026-11-28T00:10:00Z'),
    power: null,
    ...overrides,
  };
}

function setVisibilityState(state: DocumentVisibilityState) {
  Object.defineProperty(document, 'visibilityState', {
    configurable: true,
    get: () => state,
  });
}

describe('reconcileRefreshedSmartShift', () => {
  it('applies refreshed server model while preserving the user-selected job', () => {
    const jobs = [makeJob('j1', 'Dishwasher', true, 0), makeJob('j2', 'Dryer', false, 1)];
    const refreshedModel = makeReadyModel(jobs, 'j1');
    const serverPresentation = buildSmartShiftPresentation(refreshedModel, { jobId: 'j1' });

    const reconciled = reconcileRefreshedSmartShift({
      nextModel: refreshedModel,
      nextPresentation: serverPresentation,
      currentSelectedJobId: 'j2',
      currentChoice: 'recommended',
      previousModelState: 'ready',
    });

    expect(reconciled.model).toBe(refreshedModel);
    expect(reconciled.selectedJobId).toBe('j2');
    expect(reconciled.presentation?.kind).toBe('verdict');
    if (reconciled.presentation?.kind === 'verdict') {
      expect(reconciled.presentation.verdict.title.toLowerCase()).toContain('dryer');
    }
    expect(reconciled.selectedChoice).toBe('now');
  });

  it('transitions cleanly from an initially unavailable model to a refreshed ready model', () => {
    const jobs = [makeJob('j1', 'Dishwasher', true, 0)];
    const refreshedModel = makeReadyModel(jobs, 'j1');
    const serverPresentation = buildSmartShiftPresentation(refreshedModel, { jobId: 'j1' });

    const reconciled = reconcileRefreshedSmartShift({
      nextModel: refreshedModel,
      nextPresentation: serverPresentation,
      currentSelectedJobId: null,
      currentChoice: 'recommended',
      previousModelState: 'unavailable',
    });

    expect(reconciled.selectedJobId).toBe('j1');
    expect(reconciled.presentation?.kind).toBe('verdict');
  });
});

describe('resolveServerUpdate', () => {
  const jobs = [makeJob('car', 'Car', false, 0), makeJob('j2', 'Dryer', true, 1)];
  const model = makeReadyModel(jobs, 'car');
  const carPresentation = buildSmartShiftPresentation(model, { jobId: 'car' });

  it('keeps a job the user selected while the car edit was in flight', () => {
    const update = resolveServerUpdate(model, carPresentation, 'car', 'j2');
    expect(update.selectedJobId).toBe('j2');
    expect(update.presentation.kind).toBe('verdict');
    if (update.presentation.kind === 'verdict') {
      expect(update.presentation.verdict.title.toLowerCase()).toContain('dryer');
    }
  });

  it('uses the server presentation for the requested job when the selection did not change', () => {
    const update = resolveServerUpdate(model, carPresentation, 'car', 'car');
    expect(update.selectedJobId).toBe('car');
    expect(update.presentation).toBe(carPresentation);
  });

  it('falls back to the requested job when the current selection no longer exists', () => {
    expect(resolveServerUpdate(model, carPresentation, 'car', 'deleted').selectedJobId).toBe('car');
  });

  it("follows the server's selection when the requested job is gone", () => {
    const update = resolveServerUpdate(model, carPresentation, 'deleted', 'deleted');
    expect(update.selectedJobId).toBe('car');
    expect(update.presentation).toBe(carPresentation);
  });

  it('keeps a job picked while the requested job was being deleted', () => {
    const other = model.jobs.find(job => job.id !== 'car')!.id;
    expect(resolveServerUpdate(model, carPresentation, 'deleted', other).selectedJobId).toBe(other);
  });

  it("follows the server's selection when no job was requested", () => {
    expect(resolveServerUpdate(model, carPresentation, null, 'j2').selectedJobId).toBe('car');
  });
});

describe('SmartShiftView job pick', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    resetSiteStoresForTests();
    setVisibilityState('visible');
  });

  afterEach(() => {
    cleanup();
    vi.unstubAllGlobals();
    resetSiteStoresForTests();
  });

  it('switching jobs sets the cookie and makes no request', async () => {
    const jobs = [makeJob('j1', 'Dishwasher', true, 0), makeJob('j2', 'Dryer', false, 1)];
    const initialModel = makeReadyModel(jobs, 'j1');
    const fetchMock = vi.fn(async () => Response.json({ ok: true }));
    vi.stubGlobal('fetch', fetchMock);
    getSiteStore('s1').hydrate(storeInitial());

    render(
      <SmartShiftView
        siteId="s1"
        initialModel={initialModel}
        initialPresentation={buildSmartShiftPresentation(initialModel, { jobId: 'j1' })}
      />,
    );
    fireEvent.click(screen.getByRole('button', { name: /Dryer/i }));

    await waitFor(() => {
      expect(screen.getByRole('button', { name: /Dryer/i }).getAttribute('aria-pressed')).toBe('true');
    });
    expect(document.cookie).toContain(`${smartShiftJobCookieName('s1')}=j2`);
    expect(fetchMock).not.toHaveBeenCalled();
  });

  it('still fetches the new job when it has no cached evaluation', async () => {
    const jobs = [makeJob('j1', 'Dishwasher', true, 0), makeJob('j2', 'Dryer', false, 1)];
    const initialModel = makeReadyModel(jobs, 'j1', {
      evaluations: makeReadyModel(jobs, 'j1').evaluations.filter(e => e.profileId === 'j1'),
    });
    const refreshedModel = makeReadyModel(jobs, 'j2');
    const fetchMock = vi.fn(async () =>
      Response.json({
        model: refreshedModel,
        presentation: buildSmartShiftPresentation(refreshedModel, { jobId: 'j2' }),
      }),
    );
    vi.stubGlobal('fetch', fetchMock);
    getSiteStore('s1').hydrate(storeInitial());

    render(
      <SmartShiftView
        siteId="s1"
        initialModel={initialModel}
        initialPresentation={buildSmartShiftPresentation(initialModel, { jobId: 'j1' })}
      />,
    );
    fireEvent.click(screen.getByRole('button', { name: /Dryer/i }));

    await waitFor(() => {
      expect(fetchMock).toHaveBeenCalledWith(
        '/api/site/s1/smart-shift?jobId=j2',
        expect.objectContaining({ cache: 'no-store' }),
      );
    });
    expect(fetchMock).not.toHaveBeenCalledWith(
      expect.stringContaining('/jobs'),
      expect.anything(),
    );
  });
});

describe('SmartShiftView job edits keep the job on screen', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    resetSiteStoresForTests();
    setVisibilityState('visible');
    document.cookie = `${smartShiftJobCookieName('s1')}=; Max-Age=0; Path=/`;
  });

  afterEach(() => {
    cleanup();
    vi.unstubAllGlobals();
    resetSiteStoresForTests();
  });

  /** A server with no cookie: answers the requested job when it exists, else the first job. */
  function stubServer(jobsAfterEdit: SiteLoadProfile[]) {
    const fetchMock = vi.fn(async (input: unknown, init?: RequestInit) => {
      const url = String(input);
      if (url.includes('/smart-shift')) {
        const requested = new URL(url, 'http://localhost').searchParams.get('jobId');
        const selected = jobsAfterEdit.find(j => j.id === requested)?.id ?? jobsAfterEdit[0].id;
        const model = makeReadyModel(jobsAfterEdit, selected);
        return Response.json({ model, presentation: buildSmartShiftPresentation(model, { jobId: selected }) });
      }
      void init;
      return Response.json({ ok: true });
    });
    vi.stubGlobal('fetch', fetchMock);
    return fetchMock;
  }

  function renderOn(jobs: SiteLoadProfile[], selectedId: string) {
    const initialModel = makeReadyModel(jobs, selectedId);
    getSiteStore('s1').hydrate(storeInitial());
    render(
      <SmartShiftView
        siteId="s1"
        initialModel={initialModel}
        initialPresentation={buildSmartShiftPresentation(initialModel, { jobId: selectedId })}
      />,
    );
    fireEvent.click(screen.getByRole('button', { name: 'Manage Jobs' }));
  }

  function pressedText(): string {
    return Array.from(document.querySelectorAll('[aria-pressed="true"]'))
      .map(el => el.textContent ?? '')
      .join('|');
  }

  it('keeps the job on screen when reordering with no cookie', async () => {
    const j1 = makeJob('j1', 'Dishwasher', true, 0);
    const j2 = makeJob('j2', 'Dryer', false, 1);
    const fetchMock = stubServer([{ ...j2, sortOrder: 0 }, { ...j1, sortOrder: 1 }]);
    renderOn([j1, j2], 'j1');

    fireEvent.click(screen.getByRole('button', { name: 'Move Dishwasher down' }));

    await waitFor(() => {
      expect(fetchMock).toHaveBeenCalledWith(
        '/api/site/s1/smart-shift?jobId=j1',
        expect.objectContaining({ cache: 'no-store' }),
      );
    });
    await waitFor(() => expect(pressedText()).toContain('Dishwasher'));
    expect(pressedText()).not.toContain('Dryer');
  });

  it('keeps the job on screen when renaming with no cookie', async () => {
    const j1 = makeJob('j1', 'Dishwasher', true, 0);
    const j2 = makeJob('j2', 'Dryer', false, 1);
    const fetchMock = stubServer([j1, { ...j2, name: 'Tumble dryer' }]);
    renderOn([j1, j2], 'j2');

    fireEvent.click(screen.getAllByRole('button', { name: 'Edit' })[1]);
    fireEvent.change(screen.getByLabelText(/name/i), { target: { value: 'Tumble dryer' } });
    fireEvent.click(screen.getByRole('button', { name: 'Save Job' }));

    await waitFor(() => {
      expect(fetchMock).toHaveBeenCalledWith(
        '/api/site/s1/smart-shift?jobId=j2',
        expect.objectContaining({ cache: 'no-store' }),
      );
    });
    await waitFor(() => expect(pressedText()).toContain('Tumble dryer'));
    expect(pressedText()).not.toContain('Dishwasher');
  });

  it('moves to the first job when the job on screen is deleted', async () => {
    const j1 = makeJob('j1', 'Dishwasher', true, 0);
    const j2 = makeJob('j2', 'Dryer', false, 1);
    stubServer([j2]);
    renderOn([j1, j2], 'j1');

    fireEvent.click(screen.getAllByRole('button', { name: 'Delete' })[0]);
    fireEvent.click(screen.getByRole('button', { name: 'Confirm Delete' }));

    await waitFor(() => expect(pressedText()).toContain('Dryer'));
    expect(pressedText()).not.toContain('Dishwasher');
  });
});

describe('SmartShiftView revalidation via SiteStore', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    resetSiteStoresForTests();
    setVisibilityState('visible');
  });

  afterEach(() => {
    cleanup();
    vi.useRealTimers();
    vi.unstubAllGlobals();
    resetSiteStoresForTests();
  });

  it('does not refetch on baseline store hydration, then revalidates on todayEtag advance while preserving selected job', async () => {
    const jobs = [makeJob('j1', 'Dishwasher', true, 0), makeJob('j2', 'Dryer', false, 1)];
    const initialModel = makeReadyModel(jobs, 'j1');
    const initialPresentation = buildSmartShiftPresentation(initialModel, { jobId: 'j1' });

    const refreshedModel = makeReadyModel(jobs, 'j1', {
      energyDataThrough: '2026-11-28T16:10:00Z',
      calculatedAt: '2026-11-28T16:10:00Z',
    });
    const refreshedPresentation = buildSmartShiftPresentation(refreshedModel, { jobId: 'j2' });

    const fetchMock = vi.fn(async (input: RequestInfo | URL) => {
      const url = String(input);
      if (url.includes('/api/site/s1/jobs')) {
        return Response.json({ ok: true });
      }
      return Response.json({
        model: refreshedModel,
        presentation: refreshedPresentation,
      });
    });
    vi.stubGlobal('fetch', fetchMock);

    const store = getSiteStore('s1');
    store.hydrate(storeInitial());

    render(
      <SmartShiftView
        siteId="s1"
        initialModel={initialModel}
        initialPresentation={initialPresentation}
      />,
    );

    // Baseline hydration matching initialModel must not trigger a refetch.
    expect(fetchMock).not.toHaveBeenCalled();

    // User switches to Dryer locally.
    fireEvent.click(screen.getByRole('button', { name: /Dryer/i }));
    await waitFor(() => {
      expect(screen.getByRole('button', { name: /Dryer/i }).getAttribute('aria-pressed')).toBe('true');
    });
    expect(fetchMock).not.toHaveBeenCalled();
    fetchMock.mockClear();

    // SiteStore receives a newer todayEtag / fetchedAt.
    act(() => {
      store.hydrate(
        storeInitial({
          today: dayRecord('2026-11-28', '2026-11-28T16:10:00Z'),
          todayEtag: '"t2"',
        }),
      );
    });

    await waitFor(() => {
      expect(fetchMock).toHaveBeenCalledTimes(1);
    });
    expect(fetchMock).toHaveBeenCalledWith(
      '/api/site/s1/smart-shift?jobId=j2',
      expect.objectContaining({ cache: 'no-store' }),
    );
    // Dryer remains selected and the refreshed timestamp is rendered in details.
    expect(screen.getByRole('button', { name: /Dryer/i }).getAttribute('aria-pressed')).toBe('true');
    fireEvent.click(screen.getByRole('button', { name: /How this is worked out/i }));
    expect(screen.getByText(/Energy usage through/i).textContent).toContain('4:10 PM');
  });

  it('revalidates when HISTORY_CHANGED_EVENT fires for this site and deduplicates concurrent triggers', async () => {
    const jobs = [makeJob('j1', 'Dishwasher', true, 0)];
    const initialModel = makeReadyModel(jobs, 'j1');
    const initialPresentation = buildSmartShiftPresentation(initialModel, { jobId: 'j1' });

    const refreshedModel = makeReadyModel(jobs, 'j1', {
      energyDataThrough: '2026-11-28T16:15:00Z',
      calculatedAt: '2026-11-28T16:15:00Z',
    });
    const refreshedPresentation = buildSmartShiftPresentation(refreshedModel, { jobId: 'j1' });

    let resolveFetch!: (res: Response) => void;
    const fetchMock = vi.fn(
      () =>
        new Promise<Response>((resolve) => {
          resolveFetch = resolve;
        }),
    );
    vi.stubGlobal('fetch', fetchMock);

    const store = getSiteStore('s1');
    store.hydrate(storeInitial());

    render(
      <SmartShiftView
        siteId="s1"
        initialModel={initialModel}
        initialPresentation={initialPresentation}
      />,
    );

    // Event for a different site is ignored.
    act(() => {
      window.dispatchEvent(
        new CustomEvent<HistoryChangedDetail>(HISTORY_CHANGED_EVENT, {
          detail: { siteId: 'other-site', changedDays: ['2026-11-25'] },
        }),
      );
    });
    expect(fetchMock).not.toHaveBeenCalled();

    // Trigger via todayEtag advance and concurrent HISTORY_CHANGED_EVENTs (same state).
    act(() => {
      store.hydrate(
        storeInitial({
          today: dayRecord('2026-11-28', '2026-11-28T16:15:00Z'),
          todayEtag: '"t2"',
        }),
      );
      window.dispatchEvent(
        new CustomEvent<HistoryChangedDetail>(HISTORY_CHANGED_EVENT, {
          detail: { siteId: 's1', changedDays: ['2026-11-28'] },
        }),
      );
      window.dispatchEvent(
        new CustomEvent<HistoryChangedDetail>(HISTORY_CHANGED_EVENT, {
          detail: { siteId: 's1', changedDays: ['2026-11-25'] },
        }),
      );
    });

    // Only one in-flight request is sent while the first is pending.
    expect(fetchMock).toHaveBeenCalledTimes(1);

    await act(async () => {
      resolveFetch(
        Response.json({
          model: refreshedModel,
          presentation: refreshedPresentation,
        }),
      );
    });
    // The second HISTORY_CHANGED_EVENT arrived while the first request was in flight,
    // so exactly one trailing revalidation runs after the first completes.
    expect(fetchMock).toHaveBeenCalledTimes(2);
  });

  it('revalidates when stale (> 15 min) on visibility regain', async () => {
    vi.useFakeTimers();
    vi.setSystemTime(new Date('2026-11-28T16:00:00Z'));

    const jobs = [makeJob('j1', 'Dishwasher', true, 0)];
    const initialModel = makeReadyModel(jobs, 'j1');
    const initialPresentation = buildSmartShiftPresentation(initialModel, { jobId: 'j1' });

    const refreshedModel = makeReadyModel(jobs, 'j1', {
      calculatedAt: '2026-11-28T16:16:00Z',
    });
    const refreshedPresentation = buildSmartShiftPresentation(refreshedModel, { jobId: 'j1' });

    const fetchMock = vi.fn(async () =>
      Response.json({
        model: refreshedModel,
        presentation: refreshedPresentation,
      }),
    );
    vi.stubGlobal('fetch', fetchMock);

    const store = getSiteStore('s1');
    store.hydrate(storeInitial());

    render(
      <SmartShiftView
        siteId="s1"
        initialModel={initialModel}
        initialPresentation={initialPresentation}
      />,
    );

    expect(fetchMock).not.toHaveBeenCalled();

    // Tab hides, 16 minutes pass, tab becomes visible again.
    act(() => {
      setVisibilityState('hidden');
      document.dispatchEvent(new Event('visibilitychange'));
      vi.advanceTimersByTime(16 * 60 * 1000);
      setVisibilityState('visible');
      document.dispatchEvent(new Event('visibilitychange'));
    });

    await act(async () => {
      await Promise.resolve();
    });

    expect(fetchMock).toHaveBeenCalledTimes(1);
    expect(fetchMock).toHaveBeenCalledWith(
      '/api/site/s1/smart-shift?jobId=j1',
      expect.objectContaining({ cache: 'no-store' }),
    );
  });

  it('skips revalidation while car-edit debounce or mutation is active and retries once idle', async () => {
    vi.useFakeTimers();
    vi.setSystemTime(new Date('2026-11-28T16:00:00Z'));

    const jobs = [makeCarJob('car', 'Model 3', true, 0)];
    const initialModel = makeReadyModel(jobs, 'car');
    const initialPresentation = buildSmartShiftPresentation(initialModel, { jobId: 'car' });

    const updatedCarModel = makeReadyModel(jobs, 'car', {
      calculatedAt: '2026-11-28T16:00:01Z',
    });
    const updatedCarPresentation = buildSmartShiftPresentation(updatedCarModel, { jobId: 'car' });

    const revalidatedModel = makeReadyModel(jobs, 'car', {
      energyDataThrough: '2026-11-28T16:05:00Z',
      calculatedAt: '2026-11-28T16:05:00Z',
    });
    const revalidatedPresentation = buildSmartShiftPresentation(revalidatedModel, { jobId: 'car' });

    const fetchMock = vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
      const url = String(input);
      if (init?.method === 'PATCH' && url.includes('includeSmartShift=1')) {
        return Response.json({
          model: updatedCarModel,
          presentation: updatedCarPresentation,
        });
      }
      return Response.json({
        model: revalidatedModel,
        presentation: revalidatedPresentation,
      });
    });
    vi.stubGlobal('fetch', fetchMock);

    const store = getSiteStore('s1');
    store.hydrate(storeInitial());

    render(
      <SmartShiftView
        siteId="s1"
        initialModel={initialModel}
        initialPresentation={initialPresentation}
      />,
    );

    // Start a car quick-edit (enters 220ms debounce and sets isUpdating=true).
    fireEvent.click(screen.getByRole('button', { name: 'Increase target charge by 5%' }));

    // Trigger revalidation while car-edit debounce is pending: must be skipped.
    act(() => {
      window.dispatchEvent(
        new CustomEvent<HistoryChangedDetail>(HISTORY_CHANGED_EVENT, {
          detail: { siteId: 's1', changedDays: ['2026-11-27'] },
        }),
      );
    });
    expect(fetchMock).not.toHaveBeenCalled();

    // Advance past 220ms debounce and flush async PATCH + idle retry GET.
    await act(async () => {
      vi.advanceTimersByTime(250);
      await Promise.resolve();
      await Promise.resolve();
      await Promise.resolve();
    });

    const urls = fetchMock.mock.calls.map(([input]) => String(input));
    expect(urls).toContain('/api/site/s1/jobs/car?includeSmartShift=1');
    expect(urls).toContain('/api/site/s1/smart-shift?jobId=car');
  });

  it('cancels and ignores an in-flight revalidation response when a car edit begins', async () => {
    vi.useFakeTimers();
    vi.setSystemTime(new Date('2026-11-28T16:00:00Z'));

    const jobs = [makeCarJob('car', 'Model 3', true, 0)];
    const initialModel = makeReadyModel(jobs, 'car');
    const initialPresentation = buildSmartShiftPresentation(initialModel, { jobId: 'car' });

    const staleRevalModel = makeReadyModel(jobs, 'car', {
      energyDataThrough: '2026-11-28T15:00:00Z',
    });
    const staleRevalPresentation = buildSmartShiftPresentation(staleRevalModel, { jobId: 'car' });

    const editedJobs = [
      {
        ...jobs[0],
        carSettings: { ...jobs[0].carSettings!, targetStateOfCharge: 65 },
        energyKwh: 20,
      },
    ];
    const editedModel = makeReadyModel(editedJobs, 'car', {
      energyDataThrough: '2026-11-28T16:05:00Z',
      calculatedAt: '2026-11-28T16:05:00Z',
    });
    const editedPresentation = buildSmartShiftPresentation(editedModel, { jobId: 'car' });

    let resolveReval!: (res: Response) => void;
    let revalSignal: AbortSignal | null | undefined;
    const fetchMock = vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
      const url = String(input);
      if (url.includes('/api/site/s1/smart-shift')) {
        revalSignal = init?.signal;
        return new Promise<Response>((resolve) => {
          resolveReval = resolve;
        });
      }
      return Response.json({ model: editedModel, presentation: editedPresentation });
    });
    vi.stubGlobal('fetch', fetchMock);

    const store = getSiteStore('s1');
    store.hydrate(storeInitial());

    render(
      <SmartShiftView
        siteId="s1"
        initialModel={initialModel}
        initialPresentation={initialPresentation}
      />,
    );

    // Start background revalidation.
    act(() => {
      window.dispatchEvent(
        new CustomEvent<HistoryChangedDetail>(HISTORY_CHANGED_EVENT, {
          detail: { siteId: 's1', changedDays: ['2026-11-27'] },
        }),
      );
    });
    expect(fetchMock).toHaveBeenCalledTimes(1);
    expect(revalSignal?.aborted).toBe(false);

    // User starts a car edit while revalidation is still in flight -> aborts revalidation.
    fireEvent.click(screen.getByRole('button', { name: 'Increase target charge by 5%' }));
    expect(revalSignal?.aborted).toBe(true);

    // Finish the car edit.
    await act(async () => {
      vi.advanceTimersByTime(250);
      await Promise.resolve();
      await Promise.resolve();
    });

    // Even if the stale revalidation promise resolves late, it must not overwrite the edited model.
    await act(async () => {
      resolveReval(
        Response.json({
          model: staleRevalModel,
          presentation: staleRevalPresentation,
        }),
      );
      await Promise.resolve();
    });

    expect(screen.getByRole('button', { name: /Model 3/i }).textContent).toContain('20 kWh');
  });

  it('calls router.refresh() at most once on 401', async () => {
    const jobs = [makeJob('j1', 'Dishwasher', true, 0)];
    const initialModel = makeReadyModel(jobs, 'j1');
    const initialPresentation = buildSmartShiftPresentation(initialModel, { jobId: 'j1' });

    const fetchMock = vi.fn(async () => new Response(JSON.stringify({ error: 'Unauthorized' }), { status: 401 }));
    vi.stubGlobal('fetch', fetchMock);

    const store = getSiteStore('s1');
    store.hydrate(storeInitial());

    render(
      <SmartShiftView
        siteId="s1"
        initialModel={initialModel}
        initialPresentation={initialPresentation}
      />,
    );

    act(() => {
      window.dispatchEvent(
        new CustomEvent<HistoryChangedDetail>(HISTORY_CHANGED_EVENT, {
          detail: { siteId: 's1', changedDays: ['2026-11-27'] },
        }),
      );
    });

    await waitFor(() => {
      expect(routerRefreshMock).toHaveBeenCalledTimes(1);
    });

    // Further triggers must not call router.refresh() or refetch after 401.
    act(() => {
      store.hydrate(
        storeInitial({
          today: dayRecord('2026-11-28', '2026-11-28T16:10:00Z'),
          todayEtag: '"t2"',
        }),
      );
      window.dispatchEvent(
        new CustomEvent<HistoryChangedDetail>(HISTORY_CHANGED_EVENT, {
          detail: { siteId: 's1', changedDays: ['2026-11-26'] },
        }),
      );
    });

    expect(routerRefreshMock).toHaveBeenCalledTimes(1);
    expect(fetchMock).toHaveBeenCalledTimes(1);
  });

  it('queues one trailing revalidation when HISTORY_CHANGED_EVENT arrives during an in-flight refresh', async () => {
    const jobs = [makeJob('j1', 'Dishwasher', true, 0)];
    const initialModel = makeReadyModel(jobs, 'j1');
    const initialPresentation = buildSmartShiftPresentation(initialModel, { jobId: 'j1' });

    const firstModel = makeReadyModel(jobs, 'j1', {
      energyDataThrough: '2026-11-28T16:15:00Z',
      calculatedAt: '2026-11-28T16:15:00Z',
    });
    const firstPresentation = buildSmartShiftPresentation(firstModel, { jobId: 'j1' });

    const trailingModel = makeReadyModel(jobs, 'j1', {
      energyDataThrough: '2026-11-28T16:20:00Z',
      calculatedAt: '2026-11-28T16:20:00Z',
    });
    const trailingPresentation = buildSmartShiftPresentation(trailingModel, { jobId: 'j1' });

    const resolvers: Array<(res: Response) => void> = [];
    const fetchMock = vi.fn(
      () =>
        new Promise<Response>((resolve) => {
          resolvers.push(resolve);
        }),
    );
    vi.stubGlobal('fetch', fetchMock);

    const store = getSiteStore('s1');
    store.hydrate(storeInitial());

    render(
      <SmartShiftView
        siteId="s1"
        initialModel={initialModel}
        initialPresentation={initialPresentation}
      />,
    );

    // Kick off first revalidation from a history fill slice.
    act(() => {
      window.dispatchEvent(
        new CustomEvent<HistoryChangedDetail>(HISTORY_CHANGED_EVENT, {
          detail: { siteId: 's1', changedDays: ['2026-11-24'] },
        }),
      );
    });
    expect(fetchMock).toHaveBeenCalledTimes(1);

    // Two more past-day fill slices land while the first GET is still in flight.
    act(() => {
      window.dispatchEvent(
        new CustomEvent<HistoryChangedDetail>(HISTORY_CHANGED_EVENT, {
          detail: { siteId: 's1', changedDays: ['2026-11-25'] },
        }),
      );
      window.dispatchEvent(
        new CustomEvent<HistoryChangedDetail>(HISTORY_CHANGED_EVENT, {
          detail: { siteId: 's1', changedDays: ['2026-11-26'] },
        }),
      );
    });
    expect(fetchMock).toHaveBeenCalledTimes(1);

    // Resolving the first request schedules exactly one trailing revalidation.
    await act(async () => {
      resolvers[0](
        Response.json({
          model: firstModel,
          presentation: firstPresentation,
        }),
      );
    });
    await waitFor(() => {
      expect(fetchMock).toHaveBeenCalledTimes(2);
    });

    // Resolving the trailing request settles with no further fetches.
    await act(async () => {
      resolvers[1](
        Response.json({
          model: trailingModel,
          presentation: trailingPresentation,
        }),
      );
    });
    expect(fetchMock).toHaveBeenCalledTimes(2);
  });
});
