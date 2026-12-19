import { randomUUID } from 'node:crypto';
import type { Pool, PoolClient } from 'pg';
import { pool as defaultPool } from './db';
import { estimateCarChargeWasm, type SmartShiftCarSettingsDTO } from './smart-shift-wasm';
import {
    applyCarChargeQuickEdit,
    DEFAULT_CAR_DURATION_HOURS,
    DEFAULT_CAR_ENERGY_KWH,
    mergeCarDrivingSettings,
    STARTER_LOAD_PROFILES,
    validateJobFields,
    type CreateJobInput,
    type JobKind,
    type JobSize,
    type SiteLoadProfile,
    type UpdateJobInput,
} from './smart-shift-jobs';

export async function deriveCarEnergyAndDuration(
    carSettings: SmartShiftCarSettingsDTO,
    fallback?: { energyKwh: number; durationHours: number },
): Promise<{ energyKwh: number; durationHours: number }> {
    const estimate = await estimateCarChargeWasm({
        capacityKwh: carSettings.capacityKwh,
        initialStateOfCharge: carSettings.initialStateOfCharge,
        targetStateOfCharge: carSettings.targetStateOfCharge,
        chargingLevel: carSettings.chargingLevel,
        snapStatesOfCharge: false,
    });
    if (estimate.wallKwh > 0 && estimate.durationHours > 0) {
        return {
            energyKwh: estimate.wallKwh,
            durationHours: estimate.durationHours,
        };
    }
    return {
        energyKwh: fallback && fallback.energyKwh > 0 ? fallback.energyKwh : DEFAULT_CAR_ENERGY_KWH,
        durationHours: fallback && fallback.durationHours > 0 ? fallback.durationHours : DEFAULT_CAR_DURATION_HOURS,
    };
}

interface RawSiteLoadProfileRow {
    id: string;
    site_id: string;
    name: string;
    kind: JobKind;
    energy_kwh: number | string;
    duration_hours: number | string;
    car_settings: SmartShiftCarSettingsDTO | string | null;
    size: JobSize | null;
    action_verb: string | null;
    symbol: string | null;
    sort_order: number | string;
    is_selected: boolean | number;
    is_last_ev: boolean | number;
    created_at: Date | string;
    updated_at: Date | string;
}

function parseCarSettings(raw: SmartShiftCarSettingsDTO | string | null): SmartShiftCarSettingsDTO | null {
    if (raw === null || raw === undefined) return null;
    if (typeof raw === 'string') {
        try {
            return JSON.parse(raw) as SmartShiftCarSettingsDTO;
        } catch {
            return null;
        }
    }
    return raw;
}

function toIsoString(value: Date | string): string {
    return value instanceof Date ? value.toISOString() : new Date(value).toISOString();
}

function mapRow(row: RawSiteLoadProfileRow): SiteLoadProfile {
    return {
        id: row.id,
        name: row.name,
        kind: row.kind,
        energyKwh: Number(row.energy_kwh),
        durationHours: Number(row.duration_hours),
        carSettings: parseCarSettings(row.car_settings),
        size: row.size ?? null,
        actionVerb: row.action_verb ?? null,
        symbol: row.symbol ?? null,
        sortOrder: Number(row.sort_order),
        isSelected: Boolean(row.is_selected),
        isLastEv: Boolean(row.is_last_ev),
        createdAt: toIsoString(row.created_at),
        updatedAt: toIsoString(row.updated_at),
    };
}

const SELECT_COLUMNS = `
  id, site_id, name, kind, energy_kwh, duration_hours, car_settings, size,
  action_verb, symbol, sort_order, is_selected, is_last_ev, created_at, updated_at
`;

export class SmartShiftJobsValidationError extends Error {
    constructor(message: string) {
        super(message);
        this.name = 'SmartShiftJobsValidationError';
    }
}

export class SmartShiftJobsNotFoundError extends Error {
    constructor(message = 'Job not found.') {
        super(message);
        this.name = 'SmartShiftJobsNotFoundError';
    }
}

