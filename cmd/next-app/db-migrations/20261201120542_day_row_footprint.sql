-- Migration: day_row_footprint
-- Created at: 2026-12-01T18:05:42.449Z
--
-- Shrinks each EnergyDayArchive row before the history backfill adds ~50k days
-- (spec: docs/superpowers/specs/2026-12-01-day-row-footprint-design.md).
--
-- Expand only. No row is rewritten here, so the code still running between this
-- migration and the deploy reads and writes exactly as before:
--   * "DayAttribution" holds each distinct segment timeline once, keyed by a
--     content hash (the first 8 bytes of SHA-256 of the canonical jsonb text).
--     Rows point at it with attribution_id; attribution stays for older rows.
--   * public.day_attribution_of(attribution, attribution_id) is the one way to
--     read a row's timeline, inline or shared. The digest functions use it.
--   * EnergyDayArchive_soc_timestamp_idx goes: the only query that used it reads
--     a two-hour window by primary key instead.
-- The compaction step in the archive cron (history-archive/compact-day-rows.ts)
-- then moves existing timelines into "DayAttribution" and drops the latest-sample
-- projection from archived rows, in bounded batches.

CREATE TABLE IF NOT EXISTS "DayAttribution" (
    id bigint PRIMARY KEY,
    attribution jsonb NOT NULL,
    CONSTRAINT "DayAttribution_shape_check" CHECK (
        jsonb_typeof(attribution -> 'timelineRevision') = 'string'
        AND jsonb_typeof(attribution -> 'segments') = 'array'
    )
);

ALTER TABLE "DayAttribution" ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON "DayAttribution" FROM PUBLIC;
REVOKE ALL ON "DayAttribution" FROM anon;
REVOKE ALL ON "DayAttribution" FROM authenticated;
GRANT ALL ON "DayAttribution" TO service_role;

ALTER TABLE "EnergyDayArchive" ADD COLUMN IF NOT EXISTS attribution_id bigint;
DO $$
BEGIN
    IF NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conname = 'EnergyDayArchive_attribution_id_fkey') THEN
        ALTER TABLE "EnergyDayArchive" ADD CONSTRAINT "EnergyDayArchive_attribution_id_fkey"
            FOREIGN KEY (attribution_id) REFERENCES "DayAttribution"(id);
    END IF;
END $$;

-- A day with samples has exactly one timeline, inline or shared; an empty day has none.
ALTER TABLE "EnergyDayArchive" DROP CONSTRAINT IF EXISTS "EnergyDayArchive_attribution_check";
ALTER TABLE "EnergyDayArchive" ADD CONSTRAINT "EnergyDayArchive_attribution_check" CHECK (
    (metadata_version = 3 AND status IS DISTINCT FROM 'empty') = (attribution IS NOT NULL OR attribution_id IS NOT NULL)
    AND (attribution IS NULL OR attribution_id IS NULL)
    AND (attribution IS NULL OR (
        jsonb_typeof(attribution -> 'timelineRevision') IS NOT DISTINCT FROM 'string'
        AND jsonb_typeof(attribution -> 'segments') IS NOT DISTINCT FROM 'array'))
);

-- The content key. jsonb text is canonical (key order and spacing), so equal timelines share it.
CREATE OR REPLACE FUNCTION public.day_attribution_id(p_attribution jsonb) RETURNS bigint
LANGUAGE sql IMMUTABLE STRICT SET search_path = public, pg_temp AS $$
    SELECT ('x' || substr(encode(sha256(convert_to(p_attribution::text, 'UTF8')), 'hex'), 1, 16))::bit(64)::bigint
$$;

-- Stores a timeline once and returns its id; a hash collision raises instead of sharing the wrong timeline.
CREATE OR REPLACE FUNCTION public.intern_day_attribution(p_attribution jsonb) RETURNS bigint
LANGUAGE plpgsql SET search_path = public, pg_temp AS $$
DECLARE
    key bigint := public.day_attribution_id(p_attribution);
    stored jsonb;
BEGIN
    IF p_attribution IS NULL THEN RAISE EXCEPTION 'Day attribution missing'; END IF;
    INSERT INTO public."DayAttribution" (id, attribution) VALUES (key, p_attribution) ON CONFLICT (id) DO NOTHING;
    SELECT attribution INTO stored FROM public."DayAttribution" WHERE id = key;
    IF stored IS DISTINCT FROM p_attribution THEN RAISE EXCEPTION 'Day attribution hash collision'; END IF;
    RETURN key;
END $$;

