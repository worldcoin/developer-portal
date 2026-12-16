DROP FUNCTION IF EXISTS "public"."count_redirects"("public"."action");

DROP TABLE "public"."auth_code";
DROP TABLE "public"."jwks";
DROP TABLE "public"."redirect";

DROP FUNCTION IF EXISTS "public"."validate_url"();

ALTER TABLE "public"."action"
  DROP COLUMN "client_secret",
  DROP COLUMN "max_accounts_per_user";
