'use client';

import { useEffect, useRef, useState } from 'react';
import { Button } from '@/components/ui/Button';
import { Input, Label } from '@/components/ui/Form';
import type { ManualSolarFace, ManualSolarLayout, ManualSolarSystem } from '@/lib/solar-layout-repo';
import type { DetectedSolarLayoutDTO } from '@/lib/solar-layout-wasm';

const FOCUSABLE_SELECTOR =
  'input:not([disabled]), select:not([disabled]), textarea:not([disabled]), button:not([disabled]), a[href], [tabindex]:not([tabindex="-1"])';

export function getNextDialogFocusIndex(
  currentIndex: number,
  count: number,
  shiftKey: boolean,
): number {
  if (count <= 0) return -1;
  if (currentIndex < 0 || currentIndex >= count) {
    return shiftKey ? count - 1 : 0;
  }
  return (currentIndex + (shiftKey ? -1 : 1) + count) % count;
}

interface ManualSolarLayoutDialogProps {
  siteId: string;
  open: boolean;
  initialManual: ManualSolarLayout | null;
  detectedResult: DetectedSolarLayoutDTO | null;
  onClose: () => void;
  onSaved: (data: unknown) => void;
}

function buildInitialSystems(
  initialManual: ManualSolarLayout | null,
  detectedResult: DetectedSolarLayoutDTO | null,
): ManualSolarSystem[] {
  if (initialManual && initialManual.systems.length > 0) {
    return initialManual.systems.map((sys) => ({
      ...sys,
      faces: sys.faces.map((f) => ({ ...f })),
    }));
  }
  const largest = detectedResult?.planes?.[0];
  return [
    {
      faces: [
        {
          panelCount: 10,
          panelWatts: 400,
          ...(largest ? { azimuthDegrees: Math.round(largest.azimuth), tiltDegrees: Math.round(largest.tilt) } : {}),
        },
      ],
    },
  ];
}