// A lone car used to receive untagged events without a saved preference.
// Carry that assignment forward only when the owner hasn't made an explicit choice.
async function preserveCalendarDefault(client: PoolClient, siteId: string, cars: SiteLoadProfile[]) {
    if (cars.length !== 1 || cars[0].carSettings?.isDefaultCalendarCar != null) return;
    await client.query(
        `UPDATE "SiteLoadProfile"
         SET car_settings = jsonb_set(car_settings, '{isDefaultCalendarCar}', 'true'::jsonb),
             updated_at = now()
         WHERE site_id = $1 AND id = $2 AND NOT (car_settings ? 'isDefaultCalendarCar')`,
        [siteId, cars[0].id],
    );
}

export class SmartShiftJobsRepo {
    constructor(private readonly db: Pool = defaultPool) {}

    private async readOrdered(client: PoolClient | Pool, siteId: string): Promise<SiteLoadProfile[]> {
        const res = await client.query<RawSiteLoadProfileRow>(
            `SELECT ${SELECT_COLUMNS}
             FROM "SiteLoadProfile"
             WHERE site_id = $1
             ORDER BY sort_order ASC, created_at ASC`,
            [siteId],
        );
        return res.rows.map(mapRow);
    }

    /** Saved jobs in display order, without seeding (for background readers such as calendar sync). */
    async list(siteId: string): Promise<SiteLoadProfile[]> {
        return this.readOrdered(this.db, siteId);
    }

    /**
     * Returns all saved jobs for `siteId`. Seeds the 6 starter jobs once when
     * `Site.load_profiles_seeded_at IS NULL`, then stamps `load_profiles_seeded_at`.
     * Deleting all jobs later returns `[]` without re-seeding.
     */
    async listOrSeed(siteId: string): Promise<SiteLoadProfile[]> {
        // Fast read path: avoid checking out a dedicated client and taking a Site FOR UPDATE
        // write lock on the common case where starter jobs were already seeded.
        const fastRes = await this.db.query<
            { load_profiles_seeded_at: Date | string | null } & Partial<RawSiteLoadProfileRow>
        >(
            `SELECT s.load_profiles_seeded_at,
                    p.id, p.site_id, p.name, p.kind, p.energy_kwh, p.duration_hours,
                    p.car_settings, p.size, p.action_verb, p.symbol, p.sort_order,
                    p.is_selected, p.is_last_ev, p.created_at, p.updated_at
             FROM "Site" s
             LEFT JOIN "SiteLoadProfile" p ON p.site_id = s.id
             WHERE s.id = $1
             ORDER BY p.sort_order ASC, p.created_at ASC`,
            [siteId],
        );
        if (fastRes.rows.length === 0) {
            return [];
        }
        if (fastRes.rows[0].load_profiles_seeded_at !== null) {
            return fastRes.rows
                .filter((row): row is RawSiteLoadProfileRow & { load_profiles_seeded_at: Date | string } => row.id != null)
                .map(mapRow);
        }

        const client = await this.db.connect();
        try {
            await client.query('BEGIN');
            const siteRes = await client.query<{ load_profiles_seeded_at: Date | string | null }>(
                `SELECT load_profiles_seeded_at
                 FROM "Site"
                 WHERE id = $1
                 FOR UPDATE`,
                [siteId],
            );
            if (siteRes.rows.length === 0) {
                await client.query('COMMIT');
                return [];
            }

            const alreadySeeded = siteRes.rows[0].load_profiles_seeded_at !== null;
            if (!alreadySeeded) {
                for (const seed of STARTER_LOAD_PROFILES) {
                    await client.query(
                        `INSERT INTO "SiteLoadProfile" (
                           id, site_id, name, kind, energy_kwh, duration_hours,
                           car_settings, size, action_verb, symbol, sort_order,
                           is_selected, is_last_ev
                         ) VALUES ($1, $2, $3, $4, $5, $6, $7::jsonb, $8, $9, $10, $11, $12, $13)
                         ON CONFLICT (site_id, id) DO NOTHING`,
                        [
                            seed.id,
                            siteId,
                            seed.name,
                            seed.kind,
                            seed.energyKwh,
                            seed.durationHours,
                            seed.carSettings ? JSON.stringify(seed.carSettings) : null,
                            seed.size,
                            seed.actionVerb,
                            seed.symbol,
                            seed.sortOrder,
                            seed.isSelected,
                            seed.isLastEv,
                        ],
                    );
                }
                await client.query(
                    `UPDATE "Site" SET load_profiles_seeded_at = now() WHERE id = $1`,
                    [siteId],
                );
            }

            const rows = await this.readOrdered(client, siteId);
            await client.query('COMMIT');
            return rows;
        } catch (error) {
            await client.query('ROLLBACK').catch(() => undefined);
            throw error;
        } finally {
            client.release();
        }
    }