-- A row's timeline: inline (older rows) or shared.
CREATE OR REPLACE FUNCTION public.day_attribution_of(p_attribution jsonb, p_attribution_id bigint) RETURNS jsonb
LANGUAGE sql STABLE SET search_path = public, pg_temp AS $$
    SELECT COALESCE(p_attribution, (SELECT d.attribution FROM public."DayAttribution" d WHERE d.id = p_attribution_id))
$$;

REVOKE ALL ON FUNCTION public.day_attribution_id(jsonb) FROM PUBLIC, anon, authenticated;
REVOKE ALL ON FUNCTION public.intern_day_attribution(jsonb) FROM PUBLIC, anon, authenticated;
REVOKE ALL ON FUNCTION public.day_attribution_of(jsonb, bigint) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.day_attribution_id(jsonb) TO service_role;
GRANT EXECUTE ON FUNCTION public.intern_day_attribution(jsonb) TO service_role;
GRANT EXECUTE ON FUNCTION public.day_attribution_of(jsonb, bigint) TO service_role;

-- The digest functions, unchanged except that they read the timeline through day_attribution_of.
CREATE OR REPLACE FUNCTION public.verify_compact_day_metadata(p_site text, p_day timestamp with time zone, p_billing boolean)
 RETURNS boolean
 LANGUAGE plpgsql
 STABLE
 SET search_path TO 'public', 'pg_temp'
AS $function$
DECLARE a record; body bytea; row_count bigint; sample_sum bigint; actual text; attribution_bytes bytea:=''::bytea;
    timeline bytea; segment_count bigint; segment_body bytea;
BEGIN
    SELECT site_id,day_start,day_end,revision,attribution_complete,sample_count,first_timestamp,last_timestamp,
        max_interior_gap_ms,metadata_checksum,format_version,metadata_version,
        public.day_attribution_of(attribution,attribution_id) AS attribution INTO a
    FROM public."EnergyDayArchive" WHERE site_id=p_site AND day_start=p_day;
    IF NOT FOUND OR a.format_version<>2 OR a.metadata_version<>3 OR a.metadata_checksum IS NULL THEN
        RAISE EXCEPTION 'Day metadata mismatch';
    END IF;
    IF jsonb_typeof(a.attribution->'timelineRevision') IS DISTINCT FROM 'string' OR jsonb_typeof(a.attribution->'segments') IS DISTINCT FROM 'array' THEN
        RAISE EXCEPTION 'Day metadata mismatch';
    END IF;
    timeline:=convert_to(a.attribution->>'timelineRevision','UTF8');
    SELECT count(*),string_agg(int4send((s->>'offset')::integer) || int4send((s->>'tariffId')::integer)
        || decode(CASE WHEN s->>'scheduleId' IS NULL THEN '00' ELSE '01' END,'hex') || int4send(COALESCE((s->>'scheduleId')::integer,0)),
        ''::bytea ORDER BY n)
        INTO segment_count,segment_body
    FROM jsonb_array_elements(a.attribution->'segments') WITH ORDINALITY AS e(s,n);
    IF segment_count<1 THEN RAISE EXCEPTION 'Day metadata mismatch'; END IF;
    attribution_bytes:=int4send(octet_length(timeline)) || timeline || int4send(segment_count::integer) || segment_body;
    SELECT count(*),sum(sample_count),string_agg(
        int4send(tariff_id) || decode(CASE WHEN tariff_schedule_id IS NULL THEN '00' ELSE '01' END,'hex') || int4send(COALESCE(tariff_schedule_id,0))
        || float8send(load_power) || float8send(solar_power) || float8send(grid_power) || float8send(battery_power)
        || float8send(sample_import_wh) || float8send(sample_export_wh) || float8send(sample_charge_wh) || float8send(sample_discharge_wh)
        || int4send(sample_count),''::bytea ORDER BY tariff_id,tariff_schedule_id NULLS FIRST)
        INTO row_count,sample_sum,body
    FROM public."EnergyDaySummary" WHERE site_id=p_site AND day_start=p_day AND revision=a.revision;
    IF row_count<1 OR sample_sum<>a.sample_count THEN RAISE EXCEPTION 'Day metadata mismatch'; END IF;
    actual:=encode(sha256(decode('43454d33','hex') || int4send(octet_length(convert_to(a.site_id,'UTF8'))) || convert_to(a.site_id,'UTF8')
        || int8send((EXTRACT(EPOCH FROM a.day_start)*1000)::bigint) || int8send((EXTRACT(EPOCH FROM a.day_end)*1000)::bigint)
        || decode(CASE WHEN a.attribution_complete THEN '01' ELSE '00' END,'hex') || int4send(a.sample_count)
        || int8send((EXTRACT(EPOCH FROM a.first_timestamp)*1000)::bigint) || int8send((EXTRACT(EPOCH FROM a.last_timestamp)*1000)::bigint)
        || int4send(a.max_interior_gap_ms) || attribution_bytes || int4send(row_count::integer) || body),'hex');
    IF actual IS DISTINCT FROM a.metadata_checksum THEN RAISE EXCEPTION 'Day metadata mismatch'; END IF;
    IF p_billing AND (NOT a.attribution_complete OR EXISTS (
        SELECT 1 FROM public."EnergyDaySummary" WHERE site_id=p_site AND day_start=p_day AND revision=a.revision AND tariff_schedule_id IS NULL
    )) THEN RAISE EXCEPTION 'Incomplete tariff attribution'; END IF;
    RETURN true;
