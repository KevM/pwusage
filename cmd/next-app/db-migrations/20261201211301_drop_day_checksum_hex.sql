-- Apply after the application that uses only binary checksums is serving production.
BEGIN;
SET LOCAL lock_timeout = '5s';
LOCK TABLE public."EnergyDayArchive" IN ACCESS EXCLUSIVE MODE;

DO $$
BEGIN
    -- A repeated migration keeps the existing table file and constraints.
    IF NOT EXISTS (
        SELECT 1 FROM pg_attribute
        WHERE attrelid = 'public."EnergyDayArchive"'::regclass
          AND attname = 'checksum' AND NOT attisdropped
    ) THEN
        RETURN;
    END IF;

    IF EXISTS (
        SELECT 1 FROM public."EnergyDayArchive"
        WHERE checksum_bin IS DISTINCT FROM decode(checksum, 'hex')
           OR payload_checksum_bin IS DISTINCT FROM decode(payload_checksum, 'hex')
           OR metadata_checksum_bin IS DISTINCT FROM decode(metadata_checksum, 'hex')
           OR latest_checksum_bin IS DISTINCT FROM decode(latest_checksum, 'hex')
    ) THEN
        RAISE EXCEPTION 'Day checksum conversion is incomplete';
    END IF;

    DROP TRIGGER IF EXISTS day_checksum_hex_bridge ON public."EnergyDayArchive";
    DROP FUNCTION IF EXISTS public.bridge_day_checksum_hex();

    -- Dropping the hex columns drops their dependent CHECK constraints.
    ALTER TABLE public."EnergyDayArchive"
        DROP COLUMN checksum,
        DROP COLUMN payload_checksum,
        DROP COLUMN metadata_checksum,
        DROP COLUMN latest_checksum;

    ALTER TABLE public."EnergyDayArchive"
        ADD CONSTRAINT "EnergyDayArchive_checksum_bin_check" CHECK (octet_length(checksum_bin) = 32),
        ADD CONSTRAINT "EnergyDayArchive_payload_checksum_bin_check" CHECK (octet_length(payload_checksum_bin) = 32),
        ADD CONSTRAINT "EnergyDayArchive_metadata_checksum_bin_check" CHECK (octet_length(metadata_checksum_bin) = 32),
        ADD CONSTRAINT "EnergyDayArchive_latest_checksum_bin_check" CHECK (octet_length(latest_checksum_bin) = 32),
        ADD CONSTRAINT "EnergyDayArchive_metadata_check" CHECK (
            (metadata_checksum_bin IS NULL AND first_timestamp IS NULL AND last_timestamp IS NULL AND max_interior_gap_ms IS NULL)
            OR (metadata_checksum_bin IS NOT NULL
                AND first_timestamp IS NOT NULL AND last_timestamp IS NOT NULL AND max_interior_gap_ms IS NOT NULL
                AND first_timestamp >= day_start AND last_timestamp < day_end AND first_timestamp <= last_timestamp
                AND max_interior_gap_ms >= 0 AND max_interior_gap_ms <= EXTRACT(EPOCH FROM day_end-day_start)*1000)
        ),
        ADD CONSTRAINT "EnergyDayArchive_latest_metadata_pair" CHECK (
            (latest_metadata IS NULL AND latest_checksum_bin IS NULL)
            OR (latest_metadata IS NOT NULL AND latest_checksum_bin IS NOT NULL
                AND latest_metadata->>'version' IS NOT NULL AND latest_metadata->>'version'='1')
        ),
        ADD CONSTRAINT "EnergyDayArchive_v2_record_check" CHECK (
            metadata_version = 3 AND status IS NOT NULL AND fetched_at IS NOT NULL
            AND (metadata_checksum_bin IS NOT NULL OR status = 'empty')
        ),
        ADD CONSTRAINT "EnergyDayArchive_empty_record_check" CHECK (
            CASE WHEN status IS NOT DISTINCT FROM 'empty' THEN
                format_version = 2 AND metadata_version = 3 AND sample_count = 0
                AND expected_slots = ceil(EXTRACT(EPOCH FROM (day_end - day_start)) / 300)::integer
                AND payload IS NULL AND checksum_bin IS NULL AND codec IS NULL AND axis IS NULL AND payload_checksum_bin IS NULL
                AND metadata_checksum_bin IS NULL AND first_timestamp IS NULL AND last_timestamp IS NULL AND max_interior_gap_ms IS NULL
                AND latest_metadata IS NULL AND latest_checksum_bin IS NULL AND attribution IS NULL
                AND NOT attribution_complete AND fetched_at IS NOT NULL
                AND archive_bucket IS NULL AND archive_object IS NULL AND archive_offset IS NULL AND archive_length IS NULL
            ELSE sample_count >= 1 AND (payload IS NOT NULL OR archive_object IS NOT NULL)
                AND checksum_bin IS NOT NULL AND codec IS NOT NULL AND axis IS NOT NULL
                AND (archive_object IS NULL OR payload_checksum_bin IS NOT NULL)
            END
        );

    -- A value-preserving rewrite removes the dropped attributes from existing rows.
    ALTER TABLE public."EnergyDayArchive"
        ALTER COLUMN checksum_bin TYPE bytea USING (checksum_bin || ''::bytea);