    async create(siteId: string, input: CreateJobInput): Promise<SiteLoadProfile> {
        let energyKwh = input.energyKwh;
        let durationHours = input.durationHours;
        if (input.kind === 'car' && input.carSettings) {
            const preCheck = validateJobFields({
                name: input.name,
                kind: 'car',
                energyKwh: DEFAULT_CAR_ENERGY_KWH,
                durationHours: DEFAULT_CAR_DURATION_HOURS,
                carSettings: input.carSettings,
                size: input.size ?? null,
                actionVerb: input.actionVerb ?? null,
                symbol: input.symbol ?? null,
            });
            if (!preCheck.ok) {
                throw new SmartShiftJobsValidationError(preCheck.error);
            }
            const derived = await deriveCarEnergyAndDuration(preCheck.value.carSettings!);
            energyKwh = derived.energyKwh;
            durationHours = derived.durationHours;
        }

        const validated = validateJobFields({
            name: input.name,
            kind: input.kind,
            energyKwh,
            durationHours,
            carSettings: input.carSettings ?? null,
            size: input.size ?? null,
            actionVerb: input.actionVerb ?? null,
            symbol: input.symbol ?? null,
        });
        if (!validated.ok) {
            throw new SmartShiftJobsValidationError(validated.error);
        }

        const client = await this.db.connect();
        try {
            await client.query('BEGIN');
            // Ensure initial seeding has occurred before appending so starter jobs aren't lost.
            const siteRes = await client.query<{ load_profiles_seeded_at: Date | string | null }>(
                `SELECT load_profiles_seeded_at FROM "Site" WHERE id = $1 FOR UPDATE`,
                [siteId],
            );
            if (siteRes.rows.length === 0) {
                throw new SmartShiftJobsNotFoundError('Site not found.');
            }
            if (siteRes.rows[0].load_profiles_seeded_at === null) {
                await client.query(`UPDATE "Site" SET load_profiles_seeded_at = now() WHERE id = $1`, [siteId]);
            }

            const existing = await this.readOrdered(client, siteId);
            const nextOrder = existing.length > 0 ? Math.max(...existing.map(r => r.sortOrder)) + 1 : 0;
            const isSelected = existing.length === 0;
            const isLastEv = validated.value.kind === 'car' && !existing.some(r => r.isLastEv);
            const id = randomUUID();

            const settings = validated.value.carSettings;
            if (settings) {
                const cars = existing.filter(job => job.kind === 'car' && job.carSettings);
                if (!cars.length) settings.isDefaultCalendarCar ??= true;
                else if (!settings.isDefaultCalendarCar) await preserveCalendarDefault(client, siteId, cars);
            }
            if (validated.value.kind === 'car' && settings?.isDefaultCalendarCar) {
                await client.query(
                    `UPDATE "SiteLoadProfile"
                     SET car_settings = jsonb_set(car_settings, '{isDefaultCalendarCar}', 'false'::jsonb, false),
                         updated_at = now()
                     WHERE site_id = $1 AND kind = 'car' AND car_settings->>'isDefaultCalendarCar' = 'true'`,
                    [siteId],
                );
            }

            const res = await client.query<RawSiteLoadProfileRow>(
                `INSERT INTO "SiteLoadProfile" (
                   id, site_id, name, kind, energy_kwh, duration_hours,
                   car_settings, size, action_verb, symbol, sort_order,
                   is_selected, is_last_ev
                 ) VALUES ($1, $2, $3, $4, $5, $6, $7::jsonb, $8, $9, $10, $11, $12, $13)
                 RETURNING ${SELECT_COLUMNS}`,
                [
                    id,
                    siteId,
                    validated.value.name,
                    validated.value.kind,
                    validated.value.energyKwh,
                    validated.value.durationHours,
                    validated.value.carSettings ? JSON.stringify(validated.value.carSettings) : null,
                    validated.value.size,
                    validated.value.actionVerb,
                    validated.value.symbol,
                    nextOrder,
                    isSelected,
                    isLastEv,
                ],
            );
            await client.query('COMMIT');
            return mapRow(res.rows[0]);
        } catch (error) {
            await client.query('ROLLBACK').catch(() => undefined);
            throw error;
        } finally {
            client.release();
        }
    }

