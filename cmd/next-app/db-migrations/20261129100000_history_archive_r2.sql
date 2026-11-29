-- Fail fast instead of queueing behind a long transaction while the constraints are replaced.
SET lock_timeout = '5s';

-- Settled day-record payloads may live in Cloudflare R2: the row keeps a pointer
-- (bucket, object, offset, length) instead of the payload bytes.
ALTER TABLE "EnergyDayArchive"
    ADD COLUMN IF NOT EXISTS archive_bucket text,
    ADD COLUMN IF NOT EXISTS archive_object text,
    ADD COLUMN IF NOT EXISTS archive_offset integer,
    ADD COLUMN IF NOT EXISTS archive_length integer;

ALTER TABLE "EnergyDayArchive" DROP CONSTRAINT IF EXISTS "EnergyDayArchive_archive_pointer_check";
ALTER TABLE "EnergyDayArchive" ADD CONSTRAINT "EnergyDayArchive_archive_pointer_check" CHECK (
    (archive_bucket IS NULL AND archive_object IS NULL AND archive_offset IS NULL AND archive_length IS NULL)
    OR (archive_bucket IS NOT NULL AND archive_object IS NOT NULL AND archive_offset IS NOT NULL AND archive_length IS NOT NULL
        AND archive_offset >= 0 AND archive_length > 0)
);

ALTER TABLE "EnergyDayArchive" DROP CONSTRAINT IF EXISTS "EnergyDayArchive_empty_record_check";
ALTER TABLE "EnergyDayArchive" ADD CONSTRAINT "EnergyDayArchive_empty_record_check" CHECK (
    CASE WHEN status IS NOT DISTINCT FROM 'empty' THEN
        format_version = 2 AND metadata_version = 3 AND sample_count = 0
        AND expected_slots = ceil(EXTRACT(EPOCH FROM (day_end - day_start)) / 300)::integer
        AND payload IS NULL AND checksum IS NULL AND codec IS NULL AND axis IS NULL AND payload_checksum IS NULL
        AND metadata_checksum IS NULL AND first_timestamp IS NULL AND last_timestamp IS NULL AND max_interior_gap_ms IS NULL
        AND latest_metadata IS NULL AND latest_checksum IS NULL AND attribution IS NULL
        AND NOT attribution_complete AND fetched_at IS NOT NULL
        AND archive_bucket IS NULL AND archive_object IS NULL AND archive_offset IS NULL AND archive_length IS NULL
    ELSE sample_count >= 1 AND (payload IS NOT NULL OR archive_object IS NOT NULL)
        AND checksum IS NOT NULL AND codec IS NOT NULL AND axis IS NOT NULL
        AND (archive_object IS NULL OR payload_checksum IS NOT NULL)
    END
);

CREATE INDEX IF NOT EXISTS "EnergyDayArchive_archive_object_idx"
    ON "EnergyDayArchive" (archive_bucket, archive_object) WHERE archive_object IS NOT NULL;

-- Objects no row references any more, awaiting deletion from R2.
CREATE TABLE IF NOT EXISTS "ArchiveObjectTombstone" (
    bucket text NOT NULL,
    object_key text NOT NULL,
    unreferenced_at timestamptz NOT NULL DEFAULT now(),
    delete_now boolean NOT NULL DEFAULT false,
    PRIMARY KEY (bucket, object_key)
);

-- Days whose heal was attempted and could not proceed; limits retries.
CREATE TABLE IF NOT EXISTS "ArchiveHealAttempt" (
    site_id text NOT NULL REFERENCES "Site"(id) ON DELETE CASCADE,
    day_start timestamptz NOT NULL,
    reason text NOT NULL CHECK (reason IN ('no_token','tesla_missing')),
    attempted_at timestamptz NOT NULL,
    PRIMARY KEY (site_id, day_start)
);

ALTER TABLE "ArchiveObjectTombstone" ENABLE ROW LEVEL SECURITY;
ALTER TABLE "ArchiveHealAttempt" ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON "ArchiveObjectTombstone", "ArchiveHealAttempt" FROM PUBLIC, anon, authenticated;
GRANT ALL ON "ArchiveObjectTombstone", "ArchiveHealAttempt" TO service_role;

CREATE OR REPLACE FUNCTION public.track_archive_object_refs()
RETURNS trigger LANGUAGE plpgsql SET search_path = public, pg_temp AS $$
BEGIN
    IF TG_OP IN ('DELETE', 'UPDATE') AND OLD.archive_object IS NOT NULL
       AND (TG_OP = 'DELETE'
            OR NEW.archive_object IS DISTINCT FROM OLD.archive_object
            OR NEW.archive_bucket IS DISTINCT FROM OLD.archive_bucket) THEN
        IF NOT EXISTS (
            SELECT 1 FROM "EnergyDayArchive" a
            WHERE a.archive_bucket = OLD.archive_bucket AND a.archive_object = OLD.archive_object
              AND NOT (a.site_id = OLD.site_id AND a.day_start = OLD.day_start)
        ) THEN
            INSERT INTO "ArchiveObjectTombstone" (bucket, object_key, delete_now)
            VALUES (OLD.archive_bucket, OLD.archive_object,
                    coalesce(current_setting('pwusage.archive_delete_now', true), '') = 'on')
            ON CONFLICT (bucket, object_key) DO UPDATE
                SET delete_now = "ArchiveObjectTombstone".delete_now OR EXCLUDED.delete_now,
                    unreferenced_at = now();
        END IF;
    END IF;
    IF TG_OP IN ('INSERT', 'UPDATE') AND NEW.archive_object IS NOT NULL
       AND (TG_OP = 'INSERT'
            OR NEW.archive_object IS DISTINCT FROM OLD.archive_object
            OR NEW.archive_bucket IS DISTINCT FROM OLD.archive_bucket) THEN
        DELETE FROM "ArchiveObjectTombstone" WHERE bucket = NEW.archive_bucket AND object_key = NEW.archive_object;
    END IF;
    RETURN NULL;
END $$;
REVOKE ALL ON FUNCTION public.track_archive_object_refs() FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.track_archive_object_refs() TO service_role;

DROP TRIGGER IF EXISTS track_archive_object_refs ON "EnergyDayArchive";
CREATE TRIGGER track_archive_object_refs
    AFTER INSERT OR DELETE OR UPDATE OF archive_object, archive_bucket ON "EnergyDayArchive"
    FOR EACH ROW EXECUTE FUNCTION public.track_archive_object_refs();

RESET lock_timeout;
