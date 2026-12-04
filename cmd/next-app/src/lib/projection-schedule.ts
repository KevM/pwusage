import { Temporal } from '@js-temporal/polyfill';
import { pool, type SiteWithTariffs } from './db';
import { Schedule } from './schedule';
import { hydrateTariffs, TariffTimelineRepo } from './tariff-timeline-repo';

type ProjectionSite = Pick<SiteWithTariffs, 'id' | 'tariffs' | 'timezone'>;

export async function readProjectionTariffIds(
    site: ProjectionSite,
    dates: readonly string[],
): Promise<Map<string, number | undefined>> {
    return new TariffTimelineRepo().resolveTariffIdsForDates(pool, site.id, dates, {
        tariffId: site.tariffs[0]?.id,
    });
}

/** Load only the immutable versions used by this projection. Live callers keep the ordinary site schedule. */
export async function readProjectionSchedule(site: ProjectionSite, start: Date, end: Date) {
    const localDate = (value: Date) =>
        Temporal.Instant.fromEpochMilliseconds(+value).toZonedDateTimeISO(site.timezone).toPlainDate();
    const lastDate = localDate(end);
    const dates: string[] = [];
    for (let date = localDate(start); Temporal.PlainDate.compare(date, lastDate) <= 0; date = date.add({ days: 1 })) {
        dates.push(date.toString());
    }
    const selections = await readProjectionTariffIds(site, dates);
    const loaded = new Map(site.tariffs.map(tariff => [tariff.id, tariff]));
    const missing = [...new Set(selections.values())].filter((id): id is number => id !== undefined && !loaded.has(id));
    const hydrated = await hydrateTariffs(pool, missing);
    const byDate = new Map([...selections].map(([date, id]) => {
        const tariff = id === undefined ? undefined : loaded.get(id) ?? hydrated.get(id);
        return [date, tariff ? [tariff] : []];
    }));
    return { dates, selections, schedule: new Schedule(site.tariffs, site.timezone, undefined, byDate) };
}