    async update(siteId: string, jobId: string, patch: UpdateJobInput): Promise<SiteLoadProfile> {
        const client = await this.db.connect();
        try {
            await client.query('BEGIN');
            const existingRes = await client.query<RawSiteLoadProfileRow>(
                `SELECT ${SELECT_COLUMNS}
                 FROM "SiteLoadProfile"
                 WHERE site_id = $1 AND id = $2
                 FOR UPDATE`,
                [siteId, jobId],
            );
            if (existingRes.rows.length === 0) {
                throw new SmartShiftJobsNotFoundError();
            }
            const current = mapRow(existingRes.rows[0]);

            // Driving keys the client left out keep their saved values (see mergeCarDrivingSettings).
            let nextCarSettings =
                patch.carSettings !== undefined
                    ? patch.carSettings && mergeCarDrivingSettings(current.carSettings ?? null, patch.carSettings)
                    : current.carSettings ?? null;
            if (current.kind === 'car' && patch.quickEditCarCharge && nextCarSettings) {
                nextCarSettings = applyCarChargeQuickEdit(nextCarSettings, patch.quickEditCarCharge);
            }

            let nextEnergy = patch.energyKwh ?? current.energyKwh;
            let nextDuration = patch.durationHours ?? current.durationHours;
            if (current.kind === 'car' && (patch.carSettings !== undefined || patch.quickEditCarCharge !== undefined)) {
                const preCheck = validateJobFields({
                    name: patch.name ?? current.name,
                    kind: current.kind,
                    energyKwh: current.energyKwh,
                    durationHours: current.durationHours,
                    carSettings: nextCarSettings,
                    size: null,
                    actionVerb: patch.actionVerb !== undefined ? patch.actionVerb : current.actionVerb,
                    symbol: patch.symbol !== undefined ? patch.symbol : current.symbol,
                });
                if (!preCheck.ok) {
                    throw new SmartShiftJobsValidationError(preCheck.error);
                }
                const derived = await deriveCarEnergyAndDuration(preCheck.value.carSettings!, {
                    energyKwh: current.energyKwh,
                    durationHours: current.durationHours,
                });
                nextEnergy = derived.energyKwh;
                nextDuration = derived.durationHours;
            }

            const nextSize = patch.size !== undefined ? patch.size : current.size ?? null;
            const nextActionVerb = patch.actionVerb !== undefined ? patch.actionVerb : current.actionVerb ?? null;
            const nextSymbol = patch.symbol !== undefined ? patch.symbol : current.symbol ?? null;

            const validated = validateJobFields({
                name: patch.name ?? current.name,
                kind: current.kind,
                energyKwh: nextEnergy,
                durationHours: nextDuration,
                carSettings: nextCarSettings,
                size: nextSize,
                actionVerb: nextActionVerb,
                symbol: nextSymbol,
            });
            if (!validated.ok) {
                throw new SmartShiftJobsValidationError(validated.error);
            }

            if (validated.value.kind === 'car' && validated.value.carSettings?.isDefaultCalendarCar) {
                await client.query(
                    `UPDATE "SiteLoadProfile"
                     SET car_settings = jsonb_set(car_settings, '{isDefaultCalendarCar}', 'false'::jsonb, false),
                         updated_at = now()
                     WHERE site_id = $1 AND id <> $2 AND kind = 'car' AND car_settings->>'isDefaultCalendarCar' = 'true'`,
                    [siteId, jobId],
                );
            }

            const updatedRes = await client.query<RawSiteLoadProfileRow>(
                `UPDATE "SiteLoadProfile"
                 SET name = $3,
                     energy_kwh = $4,
                     duration_hours = $5,
                     car_settings = $6::jsonb,
                     size = $7,
                     action_verb = $8,
                     symbol = $9,
                     updated_at = now()
                 WHERE site_id = $1 AND id = $2
                 RETURNING ${SELECT_COLUMNS}`,
                [
                    siteId,
                    jobId,
                    validated.value.name,
                    validated.value.energyKwh,
                    validated.value.durationHours,
                    validated.value.carSettings ? JSON.stringify(validated.value.carSettings) : null,
                    validated.value.size,
                    validated.value.actionVerb,
                    validated.value.symbol,
                ],
            );
            await client.query('COMMIT');
            return mapRow(updatedRes.rows[0]);
        } catch (error) {
            await client.query('ROLLBACK').catch(() => undefined);
            throw error;
        } finally {
            client.release();
        }
    }

