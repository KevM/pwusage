-- Drop the NILM LoadTag table now that load detection, tagging, and all
-- application references were removed in PR #499.

DROP TABLE IF EXISTS "LoadTag";
