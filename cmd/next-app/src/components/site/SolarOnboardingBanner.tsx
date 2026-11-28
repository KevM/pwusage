'use client';

import { useEffect, useRef, useState } from 'react';
import Link from 'next/link';
import { useRouter } from 'next/navigation';
import { Button } from '@/components/ui/Button';
import { createOnboardingRefreshNotifier } from '@/lib/onboarding-refresh-notifier';
import { siteSettingsHref } from '@/lib/site-settings';
import type { SiteHistoryOnboardingRow } from '@/lib/history-onboarding-repo';
import type { SiteSolarLayoutRow } from '@/lib/solar-layout-repo';
import type { SolarSystemPresentation } from '@/lib/solar-system-presentation';

interface SolarSystemResponse {
  onboarding: SiteHistoryOnboardingRow | null;
  solarLayout: SiteSolarLayoutRow | null;
  presentation: SolarSystemPresentation;
}

interface SolarOnboardingBannerProps {
  siteId: string;
}

export function shouldStepOnboardingOnLoad(
  onboarding: SiteHistoryOnboardingRow | null,
  presentation: Pick<SolarSystemPresentation, 'hasManualLayout'>,
): boolean {
  if (!onboarding) {
    return !presentation.hasManualLayout;
  }
  return onboarding.status === 'active' || onboarding.status === 'running';
}

type StepResponse = SolarSystemResponse & { outcome?: string; retryAfterSeconds?: number };

/**
 * The step body to apply, or null for an error response (e.g. 401 after the
 * session expires) so the banner keeps its last state instead of rendering a
 * body without a presentation. The 529 rate-limit response carries a full body.
 */
export function readStepResponse(status: number, body: unknown): StepResponse | null {
  if (!(status >= 200 && status < 300) && status !== 529) return null;
  if (!body || typeof body !== 'object') return null;
  const candidate = body as Partial<StepResponse>;
  if (!candidate.presentation || typeof candidate.presentation !== 'object') return null;
  return candidate as StepResponse;
}

/** Steps closer together than this count as one burst of imports. */
const MORE_STEPS_SOON_MS = 5_000;
const REFRESH_INTERVAL_MS = 30_000;

