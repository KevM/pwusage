'use client';

import { useEffect, useState } from 'react';
import Link from 'next/link';
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from '@/components/ui/Card';
import { Button } from '@/components/ui/Button';
import type { SiteHistoryOnboardingRow } from '@/lib/history-onboarding-repo';
import type { SiteSolarLayoutRow } from '@/lib/solar-layout-repo';
import { SolarSystemCompass, type SolarSystemPresentation } from '@/lib/solar-system-presentation';
import { HomeLocationPicker } from './HomeLocationPicker';
import { ManualSolarLayoutDialog } from './ManualSolarLayoutDialog';
import { SolarDayStrip } from './SolarDayStrip';

interface SolarSystemResponse {
  onboarding: SiteHistoryOnboardingRow | null;
  solarLayout: SiteSolarLayoutRow | null;
  presentation: SolarSystemPresentation;
}

interface SolarSystemCardProps {
  siteId: string;
}

export function SolarSystemCard({ siteId }: SolarSystemCardProps) {
  const [data, setData] = useState<SolarSystemResponse | null>(null);
  const [loading, setLoading] = useState(true);
  const [restarting, setRestarting] = useState(false);
  const [clearingManual, setClearingManual] = useState(false);
  const [dialogOpen, setDialogOpen] = useState(false);

  useEffect(() => {
    let active = true;
    const load = async () => {
      try {
        const res = await fetch(`/api/site/${siteId}/solar-system?ackReveal=1`, {
          credentials: 'include',
        });
        if (!res.ok || !active) return;
        const json = (await res.json()) as SolarSystemResponse;
        if (active) setData(json);
      } finally {
        if (active) setLoading(false);
      }
    };
    void load();
    return () => {
      active = false;
    };
  }, [siteId]);

  const handleRestart = async () => {
    setRestarting(true);
    try {
      const res = await fetch(`/api/site/${siteId}/onboarding/restart`, {
        method: 'POST',
        credentials: 'include',
      });
      if (res.ok) {
        const json = (await res.json()) as SolarSystemResponse;
        setData(json);
      }
    } finally {
      setRestarting(false);
    }
  };

  const handleClearManual = async () => {
    setClearingManual(true);
    try {
      const res = await fetch(`/api/site/${siteId}/solar-layout/manual`, {
        method: 'DELETE',
        credentials: 'include',
      });
      if (res.ok) {
        const json = (await res.json()) as SolarSystemResponse;
        setData(json);
      }
    } finally {
      setClearingManual(false);
    }
  };

  const presentation = data?.presentation ?? null;
  const solarLayout = data?.solarLayout ?? null;
  const effective = presentation?.effectiveLayout ?? null;

  return (
    <Card id="solar-system">
      <CardHeader
        action={
          presentation ? (
            <span className="inline-flex items-center rounded-full bg-gray-100 dark:bg-slate-800 px-2.5 py-0.5 text-xs font-medium text-gray-800 dark:text-gray-200">
              {presentation.rowValue}
            </span>
          ) : null
        }
      >
        <CardTitle>Solar System</CardTitle>
        <CardDescription>
          Detects panel size, direction, and tilt from your solar history.
        </CardDescription>
      </CardHeader>

      <CardContent className="space-y-6">
        {loading && !presentation ? (
          <p className="text-sm text-gray-500">Loading solar system status…</p>
        ) : presentation ? (
          <>
            <div className="space-y-3">
              {presentation.statusLine && (
                <p className="text-sm text-gray-700 dark:text-gray-300">{presentation.statusLine}</p>
              )}

              {presentation.action === 'reconnectTesla' && (
                <div>
                  <Link href={`/login?callback=${encodeURIComponent(`/site/${siteId}?view=settings#solar-system`)}`} prefetch={false}>
                    <Button variant="outline" size="sm">Reconnect Tesla</Button>
                  </Link>
                </div>
              )}

              <SolarDayStrip days={presentation.days} countsText={presentation.countsText} />

              {effective && (
                <div className="rounded-lg border border-gray-200 dark:border-slate-800 p-4 space-y-2">
                  <div className="flex flex-wrap items-center justify-between gap-2">
                    <p className="text-sm font-medium text-gray-900 dark:text-white">
                      {effective.totalDcKwp.toFixed(1)} kW total
                      {effective.isManual
                        ? ' · Entered by you'
                        : ` · ${effective.confidence} confidence`}
                    </p>
                  </div>
                  <ul className="space-y-1 text-xs text-gray-600 dark:text-gray-300">
                    {effective.planes.map((plane, idx) => (
                      <li key={idx}>
                        {plane.label ? `${plane.label} · ` : ''}
                        {plane.dcKwp.toFixed(1)} kW · {SolarSystemCompass.abbreviation(plane.azimuth)} ({Math.round(plane.azimuth)}°) · {Math.round(plane.tilt)}° tilt
                      </li>
                    ))}
                  </ul>
                </div>
              )}

              <div className="flex flex-wrap gap-2">
                <Button
                  type="button"
                  variant="outline"
                  size="sm"
                  disabled={restarting}
                  onClick={handleRestart}
                >
                  {restarting ? 'Checking…' : 'Check History Again'}
                </Button>
                <Button
                  type="button"
                  variant="outline"
                  size="sm"
                  onClick={() => setDialogOpen(true)}
                >
                  {presentation.hasManualLayout ? 'Edit' : 'Enter System Manually'}
                </Button>
                {presentation.hasManualLayout && (
                  <Button
                    type="button"
                    variant="outline"
                    size="sm"
                    disabled={clearingManual}
                    onClick={handleClearManual}
                  >
                    Clear Custom System
                  </Button>
                )}
              </div>
            </div>

            <div className="border-t border-gray-200 dark:border-slate-800 pt-4">
              <HomeLocationPicker
                siteId={siteId}
                latitude={solarLayout?.latitude ?? null}
                longitude={solarLayout?.longitude ?? null}
                locationSource={solarLayout?.locationSource ?? null}
                onSaved={(updated) => setData(updated as SolarSystemResponse)}
              />
            </div>

            <ManualSolarLayoutDialog
              siteId={siteId}
              open={dialogOpen}
              initialManual={solarLayout?.manualLayout ?? null}
              detectedResult={solarLayout?.result ?? null}
              onClose={() => setDialogOpen(false)}
              onSaved={(updated) => setData(updated as SolarSystemResponse)}
            />
          </>
        ) : null}
      </CardContent>
    </Card>
  );
}
