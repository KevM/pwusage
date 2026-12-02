-- Keep the expanded schema compatible with both deployed applications.
-- The next application uses only the binary columns. This trigger keeps the
-- hex columns populated until that version is live and the contract can run.
BEGIN;
SET LOCAL lock_timeout = '5s';
LOCK TABLE public."EnergyDayArchive" IN SHARE ROW EXCLUSIVE MODE;

-- A Dev copy or an older writer can still leave a small tail after the cron.
UPDATE public."EnergyDayArchive"
SET checksum_bin = COALESCE(checksum_bin, decode(checksum, 'hex')),
    payload_checksum_bin = COALESCE(payload_checksum_bin, decode(payload_checksum, 'hex')),
    metadata_checksum_bin = COALESCE(metadata_checksum_bin, decode(metadata_checksum, 'hex')),
    latest_checksum_bin = COALESCE(latest_checksum_bin, decode(latest_checksum, 'hex'))
WHERE (checksum IS NOT NULL AND checksum_bin IS NULL)
   OR (payload_checksum IS NOT NULL AND payload_checksum_bin IS NULL)
   OR (metadata_checksum IS NOT NULL AND metadata_checksum_bin IS NULL)
   OR (latest_checksum IS NOT NULL AND latest_checksum_bin IS NULL);

CREATE OR REPLACE FUNCTION public.bridge_day_checksum_hex()
RETURNS trigger LANGUAGE plpgsql SET search_path = pg_catalog, pg_temp AS $$
BEGIN
    IF TG_OP = 'INSERT' THEN
        NEW.checksum_bin := COALESCE(NEW.checksum_bin, decode(NEW.checksum, 'hex'));
        NEW.payload_checksum_bin := COALESCE(NEW.payload_checksum_bin, decode(NEW.payload_checksum, 'hex'));
        NEW.metadata_checksum_bin := COALESCE(NEW.metadata_checksum_bin, decode(NEW.metadata_checksum, 'hex'));
        NEW.latest_checksum_bin := COALESCE(NEW.latest_checksum_bin, decode(NEW.latest_checksum, 'hex'));
        NEW.checksum := COALESCE(NEW.checksum, encode(NEW.checksum_bin, 'hex'));
        NEW.payload_checksum := COALESCE(NEW.payload_checksum, encode(NEW.payload_checksum_bin, 'hex'));
        NEW.metadata_checksum := COALESCE(NEW.metadata_checksum, encode(NEW.metadata_checksum_bin, 'hex'));
        NEW.latest_checksum := COALESCE(NEW.latest_checksum, encode(NEW.latest_checksum_bin, 'hex'));
    ELSIF NEW.latest_metadata IS NULL AND NEW.latest_checksum_bin IS NULL
          AND OLD.latest_checksum_bin IS NOT NULL AND NEW.latest_checksum IS NOT DISTINCT FROM OLD.latest_checksum THEN
        -- Archive attachment and compaction clear the projection and its checksum together.
        NEW.latest_checksum := NULL;
    END IF;
    RETURN NEW;
END;
$$;

REVOKE ALL ON FUNCTION public.bridge_day_checksum_hex() FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.bridge_day_checksum_hex() TO service_role;

CREATE OR REPLACE TRIGGER day_checksum_hex_bridge
BEFORE INSERT OR UPDATE OF latest_checksum_bin ON public."EnergyDayArchive"
FOR EACH ROW EXECUTE FUNCTION public.bridge_day_checksum_hex();

COMMIT;
