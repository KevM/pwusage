'use client';

import { useId, useState } from 'react';
import { updateSankeyRenderer } from '@/app/site/[id]/settings/actions';
import { Label, Select } from '@/components/ui/Form';

interface SankeyRendererFormProps {
    siteId: string;
    initialRenderer: string;
    options: { id: string; label: string }[];
}

export function SankeyRendererForm({ siteId, initialRenderer, options }: SankeyRendererFormProps) {
    const [current, setCurrent] = useState(initialRenderer);
    const [isPending, setIsPending] = useState(false);

    const id = useId();

    const handleChange = async (rendererId: string) => {
        // The field stays enabled while saving: disabling it would drop keyboard focus.
        if (isPending) return;
        setIsPending(true);
        const formData = new FormData();
        formData.append('siteId', siteId);
        formData.append('rendererId', rendererId);
        try {
            await updateSankeyRenderer(formData);
            setCurrent(rendererId);
        } catch (error) {
            console.error('Failed to update Sankey renderer:', error);
            alert('Failed to update settings. Please try again.');
        } finally {
            setIsPending(false);
        }
    };

    return (
        <form className="space-y-2">
            <Label htmlFor={id} className="block">Energy Flow Diagram Style</Label>
            <Select
                id={id}
                aria-busy={isPending}
                value={current}
                onChange={(e) => handleChange(e.target.value)}
            >
                {options.map(o => (
                    <option key={o.id} value={o.id}>{o.label}</option>
                ))}
            </Select>
            <p className="text-xs text-gray-500 dark:text-gray-400">
                Controls the Sankey value-flow diagram on the Live page.
            </p>
        </form>
    );
}