export function SolarOnboardingBanner({ siteId }: SolarOnboardingBannerProps) {
  const router = useRouter();
  const [state, setState] = useState<SolarSystemResponse | null>(null);
  const [dismissed, setDismissed] = useState(false);
  const timerRef = useRef<ReturnType<typeof setTimeout> | null>(null);
  const statusRef = useRef<SiteHistoryOnboardingRow['status'] | null>(null);

  useEffect(() => {
    let cancelled = false;
    // Onboarding imports older history that DataSyncer never reports, so refresh
    // the server-rendered views (Bill Outlook, Smart Shift) as it lands.
    const notifier = createOnboardingRefreshNotifier({
      minIntervalMs: REFRESH_INTERVAL_MS,
      now: () => Date.now(),
      refresh: () => router.refresh(),
    });

    const clearTimer = () => {
      if (timerRef.current) {
        clearTimeout(timerRef.current);
        timerRef.current = null;
      }
    };

    const scheduleNext = (delayMs: number) => {
      clearTimer();
      timerRef.current = setTimeout(() => {
        if (!cancelled) {
          void stepOnce();
        }
      }, delayMs);
    };

    const stepOnce = async () => {
      if (cancelled || document.visibilityState !== 'visible') return;
      try {
        const res = await fetch(`/api/site/${siteId}/onboarding/step`, {
          method: 'POST',
          credentials: 'include',
        });
        if (cancelled) return;
        const json = readStepResponse(res.status, await res.json().catch(() => null));
        if (!json) {
          // Keep the last state; resume on the next visit or tab focus.
          return;
        }
        statusRef.current = json.onboarding?.status ?? null;
        setState({
          onboarding: json.onboarding,
          solarLayout: json.solarLayout,
          presentation: json.presentation,
        });

        let nextDelayMs: number | null = null;
        if (res.status === 529 || json.outcome === 'rate_limited') {
          nextDelayMs = Math.max(json.retryAfterSeconds ?? 60, 5) * 1000;
        } else if (json.outcome === 'leased') {
          nextDelayMs = 4_000;
        } else if (json.outcome === 'waiting' && json.onboarding?.nextAttemptAt) {
          const untilMs = new Date(json.onboarding.nextAttemptAt).getTime() - Date.now();
          nextDelayMs = Math.max(untilMs, 5_000);
        } else if (json.onboarding?.status === 'active' || json.onboarding?.status === 'running') {
          nextDelayMs = 150;
        }
        notifier.observe(json.onboarding, {
          moreStepsSoon: nextDelayMs !== null && nextDelayMs < MORE_STEPS_SOON_MS,
        });
        if (nextDelayMs !== null) {
          scheduleNext(nextDelayMs);
        }
      } catch {
        if (!cancelled) {
          scheduleNext(10_000);
        }
      }
    };

    const init = async () => {
      try {
        const res = await fetch(`/api/site/${siteId}/solar-system`, {
          credentials: 'include',
        });
        if (!res.ok || cancelled) return;
        const json = (await res.json()) as SolarSystemResponse;
        statusRef.current = json.onboarding?.status ?? null;
        setState(json);
        notifier.observe(json.onboarding, { moreStepsSoon: true });
        if (shouldStepOnboardingOnLoad(json.onboarding, json.presentation)) {
          void stepOnce();
        }
      } catch {
        // Ignore transient initial fetch failure
      }
    };

    const onVisibilityChange = () => {
      if (document.visibilityState === 'visible') {
        const status = statusRef.current;
        if (status === 'active' || status === 'running') {
          void stepOnce();
        }
      } else {
        clearTimer();
      }
    };

    document.addEventListener('visibilitychange', onVisibilityChange);
    void init();

    return () => {
      cancelled = true;
      clearTimer();
      document.removeEventListener('visibilitychange', onVisibilityChange);
    };
  }, [siteId, router]);

  if (dismissed || !state?.presentation.showsBanner) {
    return null;
  }

  const { presentation } = state;

  const handleAcknowledge = () => {
    setDismissed(true);
    void fetch(`/api/site/${siteId}/solar-system?ackReveal=1`, {
      credentials: 'include',
    }).catch(() => undefined);
  };

  const settingsHref = siteSettingsHref(siteId, 'solar-system');

  if (presentation.bannerMode === 'found') {
    return (
      <div className="mb-4 rounded-lg border border-amber-200 dark:border-amber-900/60 bg-amber-50/70 dark:bg-amber-950/30 px-4 py-3 flex flex-wrap items-center justify-between gap-3">
        <div>
          <p className="text-sm font-medium text-gray-900 dark:text-white">
            {presentation.bannerTitle}
          </p>
          {presentation.bannerDetailText && (
            <p className="text-xs text-gray-600 dark:text-gray-300">
              {presentation.bannerDetailText}
            </p>
          )}
        </div>
        <div className="flex items-center gap-2">
          <Link tabIndex={0} href={settingsHref} onClick={handleAcknowledge}>
            <Button renderAs="span" variant="outline" size="sm">View System</Button>
          </Link>
          <Button type="button" variant="outline" size="sm" onClick={handleAcknowledge}>
            Dismiss
          </Button>
        </div>
      </div>
    );
  }

  if (presentation.bannerMode === 'needsLocation') {
    return (
      <div className="mb-4 rounded-lg border border-gray-200 dark:border-slate-800 bg-gray-50 dark:bg-slate-900/60 px-4 py-3 flex flex-wrap items-center justify-between gap-3">
        <p className="text-sm text-gray-800 dark:text-gray-200">
          Add your location to find your solar system
        </p>
        <Link tabIndex={0} href={settingsHref}>
          <Button renderAs="span" variant="outline" size="sm">Add Location</Button>
        </Link>
      </div>
    );
  }

  return (
    <div className="mb-4 rounded-lg border border-gray-200 dark:border-slate-800 bg-gray-50 dark:bg-slate-900/60 px-4 py-3 flex flex-wrap items-center justify-between gap-3">
      <div>
        <p className="text-sm font-medium text-gray-900 dark:text-white">
          Finding your solar system
        </p>
        {presentation.statusLine && (
          <p className="text-xs text-gray-600 dark:text-gray-300">
            {presentation.statusLine}
          </p>
        )}
      </div>
      <Link tabIndex={0} href={settingsHref}>
        <Button renderAs="span" variant="outline" size="sm">Details</Button>
      </Link>
    </div>
  );
}
