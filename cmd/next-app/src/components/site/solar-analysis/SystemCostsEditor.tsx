'use client';

import { useState, type FormEvent } from 'react';
import { Button } from '@/components/ui/Button';
import { Input, Label } from '@/components/ui/Form';
import { SectionCard } from '@/components/ui/SectionCard';
import type { SystemCostDTO, SystemCostsDTO } from '@/lib/tariff-contract';

type Component = 'solar' | 'powerwall';
const components = ['solar', 'powerwall'] as const;

function readComponent(form: FormData, component: Component): SystemCostDTO | null {
    const value = (field: string) => String(form.get(`${component}-${field}`) ?? '').trim();
    const price = value('price');
    const taxCredit = value('tax');
    return price === '' ? null : {
        price: Number(price),
        incentives: Number(value('incentives')),
        taxCreditPercent: taxCredit === '' ? null : Number(taxCredit),
        installDate: value('date') || null,
    };
}

export function SystemCostsEditor({ siteId }: { siteId: string }) {
    const [costs, setCosts] = useState<SystemCostsDTO | null>(null);
    const [busy, setBusy] = useState(false);
    const [error, setError] = useState('');
    const [saved, setSaved] = useState(false);
    const api = `/api/site/${encodeURIComponent(siteId)}`;

    async function open() {
        setBusy(true);
        setError('');
        try {
            const response = await fetch(`${api}/tariffs`, { cache: 'no-store' });
            if (!response.ok) throw new Error();
            const data = await response.json() as { systemCosts: SystemCostsDTO };
            setCosts(data.systemCosts);
            setSaved(false);
        } catch {
            setError('System Costs could not be loaded.');
        } finally {
            setBusy(false);
        }
    }

    async function save(event: FormEvent<HTMLFormElement>) {
        event.preventDefault();
        if (busy) return;
        const form = new FormData(event.currentTarget);
        setBusy(true);
        setError('');
        try {
            const response = await fetch(`${api}/system-costs`, {
                method: 'PUT',
                headers: { 'Content-Type': 'application/json' },
                body: JSON.stringify({ solar: readComponent(form, 'solar'), powerwall: readComponent(form, 'powerwall') }),
            });
            if (!response.ok) {
                const data = await response.json().catch(() => null) as { error?: string } | null;
                setError(data?.error ?? 'System Costs could not be saved.');
                return;
            }
            setCosts(null);
            setSaved(true);
        } catch {
            setError('System Costs could not be saved.');
        } finally {
            setBusy(false);
        }
    }

    return <SectionCard title="System Costs" bodyClassName="space-y-3">
        {saved && <p role="status">System Costs saved. Payback will update after the next refresh.</p>}
        {error && <p role="alert">{error}</p>}
        {costs ? <form onSubmit={save} className="space-y-4">
            <p className="text-sm">Leave a price blank to remove that component’s costs.</p>
            <div className="grid gap-4 sm:grid-cols-2">
                {components.map(component => (
                    <CostFields key={component} component={component} cost={costs[component]} />
                ))}
            </div>
            <div className="flex flex-wrap gap-2">
                <Button type="submit" disabled={busy}>{busy ? 'Saving…' : 'Save System Costs'}</Button>
                <Button type="button" variant="outline" disabled={busy} onClick={() => {
                    setCosts(null);
                    setError('');
                }}>Cancel</Button>
            </div>
        </form> : <Button type="button" size="sm" variant="outline" disabled={busy} onClick={open}>
            {busy ? 'Loading…' : 'Edit System Costs'}
        </Button>}
    </SectionCard>;
}

function CostFields({ component, cost }: { component: Component; cost: SystemCostDTO | null }) {
    return <fieldset className="space-y-2">
        <legend className="font-semibold">{component === 'solar' ? 'Solar' : 'Powerwall'}</legend>
        <Label>Price<Input name={`${component}-price`} type="number" min="0" max="1000000" step="0.01"
            defaultValue={cost?.price ?? ''} /></Label>
        <Label>Incentives<Input name={`${component}-incentives`} type="number" min="0" step="0.01"
            defaultValue={cost?.incentives ?? ''} /></Label>
        <Label>Tax credit (%)<Input name={`${component}-tax`} type="number" min="0" max="100" step="0.01"
            defaultValue={cost?.taxCreditPercent ?? ''} /></Label>
        <Label>Install date<Input name={`${component}-date`} type="date" min="2000-01-01"
            defaultValue={cost?.installDate ?? ''} /></Label>
    </fieldset>;
}