    async delete(siteId: string, jobId: string): Promise<SiteLoadProfile[]> {
        const client = await this.db.connect();
        try {
            await client.query('BEGIN');
            const rows = await this.readOrdered(client, siteId);
            const target = rows.find(r => r.id === jobId);
            if (!target) {
                throw new SmartShiftJobsNotFoundError();
            }

            await client.query(`DELETE FROM "SiteLoadProfile" WHERE site_id = $1 AND id = $2`, [siteId, jobId]);

            const remaining = rows.filter(r => r.id !== jobId);
            for (let i = 0; i < remaining.length; i += 1) {
                if (remaining[i].sortOrder !== i) {
                    await client.query(
                        `UPDATE "SiteLoadProfile" SET sort_order = $3 WHERE site_id = $1 AND id = $2`,
                        [siteId, remaining[i].id, i],
                    );
                }
            }

            let nextSelectedId = remaining.find(r => r.isSelected)?.id ?? null;
            if (target.isSelected && remaining.length > 0) {
                nextSelectedId = remaining[0].id;
                await client.query(
                    `UPDATE "SiteLoadProfile" SET is_selected = true, updated_at = now() WHERE site_id = $1 AND id = $2`,
                    [siteId, nextSelectedId],
                );
            }

            if (target.isLastEv) {
                const cars = remaining.filter(r => r.kind === 'car');
                const nextEv =
                    (nextSelectedId ? cars.find(c => c.id === nextSelectedId) : undefined) ?? cars[0] ?? null;
                if (nextEv) {
                    await client.query(
                        `UPDATE "SiteLoadProfile" SET is_last_ev = true, updated_at = now() WHERE site_id = $1 AND id = $2`,
                        [siteId, nextEv.id],
                    );
                }
            }

            const finalRows = await this.readOrdered(client, siteId);
            await client.query('COMMIT');
            return finalRows;
        } catch (error) {
            await client.query('ROLLBACK').catch(() => undefined);
            throw error;
        } finally {
            client.release();
        }
    }

