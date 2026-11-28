'use client';

import { useId, useState } from 'react';
import { Button } from '@/components/ui/Button';
import { Dialog } from '@/components/ui/Dialog';
import { Input, Label } from '@/components/ui/Form';
import type { ManualSolarFace, ManualSolarLayout, ManualSolarSystem } from '@/lib/solar-layout-repo';
import type { DetectedSolarLayoutDTO } from '@/lib/solar-layout-wasm';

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
  const fieldId = useId();
  const [error, setError] = useState<string | null>(null);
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
    // Native modal: focus moves in, the page behind is inert, Escape closes
    // (not mid-save) and focus returns to the opener.
    <Dialog onClose={onClose} dismissible={!saving} labelledBy="solar-system-details-title" className="max-w-xl p-6">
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
                <Label htmlFor={`${fieldId}-s${sysIdx}-label`} className="text-xs">System Label (optional)</Label>
                <Input
                  id={`${fieldId}-s${sysIdx}-label`}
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
                <Label htmlFor={`${fieldId}-s${sysIdx}-inverter`} className="text-xs">Inverter AC kW (optional)</Label>
                <Input
                  id={`${fieldId}-s${sysIdx}-inverter`}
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
                      <Label htmlFor={`${fieldId}-s${sysIdx}-g${faceIdx}-panels`} className="text-xs">Panels</Label>
                      <Input
                        id={`${fieldId}-s${sysIdx}-g${faceIdx}-panels`}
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
                      <Label htmlFor={`${fieldId}-s${sysIdx}-g${faceIdx}-watts`} className="text-xs">Watts each</Label>
                      <Input
                        id={`${fieldId}-s${sysIdx}-g${faceIdx}-watts`}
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
                      <Label htmlFor={`${fieldId}-s${sysIdx}-g${faceIdx}-azimuth`} className="text-xs">Azimuth (°)</Label>
                      <Input
                        id={`${fieldId}-s${sysIdx}-g${faceIdx}-azimuth`}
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
                      <Label htmlFor={`${fieldId}-s${sysIdx}-g${faceIdx}-tilt`} className="text-xs">Tilt (°)</Label>
                      <Input
                        id={`${fieldId}-s${sysIdx}-g${faceIdx}-tilt`}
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
    </Dialog>
  );
}