export function ManualSolarLayoutDialog({
  siteId,
  open,
  initialManual,
  detectedResult,
  onClose,
  onSaved,
}: ManualSolarLayoutDialogProps) {
  const [systems, setSystems] = useState<ManualSolarSystem[]>(() =>
    buildInitialSystems(initialManual, detectedResult),
  );
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const dialogRef = useRef<HTMLDivElement>(null);
  const onCloseRef = useRef(onClose);
  const savingRef = useRef(saving);

  useEffect(() => {
    onCloseRef.current = onClose;
    savingRef.current = saving;
  }, [onClose, saving]);

  useEffect(() => {
    if (!open) return;

    const previouslyFocused =
      document.activeElement instanceof HTMLElement ? document.activeElement : null;
    const container = dialogRef.current;
    const initialFocusables = container
      ? Array.from(container.querySelectorAll<HTMLElement>(FOCUSABLE_SELECTOR))
      : [];
    initialFocusables[0]?.focus();

    const handleKeyDown = (event: KeyboardEvent) => {
      if (event.key === 'Escape') {
        if (!savingRef.current) {
          event.preventDefault();
          onCloseRef.current();
        }
        return;
      }

      if (event.key !== 'Tab' || !dialogRef.current) return;
      const focusables = Array.from(
        dialogRef.current.querySelectorAll<HTMLElement>(FOCUSABLE_SELECTOR),
      ).filter((el) => el.tabIndex >= 0);
      if (focusables.length === 0) return;

      event.preventDefault();
      const active = document.activeElement as HTMLElement | null;
      const currentIndex = active ? focusables.indexOf(active) : -1;
      const nextIndex = getNextDialogFocusIndex(currentIndex, focusables.length, event.shiftKey);
      focusables[nextIndex]?.focus();
    };

    document.addEventListener('keydown', handleKeyDown);
    return () => {
      document.removeEventListener('keydown', handleKeyDown);
      previouslyFocused?.focus();
    };
  }, [open]);

  if (!open) return null;

  const updateFace = (sysIdx: number, faceIdx: number, patch: Partial<ManualSolarFace>) => {
    setSystems((prev) =>
      prev.map((sys, si) =>
        si === sysIdx
          ? {
              ...sys,
              faces: sys.faces.map((face, fi) => (fi === faceIdx ? { ...face, ...patch } : face)),
            }
          : sys,
      ),
    );
  };

  const addFace = (sysIdx: number) => {
    setSystems((prev) =>
      prev.map((sys, si) => {
        if (si !== sysIdx) return sys;
        const lastWatts = sys.faces[sys.faces.length - 1]?.panelWatts ?? 400;
        return {
          ...sys,
          faces: [...sys.faces, { panelCount: 10, panelWatts: lastWatts }],
        };
      }),
    );
  };

  const removeFace = (sysIdx: number, faceIdx: number) => {
    setSystems((prev) =>
      prev.map((sys, si) =>
        si === sysIdx && sys.faces.length > 1
          ? { ...sys, faces: sys.faces.filter((_, fi) => fi !== faceIdx) }
          : sys,
      ),
    );
  };

  const handleSave = async (e: React.FormEvent) => {
    e.preventDefault();
    setSaving(true);
    setError(null);
    try {
      const res = await fetch(`/api/site/${siteId}/solar-layout/manual`, {
        method: 'PUT',
        credentials: 'include',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ systems }),
      });
      const data = await res.json();
      if (!res.ok) {
        setError(typeof data?.error === 'string' ? data.error : 'Could not save system details.');
        return;
      }
      onSaved(data);
      onClose();
    } catch {
      setError('Could not save system details.');
    } finally {
      setSaving(false);
    }
  };

  return (
    <div className="fixed inset-0 z-50 flex items-center justify-center bg-black/50 p-4">
      <div
        ref={dialogRef}
        role="dialog"
        aria-modal="true"
        aria-labelledby="solar-system-details-title"
        className="w-full max-w-xl rounded-xl bg-white dark:bg-slate-900 p-6 shadow-xl border border-gray-200 dark:border-slate-800 max-h-[90vh] overflow-y-auto"
      >
        <h3
          id="solar-system-details-title"
          className="text-lg font-semibold text-gray-900 dark:text-white mb-1"
        >
          Solar System Details
        </h3>
        <p className="text-xs text-gray-500 dark:text-gray-400 mb-4">
          Enter your panel groups. Direction and tilt are optional and fall back to detected values when omitted.
        </p>

        <form onSubmit={handleSave} className="space-y-4">
          {systems.map((sys, sysIdx) => (
            <div
              key={sysIdx}
              className="rounded-lg border border-gray-200 dark:border-slate-800 p-4 space-y-3"
            >
              <div className="grid grid-cols-1 gap-3 sm:grid-cols-2">
                <div>
                  <Label className="text-xs">System Label (optional)</Label>
                  <Input
                    type="text"
                    value={sys.label ?? ''}
                    onChange={(e) =>
                      setSystems((prev) =>
                        prev.map((s, idx) => (idx === sysIdx ? { ...s, label: e.target.value } : s)),
                      )
                    }
                    placeholder="Main Roof"
                  />
                </div>
                <div>
                  <Label className="text-xs">Inverter AC kW (optional)</Label>
                  <Input
                    type="number"
                    step="any"
                    min="0.1"
                    value={sys.inverterAcKw ?? ''}
                    onChange={(e) => {
                      const val = e.target.value ? Number(e.target.value) : undefined;
                      setSystems((prev) =>
                        prev.map((s, idx) => (idx === sysIdx ? { ...s, inverterAcKw: val } : s)),
                      );
                    }}
                    placeholder="7.6"
                  />
                </div>
              </div>

              <div className="space-y-3">
                {sys.faces.map((face, faceIdx) => (
                  <div
                    key={faceIdx}
                    className="rounded-md bg-gray-50 dark:bg-slate-800/60 p-3 space-y-2"
                  >
                    <div className="flex items-center justify-between">
                      <span className="text-xs font-medium text-gray-700 dark:text-gray-300">
                        Panel Group {faceIdx + 1}
                      </span>
                      {sys.faces.length > 1 && (
                        <Button
                          type="button"
                          variant="outline"
                          size="sm"
                          tabIndex={0}
                          onClick={() => removeFace(sysIdx, faceIdx)}
                        >
                          Remove
                        </Button>
                      )}
                    </div>
                    <div className="grid grid-cols-2 gap-2 sm:grid-cols-4">
                      <div>
                        <Label className="text-xs">Panels</Label>
                        <Input
                          type="number"
                          step="1"
                          min="1"
                          required
                          value={face.panelCount}
                          onChange={(e) =>
                            updateFace(sysIdx, faceIdx, { panelCount: Number(e.target.value) || 1 })
                          }
                        />
                      </div>
                      <div>
                        <Label className="text-xs">Watts each</Label>
                        <Input
                          type="number"
                          step="any"
                          min="1"
                          required
                          value={face.panelWatts}
                          onChange={(e) =>
                            updateFace(sysIdx, faceIdx, { panelWatts: Number(e.target.value) || 1 })
                          }
                        />
                      </div>
                      <div>
                        <Label className="text-xs">Azimuth (°)</Label>
                        <Input
                          type="number"
                          step="any"
                          min="0"
                          max="360"
                          placeholder="180"
                          value={face.azimuthDegrees ?? ''}
                          onChange={(e) =>
                            updateFace(sysIdx, faceIdx, {
                              azimuthDegrees: e.target.value === '' ? undefined : Number(e.target.value),
                            })
                          }
                        />
                      </div>
                      <div>
                        <Label className="text-xs">Tilt (°)</Label>
                        <Input
                          type="number"
                          step="any"
                          min="0"
                          max="90"
                          placeholder="20"
                          value={face.tiltDegrees ?? ''}
                          onChange={(e) =>
                            updateFace(sysIdx, faceIdx, {
                              tiltDegrees: e.target.value === '' ? undefined : Number(e.target.value),
                            })
                          }
                        />
                      </div>
                    </div>
                  </div>
                ))}
              </div>

              <Button
                type="button"
                variant="outline"
                size="sm"
                tabIndex={0}
                onClick={() => addFace(sysIdx)}
              >
                Add Panel Group
              </Button>
            </div>
          ))}

          {error && <p className="text-xs text-red-600 dark:text-red-400">{error}</p>}

          <div className="flex justify-end gap-2 pt-2">
            <Button type="button" variant="outline" tabIndex={0} onClick={onClose} disabled={saving}>
              Cancel
            </Button>
            <Button type="submit" tabIndex={0} disabled={saving}>
              {saving ? 'Saving…' : 'Save System'}
            </Button>
          </div>
        </form>
      </div>
    </div>
  );
}