    async duplicate(siteId: string, sourceJobId: string): Promise<SiteLoadProfile[]> {
        const client = await this.db.connect();
        try {
            await client.query('BEGIN');
            const rows = await this.readOrdered(client, siteId);
            const sourceIndex = rows.findIndex(r => r.id === sourceJobId);
            if (sourceIndex === -1) {
                throw new SmartShiftJobsNotFoundError();
            }
            const source = rows[sourceIndex];
            if (source.carSettings) {
                await preserveCalendarDefault(client, siteId, rows.filter(job => job.kind === 'car' && job.carSettings));
            }
            const copyName = `${source.name} copy`.slice(0, 120);
            const copyId = randomUUID();

            // Shift subsequent items down by 1 so copy lands right after source.
            for (let i = rows.length - 1; i > sourceIndex; i -= 1) {
                await client.query(
                    `UPDATE "SiteLoadProfile" SET sort_order = $3 WHERE site_id = $1 AND id = $2`,
                    [siteId, rows[i].id, i + 1],
                );
            }

            await client.query(
                `INSERT INTO "SiteLoadProfile" (
                   id, site_id, name, kind, energy_kwh, duration_hours,
                   car_settings, size, action_verb, symbol, sort_order,
                   is_selected, is_last_ev
                 ) VALUES ($1, $2, $3, $4, $5, $6, $7::jsonb, $8, $9, $10, $11, false, false)`,
                [
                    copyId,
                    siteId,
                    copyName,
                    source.kind,
                    source.energyKwh,
                    source.durationHours,
                    source.carSettings ? JSON.stringify({ ...source.carSettings, isDefaultCalendarCar: false }) : null,
                    source.size ?? null,
                    source.actionVerb ?? null,
                    source.symbol ?? null,
                    sourceIndex + 1,
                ],
            );

            const finalRows = await this.readOrdered(client, siteId);
            await client.query('COMMIT');
            return finalRows;
        } catch (error) {
            await client.query('ROLLBACK').catch(() => undefined);
            throw error;
        } finally {
            client.release();
        }
    }

    async reorder(siteId: string, orderedIds: string[]): Promise<SiteLoadProfile[]> {
        const client = await this.db.connect();
        try {
            await client.query('BEGIN');
            const rows = await this.readOrdered(client, siteId);
            const existingIds = new Set(rows.map(r => r.id));
            if (
                orderedIds.length !== rows.length ||
                new Set(orderedIds).size !== orderedIds.length ||
                orderedIds.some(id => !existingIds.has(id))
            ) {
                throw new SmartShiftJobsValidationError('Ordered job ids must match existing jobs.');
            }

            for (let i = 0; i < orderedIds.length; i += 1) {
                await client.query(
                    `UPDATE "SiteLoadProfile" SET sort_order = $3, updated_at = now() WHERE site_id = $1 AND id = $2`,
                    [siteId, orderedIds[i], i],
                );
            }

            const finalRows = await this.readOrdered(client, siteId);
            await client.query('COMMIT');
            return finalRows;
        } catch (error) {
            await client.query('ROLLBACK').catch(() => undefined);
            throw error;
        } finally {
            client.release();
        }
    }

    async select(siteId: string, jobId: string): Promise<SiteLoadProfile[]> {
        const client = await this.db.connect();
        try {
            await client.query('BEGIN');
            const rows = await this.readOrdered(client, siteId);
            const target = rows.find(r => r.id === jobId);
            if (!target) {
                throw new SmartShiftJobsNotFoundError();
            }

            await client.query(
                `UPDATE "SiteLoadProfile" SET is_selected = false WHERE site_id = $1 AND is_selected = true`,
                [siteId],
            );
            await client.query(
                `UPDATE "SiteLoadProfile" SET is_selected = true, updated_at = now() WHERE site_id = $1 AND id = $2`,
                [siteId, jobId],
            );

            if (target.kind === 'car') {
                await client.query(
                    `UPDATE "SiteLoadProfile" SET is_last_ev = false WHERE site_id = $1 AND is_last_ev = true`,
                    [siteId],
                );
                await client.query(
                    `UPDATE "SiteLoadProfile" SET is_last_ev = true, updated_at = now() WHERE site_id = $1 AND id = $2`,
                    [siteId, jobId],
                );
            }

            const finalRows = await this.readOrdered(client, siteId);
            await client.query('COMMIT');
            return finalRows;
        } catch (error) {
            await client.query('ROLLBACK').catch(() => undefined);
            throw error;
        } finally {
            client.release();
        }
    }
}
