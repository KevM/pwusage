// @vitest-environment happy-dom

import { cleanup, render, waitFor } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import {
  HISTORY_CHANGED_EVENT,
  refreshTodayViaDayRefresh,
  runDataSync,
  type DataSyncDeps,
  type HistoryChangedDetail,
} from '@/lib/data-sync-client';
import { getSiteStore, resetSiteStoresForTests } from '@/lib/site-store/site-store';
import { DataSyncer } from './DataSyncer';

const { routerRefreshMock, refreshTodayViaDayRefreshMock, runDataSyncMock } = vi.hoisted(() => ({
  routerRefreshMock: vi.fn(),
  refreshTodayViaDayRefreshMock: vi.fn(),
  runDataSyncMock: vi.fn(),
}));

vi.mock('next/navigation', () => ({
  useRouter: () => ({
    refresh: routerRefreshMock,
    push: vi.fn(),
    replace: vi.fn(),
  }),
}));

vi.mock('@/lib/data-sync-client', async (importOriginal) => {
  const actual = await importOriginal<typeof import('@/lib/data-sync-client')>();
  return {
    ...actual,
    refreshTodayViaDayRefresh: refreshTodayViaDayRefreshMock,
    runDataSync: runDataSyncMock,
  };
});

describe('DataSyncer', () => {
  const start = new Date('2026-11-01T00:00:00Z');
  const end = new Date('2026-12-01T00:00:00Z');
  const viewDate = new Date();

  beforeEach(() => {
    vi.clearAllMocks();
    resetSiteStoresForTests();
    vi.mocked(refreshTodayViaDayRefresh).mockResolvedValue(false);
    vi.mocked(runDataSync).mockImplementation(async (deps: DataSyncDeps) => {
      deps.onHistoryChanged(['2026-11-27']);
      return true;
    });
  });

  afterEach(() => {
    cleanup();
    resetSiteStoresForTests();
  });

  it('refreshes the page and dispatches HISTORY_CHANGED_EVENT by default (refreshPage=true)', async () => {
    const events: HistoryChangedDetail[] = [];
    const onEvent = (e: Event) => {
      events.push((e as CustomEvent<HistoryChangedDetail>).detail);
    };
    window.addEventListener(HISTORY_CHANGED_EVENT, onEvent);

    try {
      render(<DataSyncer siteId="s1" siteTimezone="UTC" start={start} end={end} viewDate={viewDate} />);

      await waitFor(() => {
        expect(runDataSyncMock).toHaveBeenCalledTimes(1);
      });

      expect(refreshTodayViaDayRefreshMock).toHaveBeenCalledTimes(1);
      expect(routerRefreshMock).toHaveBeenCalledTimes(1);
      expect(events).toEqual([{ siteId: 's1', changedDays: ['2026-11-27'] }]);
    } finally {
      window.removeEventListener(HISTORY_CHANGED_EVENT, onEvent);
    }
  });

  it('skips router.refresh() when refreshPage is false while still running today refresh, sync, and HISTORY_CHANGED_EVENT', async () => {
    const events: HistoryChangedDetail[] = [];
    const onEvent = (e: Event) => {
      events.push((e as CustomEvent<HistoryChangedDetail>).detail);
    };
    window.addEventListener(HISTORY_CHANGED_EVENT, onEvent);

    const store = getSiteStore('s1');
    const refreshTodaySpy = vi.spyOn(store, 'refreshToday').mockResolvedValue({
      kind: 'ok',
      response: {
        version: 1,
        timeZone: 'UTC',
        status: 'changed',
        unchanged: false,
        day: null,
        etag: '"t2"',
      },
    });
    vi.mocked(refreshTodayViaDayRefresh).mockImplementation(async (deps, refreshToday) => {
      await refreshToday();
      deps.onHistoryChanged(['2026-11-28']);
      return true;
    });

    try {
      render(
        <DataSyncer
          siteId="s1"
          siteTimezone="UTC"
          start={start}
          end={end}
          viewDate={viewDate}
          refreshPage={false}
        />,
      );

      await waitFor(() => {
        expect(runDataSyncMock).toHaveBeenCalledTimes(1);
      });

      expect(refreshTodaySpy).toHaveBeenCalledTimes(1);
      expect(routerRefreshMock).not.toHaveBeenCalled();
      expect(events).toEqual([
        { siteId: 's1', changedDays: ['2026-11-28'] },
        { siteId: 's1', changedDays: ['2026-11-27'] },
      ]);
    } finally {
      window.removeEventListener(HISTORY_CHANGED_EVENT, onEvent);
    }
  });
});