END;
$$;

-- Existing verifiers still hash or compare the canonical hex representation.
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
        max_interior_gap_ms,encode(metadata_checksum_bin,'hex') AS metadata_checksum,format_version,metadata_version,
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
        CROSS JOIN LATERAL (SELECT encode(a.metadata_checksum_bin,'hex') AS checksum) c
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
            AND a.format_version=2 AND a.metadata_version=3 AND c.checksum IS NOT NULL
            -- IS NOT TRUE: a NULL anywhere (a missing field or segment) fails the day.
            AND (jsonb_typeof(t.attribution->'timelineRevision')='string' AND g.n>=1 AND m.n>=1 AND m.samples=a.sample_count
                AND encode(sha256(decode('43454d33','hex') || int4send(octet_length(convert_to(a.site_id,'UTF8'))) || convert_to(a.site_id,'UTF8')
                    || int8send((EXTRACT(EPOCH FROM a.day_start)*1000)::bigint) || int8send((EXTRACT(EPOCH FROM a.day_end)*1000)::bigint)
                    || decode(CASE WHEN a.attribution_complete THEN '01' ELSE '00' END,'hex') || int4send(a.sample_count)
                    || int8send((EXTRACT(EPOCH FROM a.first_timestamp)*1000)::bigint) || int8send((EXTRACT(EPOCH FROM a.last_timestamp)*1000)::bigint)
                    || int4send(a.max_interior_gap_ms)
                    || int4send(octet_length(convert_to(t.attribution->>'timelineRevision','UTF8'))) || convert_to(t.attribution->>'timelineRevision','UTF8')
                    || int4send(g.n::integer) || g.body
                    || int4send(m.n::integer) || m.body),'hex')=c.checksum) IS NOT TRUE
    ) THEN RAISE EXCEPTION 'Day metadata mismatch'; END IF;
    RETURN true;
END;
$function$;

-- The latest-projection digest hashes the day's payload checksum as its hex text, so it reads that
-- (and the projection's own checksum) through the twin too.
CREATE OR REPLACE FUNCTION public.verify_compact_latest_metadata(p_site text,p_day timestamptz)
RETURNS boolean LANGUAGE plpgsql STABLE SET search_path=public,pg_temp AS $$
DECLARE a record; d jsonb; s jsonb; c jsonb; actual text;
BEGIN
    SELECT site_id,day_start,day_end,encode(checksum_bin,'hex') AS checksum,latest_metadata,
        encode(latest_checksum_bin,'hex') AS latest_checksum INTO a
    FROM public."EnergyDayArchive" WHERE site_id=p_site AND day_start=p_day;
    IF NOT FOUND OR a.latest_metadata IS NULL OR a.latest_checksum IS NULL THEN RAISE EXCEPTION 'Latest metadata mismatch'; END IF;
    d:=a.latest_metadata;s:=d->'sample';c:=d->'soc';
    actual:=encode(sha256(decode('43454c31','hex')||int4send(octet_length(convert_to(a.site_id,'UTF8')))||convert_to(a.site_id,'UTF8')
        ||int8send((EXTRACT(EPOCH FROM a.day_start)*1000)::bigint)||int8send((EXTRACT(EPOCH FROM a.day_end)*1000)::bigint)||convert_to(a.checksum,'UTF8')||int4send((d->>'version')::int)
        ||int8send((s->>'timestamp')::bigint)||float8send((s->>'loadPower')::float8)||float8send((s->>'solarPower')::float8)||float8send((s->>'gridPower')::float8)||float8send((s->>'batteryPower')::float8)
        ||decode(CASE WHEN s->>'batterySoc' IS NULL THEN '00' ELSE '01' END,'hex')||float8send(COALESCE((s->>'batterySoc')::float8,0))
        ||decode(CASE WHEN c IS NULL OR c='null'::jsonb THEN '00' ELSE '01' END,'hex')||int8send(COALESCE((c->>'timestamp')::bigint,0))||float8send(COALESCE((c->>'value')::float8,0))),'hex');
    IF actual IS DISTINCT FROM a.latest_checksum THEN RAISE EXCEPTION 'Latest metadata mismatch'; END IF;
    RETURN true;
END;
$$;

COMMIT;
