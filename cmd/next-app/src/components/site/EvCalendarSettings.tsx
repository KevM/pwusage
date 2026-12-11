'use client';

import { useEffect, useId, useState, type FormEvent } from 'react';
import { Button } from '@/components/ui/Button';
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from '@/components/ui/Card';
import { Input, Label } from '@/components/ui/Form';
import type { CalendarSubscription, IgnoredLocation } from '@/lib/ev-calendar/ev-calendar-repo';

interface EvCalendarSettingsProps {
    siteId: string;
}

export function EvCalendarSettings({ siteId }: EvCalendarSettingsProps) {
    const [subscriptions, setSubscriptions] = useState<CalendarSubscription[] | null>(null);
    const [ignoredLocations, setIgnoredLocations] = useState<IgnoredLocation[]>([]);
    const [busy, setBusy] = useState(false);
    const [error, setError] = useState<string | null>(null);
    const [statusMessage, setStatusMessage] = useState<string | null>(null);

    const [label, setLabel] = useState('');
    const [url, setUrl] = useState('');
    const [taggedOnly, setTaggedOnly] = useState(false);
    const [maxRoundTripMiles, setMaxRoundTripMiles] = useState('300');

    const [editingId, setEditingId] = useState<string | null>(null);
    const [editLabel, setEditLabel] = useState('');
    const [editTaggedOnly, setEditTaggedOnly] = useState(false);
    const [editMaxMiles, setEditMaxMiles] = useState('300');
    const [confirmDeleteId, setConfirmDeleteId] = useState<string | null>(null);

    const fieldId = useId();

    useEffect(() => {
        const controller = new AbortController();
        fetch(`/api/site/${encodeURIComponent(siteId)}/ev-calendar/subscriptions`, {
            signal: controller.signal,
            cache: 'no-store',
        })
            .then(async res => {
                if (!res.ok) throw new Error('Could not load EV calendars.');
                const data = (await res.json()) as {
                    subscriptions: CalendarSubscription[];
                    ignoredLocations: IgnoredLocation[];
                };
                setSubscriptions(data.subscriptions);
                setIgnoredLocations(data.ignoredLocations);
            })
            .catch(err => {
                if (!(err instanceof DOMException && err.name === 'AbortError')) {
                    setError('Could not load EV calendars.');
                }
            });
        return () => controller.abort();
    }, [siteId]);

    const handleAdd = async (event: FormEvent) => {
        event.preventDefault();
        setBusy(true);
        setError(null);
        setStatusMessage(null);
        try {
            const res = await fetch(`/api/site/${encodeURIComponent(siteId)}/ev-calendar/subscriptions`, {
                method: 'POST',
                headers: { 'Content-Type': 'application/json' },
                body: JSON.stringify({
                    label: label.trim(),
                    url: url.trim(),
                    taggedOnly,
                    maxRoundTripMiles: Number(maxRoundTripMiles),
                }),
            });
            const data = (await res.json().catch(() => ({}))) as {
                error?: string;
                subscriptions?: CalendarSubscription[];
            };
            if (!res.ok) throw new Error(data.error || 'Could not add calendar.');
            setSubscriptions(data.subscriptions ?? []);
            setLabel('');
            setUrl('');
            setTaggedOnly(false);
            setMaxRoundTripMiles('300');
            setStatusMessage('Calendar added and synced.');
        } catch (err) {
            setError(err instanceof Error ? err.message : 'Could not add calendar.');
        } finally {
            setBusy(false);
        }
    };

    const startEditing = (sub: CalendarSubscription) => {
        setEditingId(sub.id);
        setEditLabel(sub.label);
        setEditTaggedOnly(sub.taggedOnly);
        setEditMaxMiles(String(sub.maxRoundTripMiles));
    };

    const handleSaveEdit = async (subscriptionId: string) => {
        setBusy(true);
        setError(null);
        setStatusMessage(null);
        try {
            const res = await fetch(
                `/api/site/${encodeURIComponent(siteId)}/ev-calendar/subscriptions/${encodeURIComponent(subscriptionId)}`,
                {
                    method: 'PATCH',
                    headers: { 'Content-Type': 'application/json' },
                    body: JSON.stringify({
                        label: editLabel.trim(),
                        taggedOnly: editTaggedOnly,
                        maxRoundTripMiles: Number(editMaxMiles),
                    }),
                },
            );
            const data = (await res.json().catch(() => ({}))) as {
                error?: string;
                subscriptions?: CalendarSubscription[];
            };
            if (!res.ok) throw new Error(data.error || 'Could not update calendar.');
            setSubscriptions(data.subscriptions ?? []);
            setEditingId(null);
            setStatusMessage('Calendar updated and synced.');
        } catch (err) {
            setError(err instanceof Error ? err.message : 'Could not update calendar.');
        } finally {
            setBusy(false);
        }
    };

    const handleDelete = async (subscriptionId: string) => {
        setBusy(true);
        setError(null);
        setStatusMessage(null);
        try {
            const res = await fetch(
                `/api/site/${encodeURIComponent(siteId)}/ev-calendar/subscriptions/${encodeURIComponent(subscriptionId)}`,
                { method: 'DELETE' },
            );
            const data = (await res.json().catch(() => ({}))) as {
                error?: string;
                subscriptions?: CalendarSubscription[];
            };
            if (!res.ok) throw new Error(data.error || 'Could not remove calendar.');
            setSubscriptions(data.subscriptions ?? []);
            setConfirmDeleteId(null);
            setStatusMessage('Calendar removed.');
        } catch (err) {
            setError(err instanceof Error ? err.message : 'Could not remove calendar.');
        } finally {
            setBusy(false);
        }
    };

    const handleSyncNow = async () => {
        setBusy(true);
        setError(null);
        setStatusMessage(null);
        try {
            const res = await fetch(`/api/site/${encodeURIComponent(siteId)}/ev-calendar/sync`, {
                method: 'POST',
                headers: { 'Content-Type': 'application/json' },
                body: JSON.stringify({ force: true }),
            });
            if (!res.ok) throw new Error('Could not sync calendars.');
            const listRes = await fetch(`/api/site/${encodeURIComponent(siteId)}/ev-calendar/subscriptions`, {
                cache: 'no-store',
            });
            if (listRes.ok) {
                const listData = (await listRes.json()) as {
                    subscriptions: CalendarSubscription[];
                    ignoredLocations: IgnoredLocation[];
                };
                setSubscriptions(listData.subscriptions);
                setIgnoredLocations(listData.ignoredLocations);
            }
            setStatusMessage('Calendars synced.');
        } catch (err) {
            setError(err instanceof Error ? err.message : 'Could not sync calendars.');
        } finally {
            setBusy(false);
        }
    };

    const handleRemoveIgnored = async (ignoredId: number) => {
        setBusy(true);
        setError(null);
        try {
            const res = await fetch(
                `/api/site/${encodeURIComponent(siteId)}/ev-calendar/ignored-locations/${ignoredId}`,
                { method: 'DELETE' },
            );
            if (!res.ok) throw new Error('Could not remove ignored place.');
            const data = (await res.json()) as { ignoredLocations: IgnoredLocation[] };
            setIgnoredLocations(data.ignoredLocations);
        } catch (err) {
            setError(err instanceof Error ? err.message : 'Could not remove ignored place.');
        } finally {
            setBusy(false);
        }
    };

    return (
        <div className="space-y-6">
            <Card>
                <CardHeader>
                    <div className="flex flex-wrap items-center justify-between gap-2">
                        <div>
                            <CardTitle>Subscribed Calendars</CardTitle>
                            <CardDescription>
                                Connect a private `.ics` or `webcal://` calendar so Smart Shift can plan around upcoming drives. Calendar links are encrypted at rest and never shown again after saving.
                            </CardDescription>
                        </div>
                        {subscriptions && subscriptions.length > 0 ? (
                            <Button type="button" size="sm" variant="outline" disabled={busy} onClick={() => void handleSyncNow()}>
                                {busy ? 'Syncing…' : 'Sync Now'}
                            </Button>
                        ) : null}
                    </div>
                </CardHeader>
                <CardContent className="space-y-4">
                    {error ? <p role="alert" className="text-sm text-red-700 dark:text-red-300">{error}</p> : null}
                    {statusMessage ? <p role="status" className="text-sm text-emerald-700 dark:text-emerald-300">{statusMessage}</p> : null}

                    {subscriptions === null ? (
                        <p className="text-sm text-slate-600 dark:text-slate-300">Loading calendars…</p>
                    ) : subscriptions.length === 0 ? (
                        <p className="text-sm text-slate-600 dark:text-slate-300">No calendars connected yet.</p>
                    ) : (
                        <ul className="divide-y divide-slate-200 rounded-lg border border-slate-200 dark:divide-slate-800 dark:border-slate-800">
                            {subscriptions.map(sub => (
                                <li key={sub.id} className="space-y-2 p-3">
                                    {editingId === sub.id ? (
                                        <div className="space-y-3">
                                            <div className="grid grid-cols-1 gap-3 sm:grid-cols-2">
                                                <div>
                                                    <Label htmlFor={`${fieldId}-edit-label-${sub.id}`}>Calendar name</Label>
                                                    <Input
                                                        id={`${fieldId}-edit-label-${sub.id}`}
                                                        value={editLabel}
                                                        maxLength={80}
                                                        onChange={e => setEditLabel(e.target.value)}
                                                    />
                                                </div>
                                                <div>
                                                    <Label htmlFor={`${fieldId}-edit-miles-${sub.id}`}>Max round trip (mi)</Label>
                                                    <Input
                                                        id={`${fieldId}-edit-miles-${sub.id}`}
                                                        type="number"
                                                        min={1}
                                                        max={2000}
                                                        value={editMaxMiles}
                                                        onChange={e => setEditMaxMiles(e.target.value)}
                                                    />
                                                </div>
                                            </div>
                                            <label className="flex items-center gap-2 text-xs text-slate-700 dark:text-slate-300">
                                                <input
                                                    tabIndex={0}
                                                    type="checkbox"
                                                    checked={editTaggedOnly}
                                                    onChange={e => setEditTaggedOnly(e.target.checked)}
                                                    className="h-4 w-4 rounded border-slate-300 accent-blue-600"
                                                />
                                                Only count events with a matching #tag
                                            </label>
                                            <div className="flex gap-2">
                                                <Button type="button" size="sm" disabled={busy} onClick={() => void handleSaveEdit(sub.id)}>
                                                    Save
                                                </Button>
                                                <Button type="button" size="sm" variant="secondary" disabled={busy} onClick={() => setEditingId(null)}>
                                                    Cancel
                                                </Button>
                                            </div>
                                        </div>
                                    ) : (
                                        <div className="flex flex-wrap items-center justify-between gap-2">
                                            <div className="space-y-0.5">
                                                <p className="text-sm font-medium text-slate-900 dark:text-slate-100">
                                                    {sub.label}
                                                </p>
                                                <p className="text-xs text-slate-600 dark:text-slate-300">
                                                    {sub.urlHost} · {sub.taggedOnly ? 'Tagged events only' : 'All driving events'} · Max {sub.maxRoundTripMiles} mi
                                                </p>
                                                {sub.lastStatus || sub.lastFetchedAt ? (
                                                    <p className="text-xs text-slate-500 dark:text-slate-400">
                                                        Status: {sub.lastStatus ?? 'pending'}
                                                        {sub.lastFetchedAt ? ` · Last checked ${new Date(sub.lastFetchedAt).toLocaleString()}` : ''}
                                                    </p>
                                                ) : null}
                                            </div>
                                            <div className="flex gap-2">
                                                <Button type="button" size="sm" variant="outline" disabled={busy} onClick={() => startEditing(sub)}>
                                                    Edit
                                                </Button>
                                                {confirmDeleteId === sub.id ? (
                                                    <Button type="button" size="sm" variant="danger" disabled={busy} onClick={() => void handleDelete(sub.id)}>
                                                        Confirm Delete
                                                    </Button>
                                                ) : (
                                                    <Button type="button" size="sm" variant="secondary" disabled={busy} onClick={() => setConfirmDeleteId(sub.id)}>
                                                        Remove
                                                    </Button>
                                                )}
                                            </div>
                                        </div>
                                    )}
                                </li>
                            ))}
                        </ul>
                    )}

                    <form onSubmit={handleAdd} className="space-y-3 border-t border-slate-200 pt-4 dark:border-slate-800">
                        <h3 className="text-sm font-medium text-slate-900 dark:text-slate-100">Add a calendar</h3>
                        <div className="grid grid-cols-1 gap-3 sm:grid-cols-2">
                            <div>
                                <Label htmlFor={`${fieldId}-label`}>Name</Label>
                                <Input
                                    id={`${fieldId}-label`}
                                    required
                                    maxLength={80}
                                    placeholder="Family Calendar"
                                    value={label}
                                    onChange={e => setLabel(e.target.value)}
                                />
                            </div>
                            <div>
                                <Label htmlFor={`${fieldId}-miles`}>Max round-trip limit (mi)</Label>
                                <Input
                                    id={`${fieldId}-miles`}
                                    type="number"
                                    min={10}
                                    max={2000}
                                    step={10}
                                    required
                                    value={maxRoundTripMiles}
                                    onChange={e => setMaxRoundTripMiles(e.target.value)}
                                />
                            </div>
                        </div>
                        <div>
                            <Label htmlFor={`${fieldId}-url`}>Calendar `.ics` URL</Label>
                            <Input
                                id={`${fieldId}-url`}
                                type="url"
                                required
                                placeholder="https:// or webcal://"
                                value={url}
                                onChange={e => setUrl(e.target.value)}
                            />
                        </div>
                        <label className="flex items-center gap-2 text-xs text-slate-700 dark:text-slate-300">
                            <input
                                tabIndex={0}
                                type="checkbox"
                                checked={taggedOnly}
                                onChange={e => setTaggedOnly(e.target.checked)}
                                className="h-4 w-4 rounded border-slate-300 accent-blue-600"
                            />
                            Only count events with a matching #tag
                        </label>
                        <Button type="submit" disabled={busy || !label.trim() || !url.trim()}>
                            {busy ? 'Adding…' : 'Add Calendar'}
                        </Button>
                    </form>
                </CardContent>
            </Card>

            <Card>
                <CardHeader>
                    <CardTitle>Ignored Places</CardTitle>
                    <CardDescription>
                        Events at these places are skipped automatically (stored as salted hashes without keeping raw addresses).
                    </CardDescription>
                </CardHeader>
                <CardContent>
                    {ignoredLocations.length === 0 ? (
                        <p className="text-sm text-slate-600 dark:text-slate-300">
                            No ignored places yet. You can ignore a recurring non-driving stop from Smart Shift’s Upcoming Trips list.
                        </p>
                    ) : (
                        <ul className="divide-y divide-slate-200 dark:divide-slate-800">
                            {ignoredLocations.map(item => (
                                <li key={item.id} className="flex items-center justify-between gap-2 py-2">
                                    <span className="text-sm text-slate-900 dark:text-slate-100">{item.label}</span>
                                    <Button
                                        type="button"
                                        size="sm"
                                        variant="secondary"
                                        disabled={busy}
                                        onClick={() => void handleRemoveIgnored(item.id)}
                                    >
                                        Stop Ignoring
                                    </Button>
                                </li>
                            ))}
                        </ul>
                    )}
                </CardContent>
            </Card>
        </div>
    );
}
