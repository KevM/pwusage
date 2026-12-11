/** Word-list names for the standard rate periods (docs/voice-and-terms.md). */
export const TOU_PERIOD_LABELS = {
    ON_PEAK: 'Peak',
    PARTIAL_PEAK: 'Mid-Peak',
    OFF_PEAK: 'Off-Peak',
    SUPER_OFF_PEAK: 'Super Off-Peak',
} as const;

export function formatTouName(name: string): string {
    if (!name) return '';
    if (Object.hasOwn(TOU_PERIOD_LABELS, name)) return TOU_PERIOD_LABELS[name as keyof typeof TOU_PERIOD_LABELS];
    // Only format if it looks like an enum constant (ALL_CAPS_WITH_UNDERSCORES)
    if (/^[A-Z_]+$/.test(name)) {
        return name
            .split('_')
            .map(word => word.charAt(0).toUpperCase() + word.slice(1).toLowerCase())
            .join('-');
    }
    return name;
}

export function formatCentsPerKwh(dollars: number): string {
    const cents = dollars * 100;
    const formatted = new Intl.NumberFormat('en-US', {
        minimumFractionDigits: 0,
        maximumFractionDigits: 1
    }).format(cents);
    return `${formatted}¢ per kWh`;
}

export function formatCentsPerKwhShort(dollars: number): string {
    const cents = dollars * 100;
    const formatted = new Intl.NumberFormat('en-US', {
        minimumFractionDigits: 0,
        maximumFractionDigits: 1
    }).format(cents);
    return `${formatted}¢/kWh`;
}

/**
 * Today's date as "YYYY-MM-DD" in the given IANA timezone. Client-safe
 * (pure Intl — no Temporal polyfill); falls back to UTC on a bad timezone.
 */
export function todayDateStrInTimeZone(timeZone: string): string {
    try {
        // en-CA formats as YYYY-MM-DD
        return new Intl.DateTimeFormat('en-CA', { timeZone }).format(new Date());
    } catch {
        return new Intl.DateTimeFormat('en-CA', { timeZone: 'UTC' }).format(new Date());
    }
}

export function formatDollars(amount: number): string {
    return `$${amount.toFixed(2)}`;
}
