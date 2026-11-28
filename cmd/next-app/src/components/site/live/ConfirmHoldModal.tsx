'use client';

import { useId, useState } from 'react';
import { Button } from '@/components/ui/Button';
import { Dialog } from '@/components/ui/Dialog';
import { Radio } from '@/components/ui/Radio';
import type { ReservePlan } from '@/lib/battery-hold-rules';
import { holdReserveText } from './battery-hold-format';

export interface HoldChoice {
  mode: 'auto' | 'timer';
  durationHours?: number;
  reserveChoice?: 80 | 100;
}

interface Props {
  soc: number;
  plan: ReservePlan;
  busy?: boolean;
  onConfirm: (choice: HoldChoice) => void;
  onClose: () => void;
}

const DURATION_CHIPS = [2, 4, 6, 8] as const;

export function ConfirmHoldModal({ soc, plan, busy = false, onConfirm, onClose }: Props) {
  const [reserveChoice, setReserveChoice] = useState<80 | 100>(plan.options ? 100 : (plan.target as 80 | 100));
  const [mode, setMode] = useState<'auto' | 'timer'>('auto');
  const [hours, setHours] = useState<number>(4);

  const titleId = useId();

  const effectiveTarget = plan.ambiguous ? reserveChoice : plan.target;

  function confirm() {
    onConfirm({
      mode,
      durationHours: mode === 'timer' ? hours : undefined,
      reserveChoice: plan.ambiguous ? reserveChoice : undefined,
    });
  }

  return (
    <Dialog onClose={onClose} labelledBy={titleId} dismissible={!busy}>
      <div className="flex justify-between items-center mb-3">
        <h3 id={titleId} className="text-lg font-bold text-gray-900 dark:text-white">Turn On Battery Saver</h3>
        <button tabIndex={0} onClick={onClose} aria-label="Close" className="text-gray-500 dark:text-gray-400 hover:text-gray-900 dark:hover:text-white text-2xl leading-none">&times;</button>
      </div>

      <p className="text-sm text-gray-600 dark:text-gray-300 mb-4">
        Battery at {Math.floor(soc)}%. Battery Saver saves your Powerwall charge for when rates spike. While it is on, a job like charging the car runs on solar and the grid instead of the battery.
      </p>

      {plan.ambiguous && (
        <fieldset className="mb-4">
          <legend className="text-sm font-medium mb-1">Backup reserve</legend>
          <p className="text-xs text-gray-500 dark:text-gray-400 mb-2">
            At 80%, your Powerwall can discharge to 80% before Battery Saver keeps the rest. At 100%, it doesn’t discharge at all.
          </p>
          <div className="flex gap-2">
            {([80, 100] as const).map(v => (
              <label key={v} className={`flex-1 cursor-pointer rounded-md border px-3 py-2 text-sm text-center has-[:focus-visible]:ring-2 has-[:focus-visible]:ring-primary ${reserveChoice === v ? 'border-primary bg-primary/10 font-semibold' : 'border-gray-300 dark:border-gray-600'}`}>
                <Radio className="sr-only" checked={reserveChoice === v} onChange={() => setReserveChoice(v)} />
                {holdReserveText(v)}
              </label>
            ))}
          </div>
        </fieldset>
      )}

      <fieldset className="mb-4">
        <legend className="text-sm font-medium mb-2">Duration</legend>
        <label className={`flex items-center gap-2 rounded-md border px-3 py-2 text-sm mb-2 cursor-pointer ${mode === 'auto' ? 'border-primary bg-primary/10' : 'border-gray-300 dark:border-gray-600'}`}>
          <Radio checked={mode === 'auto'} onChange={() => setMode('auto')} />
          Until the job finishes (detected automatically)
        </label>
        <label className={`flex items-center gap-2 rounded-md border px-3 py-2 text-sm cursor-pointer ${mode === 'timer' ? 'border-primary bg-primary/10' : 'border-gray-300 dark:border-gray-600'}`}>
          <Radio checked={mode === 'timer'} onChange={() => setMode('timer')} />
          For a set time
        </label>

        {mode === 'timer' && (
          <div className="mt-2 flex flex-wrap items-center gap-2">
            {DURATION_CHIPS.map(h => (
              <button
                tabIndex={0}
                key={h}
                type="button"
                onClick={() => setHours(h)}
                aria-pressed={hours === h}
                className={`rounded-full border px-3 py-1 text-sm ${hours === h ? 'border-primary bg-primary/10 font-semibold' : 'border-gray-300 dark:border-gray-600'}`}
              >
                {h}h
              </button>
            ))}
            <label className="flex items-center gap-1 text-sm">
              <span className="text-gray-500 dark:text-gray-400">custom</span>
              <input
                type="number"
                aria-label="Custom duration in hours"
                min={1}
                max={24}
                value={hours}
                onChange={e => setHours(Math.max(1, Math.min(24, Number(e.target.value) || 1)))}
                className="w-16 rounded-md border border-gray-300 dark:border-gray-600 bg-transparent px-2 py-1"
              />
              <span className="text-gray-500 dark:text-gray-400">h</span>
            </label>
          </div>
        )}
      </fieldset>

      <div className="flex justify-end gap-2">
        <Button variant="outline" onClick={onClose} disabled={busy}>Cancel</Button>
        <Button onClick={confirm} disabled={busy}>
          {busy ? 'Turning On…' : `Turn On at ${holdReserveText(effectiveTarget)}`}
        </Button>
      </div>
    </Dialog>
  );
}
