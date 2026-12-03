-- The World ID protocol version the nullifier's proof was verified with.
-- Rows from before this migration have no version.
-- No default, and the check is NOT VALID (enforced for new rows; existing rows
-- are NULL), so neither statement scans or rewrites the table.
ALTER TABLE "public"."nullifier_v4" ADD COLUMN "protocol_version" text;
ALTER TABLE "public"."nullifier_v4"
  ADD CONSTRAINT "nullifier_v4_protocol_version_check"
  CHECK ("protocol_version" IN ('3.0', '4.0')) NOT VALID;