END;
$function$;

CREATE OR REPLACE FUNCTION public.verify_compact_day_range(p_site text, p_start timestamp with time zone, p_end timestamp with time zone)
 RETURNS boolean
 LANGUAGE plpgsql
 STABLE
 SET search_path TO 'public', 'pg_temp'
AS $function$
BEGIN
    IF EXISTS (
        SELECT 1 FROM public."EnergyDayArchive" a
        CROSS JOIN LATERAL (SELECT public.day_attribution_of(a.attribution,a.attribution_id) AS attribution) t
        CROSS JOIN LATERAL (
            -- Never expand a non-array: that day fails the shape check below instead.
            SELECT count(*) AS n,string_agg(int4send((s->>'offset')::integer) || int4send((s->>'tariffId')::integer)
                || decode(CASE WHEN s->>'scheduleId' IS NULL THEN '00' ELSE '01' END,'hex') || int4send(COALESCE((s->>'scheduleId')::integer,0)),
                ''::bytea ORDER BY e.n) AS body
            FROM jsonb_array_elements(CASE WHEN jsonb_typeof(t.attribution->'segments')='array' THEN t.attribution->'segments' ELSE '[]'::jsonb END)
                WITH ORDINALITY AS e(s,n)
        ) g
        CROSS JOIN LATERAL (
            SELECT count(*) AS n,sum(s.sample_count) AS samples,string_agg(
                int4send(s.tariff_id) || decode(CASE WHEN s.tariff_schedule_id IS NULL THEN '00' ELSE '01' END,'hex') || int4send(COALESCE(s.tariff_schedule_id,0))
                || float8send(s.load_power) || float8send(s.solar_power) || float8send(s.grid_power) || float8send(s.battery_power)
                || float8send(s.sample_import_wh) || float8send(s.sample_export_wh) || float8send(s.sample_charge_wh) || float8send(s.sample_discharge_wh)
                || int4send(s.sample_count),''::bytea ORDER BY s.tariff_id,s.tariff_schedule_id NULLS FIRST) AS body
            FROM public."EnergyDaySummary" s WHERE s.site_id=a.site_id AND s.day_start=a.day_start AND s.revision=a.revision
        ) m
        WHERE a.site_id=p_site AND a.day_start>=p_start AND a.day_end<=p_end
            AND a.format_version=2 AND a.metadata_version=3 AND a.metadata_checksum IS NOT NULL
            -- IS NOT TRUE: a NULL anywhere (a missing field or segment) fails the day.
            AND (jsonb_typeof(t.attribution->'timelineRevision')='string' AND g.n>=1 AND m.n>=1 AND m.samples=a.sample_count
                AND encode(sha256(decode('43454d33','hex') || int4send(octet_length(convert_to(a.site_id,'UTF8'))) || convert_to(a.site_id,'UTF8')
                    || int8send((EXTRACT(EPOCH FROM a.day_start)*1000)::bigint) || int8send((EXTRACT(EPOCH FROM a.day_end)*1000)::bigint)
                    || decode(CASE WHEN a.attribution_complete THEN '01' ELSE '00' END,'hex') || int4send(a.sample_count)
                    || int8send((EXTRACT(EPOCH FROM a.first_timestamp)*1000)::bigint) || int8send((EXTRACT(EPOCH FROM a.last_timestamp)*1000)::bigint)
                    || int4send(a.max_interior_gap_ms)
                    || int4send(octet_length(convert_to(t.attribution->>'timelineRevision','UTF8'))) || convert_to(t.attribution->>'timelineRevision','UTF8')
                    || int4send(g.n::integer) || g.body
                    || int4send(m.n::integer) || m.body),'hex')=a.metadata_checksum) IS NOT TRUE
    ) THEN RAISE EXCEPTION 'Day metadata mismatch'; END IF;
    RETURN true;
END;
$function$;

-- Ten scans on Prod since March (pg_stat_user_indexes, 2026-12-01); ~52 B per row.
DROP INDEX IF EXISTS "EnergyDayArchive_soc_timestamp_idx";
