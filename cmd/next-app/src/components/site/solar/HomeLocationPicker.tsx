'use client';

import { useState } from 'react';
import { Button } from '@/components/ui/Button';
import { Input, Label } from '@/components/ui/Form';
import type { LocationSearchResult } from '@/lib/location-search';

export interface SelectedLocationValue {
  latitude: number;
  longitude: number;
  source: 'device' | 'searched';
  countryCode?: string | null;
  label?: string;
}

interface HomeLocationPickerProps {
  siteId: string;
  latitude: number | null;
  longitude: number | null;
  locationSource: string | null;
  disabled?: boolean;
  /** When provided, selection is deferred to the parent form instead of calling the API immediately. */
  onSelectPending?: (location: SelectedLocationValue | null) => void;
  onSaved?: (data: unknown) => void;
}

function roundTwoDecimals(value: number): number {
  const rounded = Math.round(value * 100) / 100;
  return Object.is(rounded, -0) ? 0 : rounded;
}

export function HomeLocationPicker({
  siteId,
  latitude,
  longitude,
  locationSource,
  disabled = false,
  onSelectPending,
  onSaved,
}: HomeLocationPickerProps) {
  const [query, setQuery] = useState('');
  const [lastSearchedQuery, setLastSearchedQuery] = useState<string | null>(null);
  const [results, setResults] = useState<LocationSearchResult[]>([]);
  const [searching, setSearching] = useState(false);
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [pendingLabel, setPendingLabel] = useState<string | null>(null);

  const saveLocation = async (loc: SelectedLocationValue) => {
    if (onSelectPending) {
      setPendingLabel(loc.label ?? `${loc.latitude.toFixed(2)}, ${loc.longitude.toFixed(2)}`);
      setResults([]);
      setError(null);
      // Browser location set `saving` before asking for coordinates; nothing is saved here.
      setSaving(false);
      onSelectPending(loc);
      return;
    }

    setSaving(true);
    setError(null);
    try {
      const res = await fetch(`/api/site/${siteId}/solar-layout/location`, {
        method: 'PUT',
        credentials: 'include',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          latitude: loc.latitude,
          longitude: loc.longitude,
          source: loc.source,
          ...(loc.countryCode ? { countryCode: loc.countryCode } : {}),
        }),
      });
      const data = await res.json();
      if (!res.ok) {
        setError(typeof data?.error === 'string' ? data.error : 'Could not save location.');
        return;
      }
      setResults([]);
      setQuery('');
      setLastSearchedQuery(null);
      onSaved?.(data);
    } catch {
      setError('Could not save location.');
    } finally {
      setSaving(false);
    }
  };

  const handleClear = async () => {
    if (onSelectPending) {
      setPendingLabel(null);
      onSelectPending(null);
      return;
    }

    setSaving(true);
    setError(null);
    try {
      const res = await fetch(`/api/site/${siteId}/solar-layout/location`, {
        method: 'DELETE',
        credentials: 'include',
      });
      const data = await res.json();
      if (!res.ok) {
        setError(typeof data?.error === 'string' ? data.error : 'Could not clear location.');
        return;
      }
      onSaved?.(data);
    } catch {
      setError('Could not clear location.');
    } finally {
      setSaving(false);
    }
  };

  const handleBrowserLocation = () => {
    if (typeof navigator === 'undefined' || !navigator.geolocation) {
      setError('Browser location is not available here. Try searching by ZIP or city.');
      return;
    }
    setSaving(true);
    setError(null);
    navigator.geolocation.getCurrentPosition(
      (pos) => {
        const lat = roundTwoDecimals(pos.coords.latitude);
        const lon = roundTwoDecimals(pos.coords.longitude);
        void saveLocation({
          latitude: lat,
          longitude: lon,
          source: 'device',
          label: `${lat.toFixed(2)}, ${lon.toFixed(2)}`,
        });
      },
      () => {
        setSaving(false);
        setError('Could not read browser location. Try searching by ZIP or city.');
      },
      { enableHighAccuracy: false, timeout: 10_000 },
    );
  };

  const handleSearch = async () => {
    const trimmed = query.trim();
    if (trimmed.length < 2) {
      setResults([]);
      return;
    }
    setSearching(true);
    setError(null);
    try {
      const res = await fetch(
        `/api/site/${siteId}/solar-layout/location-search?q=${encodeURIComponent(trimmed)}`,
        { credentials: 'include' },
      );
      const data = await res.json();
      if (!res.ok) {
        setError(typeof data?.error === 'string' ? data.error : 'Location search unavailable.');
        return;
      }
      const nextResults = Array.isArray(data.results) ? (data.results as LocationSearchResult[]) : [];
      setLastSearchedQuery(trimmed);
      setResults(nextResults);
    } catch {
      setError('Location search unavailable.');
    } finally {
      setSearching(false);
    }
  };

  const hasSaved = latitude !== null && longitude !== null;
  const hasSelection = hasSaved || Boolean(pendingLabel);

  return (
    <div className="space-y-3">
      <div className="flex flex-wrap items-center justify-between gap-2">
        <div>
          <Label className="text-sm font-medium text-gray-900 dark:text-gray-100">Home Location</Label>
          <p className="text-xs text-gray-500 dark:text-gray-400">
            Used to work out which way your panels face. Stored rounded to about 1 km.
          </p>
        </div>
        {hasSelection && (
          <Button
            type="button"
            variant="outline"
            size="sm"
            disabled={disabled || saving}
            onClick={handleClear}
          >
            Clear Location
          </Button>
        )}
      </div>

      {hasSaved && !pendingLabel && (
        <p className="text-xs text-gray-700 dark:text-gray-300">
          Saved coordinates: {latitude.toFixed(2)}, {longitude.toFixed(2)}
          {locationSource ? ` · ${locationSource}` : ''}
        </p>
      )}

      {pendingLabel && (
        <p className="text-xs text-emerald-700 dark:text-emerald-300">
          Selected: {pendingLabel}
        </p>
      )}

      {!hasSelection && (
        <>
          <div className="flex flex-col gap-2 sm:flex-row">
            <Button
              type="button"
              variant="outline"
              size="sm"
              disabled={disabled || saving}
              onClick={handleBrowserLocation}
            >
              Use Browser Location
            </Button>
            <div className="flex flex-1 gap-2">
              <Input
                type="text"
                value={query}
                onChange={(e) => setQuery(e.target.value)}
                onKeyDown={(e) => {
                  if (e.key === 'Enter') {
                    if (e.nativeEvent.isComposing || e.keyCode === 229) return;
                    e.preventDefault();
                    void handleSearch();
                  }
                }}
                placeholder="ZIP code or city"
                disabled={disabled || saving}
                aria-label="ZIP code or city"
              />
              <Button
                type="button"
                variant="outline"
                size="sm"
                disabled={disabled || saving || searching || query.trim().length < 2}
                onClick={handleSearch}
              >
                {searching ? 'Searching…' : 'Search'}
              </Button>
            </div>
          </div>

          {results.length > 0 && (
            <div className="space-y-1.5">
              <p className="text-xs font-medium text-gray-600 dark:text-gray-300">
                Select a location to save:
              </p>
              <ul className="divide-y divide-gray-200 dark:divide-slate-800 rounded-md border border-blue-200 dark:border-blue-900/60 bg-white dark:bg-slate-900">
                {results.map((item) => (
                  <li key={item.id}>
                    <button tabIndex={0}
                      type="button"
                      disabled={disabled || saving}
                      onClick={() =>
                        void saveLocation({
                          latitude: item.latitude,
                          longitude: item.longitude,
                          source: 'searched',
                          countryCode: item.countryCode,
                          label: item.label,
                        })
                      }
                      className="w-full px-3 py-2 text-left text-sm hover:bg-blue-50/70 dark:hover:bg-slate-800 flex items-center justify-between gap-2"
                    >
                      <span className="text-gray-900 dark:text-gray-100">{item.label}</span>
                      <span className="inline-flex items-center gap-2 shrink-0">
                        <span className="text-xs text-gray-500 dark:text-gray-400 tabular-nums">
                          {item.latitude.toFixed(2)}, {item.longitude.toFixed(2)}
                        </span>
                        <span className="rounded bg-blue-600 px-2 py-0.5 text-xs font-medium text-white">
                          {saving ? 'Saving…' : 'Use'}
                        </span>
                      </span>
                    </button>
                  </li>
                ))}
              </ul>
            </div>
          )}

          {lastSearchedQuery && !searching && results.length === 0 && !error && (
            <p className="text-xs text-amber-700 dark:text-amber-300">
              No matching locations found for &ldquo;{lastSearchedQuery}&rdquo;. Try a nearby city name.
            </p>
          )}
        </>
      )}

      {error && <p className="text-xs text-red-600 dark:text-red-400">{error}</p>}
    </div>
  );
}
