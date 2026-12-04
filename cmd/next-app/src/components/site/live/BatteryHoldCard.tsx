'use client';

import { useRouter, useSearchParams } from 'next/navigation';
import { useState, useEffect, useCallback, useId } from 'react';
import { drawQrWithLogo } from '@/lib/qr-generator';
import { continueUrl } from '@/app/continue/continue-logic';
import { SectionCard } from '@/components/ui/SectionCard';
import { Button } from '@/components/ui/Button';
import { Dialog } from '@/components/ui/Dialog';
import { Alert, AlertDescription } from '@/components/ui/Alert';
import { planReserve } from '@/lib/battery-hold-rules';
import { commandsDeniedText, holdButtonLabel, holdCardView, holdReserveText, guardNoticeText } from './battery-hold-format';
import { ConfirmHoldModal, type HoldChoice } from './ConfirmHoldModal';

interface ActiveHold {
  mode: 'auto' | 'timer';
  target_reserve: number;
  original_reserve: number;
  created_at: string;
  safety_expires_at: string;
}

interface Notice {
  current: number;
}

interface Props {
  siteId: string;
  soc: number | null;
  hasTariff: boolean;
  initialHold: ActiveHold | null;
  initialNotice: Notice | null;
}

export function BatteryHoldCard({ siteId, soc, hasTariff, initialHold, initialNotice }: Props) {
  const router = useRouter();
  const searchParams = useSearchParams();
  const id = useId();
  // Shown inside the QR dialog: toasts sit behind a modal.
  const [copyStatus, setCopyStatus] = useState('');
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [needsReauth, setNeedsReauth] = useState(false);
  const [commandsDenied, setCommandsDenied] = useState(false);
  const [showHoldModal, setShowHoldModal] = useState(false);
  const [showRestoreConfirm, setShowRestoreConfirm] = useState(false);
  const [showQrModal, setShowQrModal] = useState(false);
  const [notice, setNotice] = useState<Notice | null>(initialNotice);
  const [prevInitialNotice, setPrevInitialNotice] = useState<Notice | null>(initialNotice);
  if (prevInitialNotice !== initialNotice) {
    setPrevInitialNotice(initialNotice);
    setNotice(initialNotice);
  }

  // Auto-trigger hold modal if ?action=park is passed in the URL (via QR code)
  useEffect(() => {
    if (searchParams.get('action') === 'park' && soc !== null && !initialHold && !needsReauth) {
      // eslint-disable-next-line react-hooks/set-state-in-effect
      setShowHoldModal(true);
    }
  }, [searchParams, soc, initialHold, needsReauth]);

  // Callback ref to render QR code with centered logo as soon as canvas mounts
  const canvasRef = useCallback((canvas: HTMLCanvasElement | null) => {
    if (canvas) {
      // Route through the /continue auth gate rather than linking straight at
      // the gated live page. If the scanner has the session it forwards
      // invisibly; if not (e.g. opened from the iOS lock-screen scanner, which
      // has no cookie jar) it shows mitigations instead of a confusing reauth.
      const deepLink = continueUrl(window.location.origin, `/site/${siteId}/live?action=park`);
      drawQrWithLogo(canvas, deepLink)
        .catch(err => console.error('Error generating QR code:', err));
    }
  }, [siteId]);

  async function post(payload: Record<string, unknown>): Promise<{ ok: boolean; body: Record<string, unknown> }> {
    const res = await fetch(`/api/site/${siteId}/battery-hold`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(payload),
    });
    const body = await res.json().catch(() => ({}));
    if (res.status === 409 && body?.error === 'needs_reauth') { setNeedsReauth(true); return { ok: false, body }; }
    if (res.status === 403 && body?.error === 'commands_denied') { setCommandsDenied(true); return { ok: false, body }; }
    if (res.status === 409 && body?.error === 'reserve_sync_pending') { setError('Tesla is still reporting the reserve from the last Battery Saver. Wait a moment, then try starting again.'); return { ok: false, body }; }
    if (res.status === 422 && body?.error === 'needs_choice') { setError('A reserve choice is required.'); return { ok: false, body }; }
    if (!res.ok) { setError('Something went wrong. Try again.'); return { ok: false, body }; }
    return { ok: true, body };
  }

  async function park(choice: HoldChoice) {
    setBusy(true); setError(null); setNeedsReauth(false); setCommandsDenied(false);
    try {
      const { ok } = await post({ action: 'park', ...choice });
      if (ok) router.refresh();
    } catch { setError('Network error. Try again.'); } finally {
      // Close on failure too: the warning and error render on the card, behind this dialog's overlay.
      setShowHoldModal(false); setBusy(false);
    }
  }

  async function restore() {
    setBusy(true); setError(null); setNeedsReauth(false); setCommandsDenied(false);
    try {
      const { ok, body } = await post({ action: 'restore' });
      if (ok) {
        if (body?.status === 'reserve_changed') setNotice({ current: Number(body.current) });
        router.refresh();
      }
    } catch { setError('Network error. Try again.'); } finally {
      // Close on failure too: the warning and error render on the card, behind this dialog's overlay.
      setShowRestoreConfirm(false); setBusy(false);
    }
  }

  async function dismissNotice() {
    setNotice(null);
    try { await post({ action: 'dismiss' }); router.refresh(); } catch { /* notice already hidden */ }
  }

  const closeQrModal = () => {
    setShowQrModal(false);
    setCopyStatus('');
  };

  const view = holdCardView({ needsReauth, commandsDenied, hasHold: !!initialHold, hasTariff, soc });
  let body: React.ReactNode;
  if (view.warning === 'needs_reauth') {
    body = (
      <Alert variant="warning">
        <AlertDescription>
          Battery Saver needs the energy command permission.{' '}
          <a tabIndex={0} href="/login" className="underline">Reconnect your Tesla account</a>.
        </AlertDescription>
      </Alert>
    );
  } else if (view.controls === 'active' && initialHold) {
    const restores = initialHold.mode === 'timer'
      ? `turns off at ${new Date(initialHold.safety_expires_at).toLocaleTimeString([], { hour: 'numeric', minute: '2-digit' })}`
      : 'turns off when the job finishes, or after the safety window';
    body = (
      <div className="space-y-3">
        <p className="text-sm">
          Battery Saver is on, saving your Powerwall at <strong>{holdReserveText(initialHold.target_reserve)}</strong>. It {restores}, then sets your backup reserve back to {initialHold.original_reserve}%.
        </p>
        <div className="flex gap-2 items-center flex-wrap">
          <Button variant="outline" disabled={busy} onClick={() => setShowRestoreConfirm(true)}>Turn Off Battery Saver</Button>
          <Button variant="outline" size="sm" onClick={() => setShowQrModal(true)}>QR Code</Button>
        </div>
      </div>
    );
  } else if (view.controls === 'no_tariff') {
    body = <p className="text-sm text-gray-500 dark:text-gray-400">Battery Saver needs your rate plan. Refresh it from Tesla in your site settings, then try again.</p>;
  } else if (view.controls === 'no_soc' || soc === null) {
    body = <p className="text-sm text-gray-500 dark:text-gray-400">A recent battery charge reading is needed to turn on Battery Saver. Refresh to update it.</p>;
  } else {
    body = (
      <div className="space-y-3">
        <p className="text-sm">
          Saves your Powerwall charge for when rates spike. While it is on, a job like charging the car runs on solar and the grid instead of the battery.
        </p>
        <div className="flex gap-2 items-center flex-wrap">
          <Button disabled={busy} onClick={() => setShowHoldModal(true)}>{holdButtonLabel(soc)}</Button>
          <Button variant="outline" size="sm" onClick={() => setShowQrModal(true)}>QR Code</Button>
        </div>
      </div>
    );
  }

  return (
    <SectionCard title="Battery Saver" density="compact">
      {notice && (
        <Alert variant="warning" className="mb-3">
          <AlertDescription>
            {guardNoticeText(notice.current)}{' '}
            <button tabIndex={0} type="button" onClick={dismissNotice} className="underline">Dismiss</button>
          </AlertDescription>
        </Alert>
      )}
      {view.warning === 'commands_denied' && (
        <Alert variant="warning" className="mb-3">
          <AlertDescription>{commandsDeniedText()}</AlertDescription>
        </Alert>
      )}
      {body}
      {error && <p role="alert" className="mt-2 text-sm text-red-700 dark:text-red-400">{error}</p>}
      <p className="mt-3 text-[11px] text-gray-500 dark:text-gray-400 leading-normal italic">
        Note: The official Tesla app caches settings aggressively. You may need to force-restart it to see updated reserve levels.
      </p>

      {showHoldModal && soc !== null && (
        <ConfirmHoldModal
          soc={soc}
          plan={planReserve(soc)}
          busy={busy}
          onConfirm={park}
          onClose={() => setShowHoldModal(false)}
        />
      )}

      {showRestoreConfirm && initialHold && (
        <Dialog onClose={() => setShowRestoreConfirm(false)} labelledBy={`${id}-restore`} dismissible={!busy} className="max-w-sm p-6">
          <h3 id={`${id}-restore`} className="text-lg font-bold mb-3">Turn Off Battery Saver?</h3>
          <p className="text-sm text-gray-600 dark:text-gray-300 mb-4">
            Turning off Battery Saver sets your backup reserve back to {initialHold.original_reserve}%.
          </p>
          <div className="flex justify-end gap-2">
            <Button variant="outline" disabled={busy} onClick={() => setShowRestoreConfirm(false)}>Cancel</Button>
            <Button disabled={busy} onClick={restore}>{busy ? 'Turning Off…' : 'Turn Off'}</Button>
          </div>
        </Dialog>
      )}

      {showQrModal && (
        <Dialog onClose={closeQrModal} labelledBy={`${id}-qr`} className="max-w-sm p-6">
          <div className="flex flex-col items-center">
            <h3 id={`${id}-qr`} className="text-lg font-bold mb-1 text-gray-900 dark:text-gray-100">QR Code</h3>
            <p className="text-xs text-gray-500 dark:text-gray-400 mb-4 text-center">
              Scan this QR code with your phone to open this page and turn on Battery Saver.
            </p>

            <div className="bg-white p-3 rounded-lg border border-gray-100 dark:border-gray-800 shadow-sm mb-4">
              <canvas ref={canvasRef} role="img" aria-label="QR code that opens Battery Saver" className="w-48 h-48" />
            </div>

            <div className="flex gap-2 w-full">
              <Button
                variant="outline"
                size="sm"
                className="flex-1"
                onClick={() => {
                  const deepLink = continueUrl(window.location.origin, `/site/${siteId}/live?action=park`);
                  navigator.clipboard.writeText(deepLink)
                    .then(() => setCopyStatus('Battery Saver link copied to the clipboard.'))
                    .catch(() => setCopyStatus('Failed to copy link.'));
                }}
              >
                Copy Link
              </Button>
              <Button variant="primary" size="sm" className="flex-1" onClick={closeQrModal}>
                Close
              </Button>
            </div>
            <p role="status" className="mt-2 text-xs text-gray-600 dark:text-gray-300">{copyStatus}</p>
          </div>
        </Dialog>
      )}
    </SectionCard>
  );
}
