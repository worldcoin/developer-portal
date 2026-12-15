-- This restores the retired schema, but data deleted by the up migration cannot
-- be recovered automatically.

ALTER TABLE "public"."action"
  ADD COLUMN "client_secret" varchar NOT NULL DEFAULT '',
  ADD COLUMN "max_accounts_per_user" integer NOT NULL DEFAULT 1;

CREATE TABLE "public"."auth_code" (
  "id" varchar(50) NOT NULL DEFAULT gen_random_friendly_id('auth'),
  "app_id" varchar(50) NOT NULL,
  "auth_code" varchar(32) NOT NULL,
  "expires_at" timestamptz NOT NULL,
  "nullifier_hash" text NOT NULL,
  "created_at" timestamptz NOT NULL DEFAULT now(),
  "updated_at" timestamptz NOT NULL DEFAULT now(),
  "verification_level" varchar NOT NULL DEFAULT '',
  "scope" jsonb,
  "code_challenge" varchar,
  "code_challenge_method" varchar,
  "nonce" varchar,
  "redirect_uri" varchar NOT NULL,
  PRIMARY KEY ("id"),
  FOREIGN KEY ("app_id") REFERENCES "public"."app"("id")
    ON UPDATE CASCADE ON DELETE CASCADE
);

CREATE TRIGGER "set_public_auth_code_updated_at"
BEFORE UPDATE ON "public"."auth_code"
FOR EACH ROW
EXECUTE PROCEDURE "public"."set_current_timestamp_updated_at"();

CREATE TABLE "public"."jwks" (
  "id" varchar(50) NOT NULL DEFAULT gen_random_friendly_id('jwk'),
  "created_at" timestamptz NOT NULL DEFAULT now(),
  "updated_at" timestamptz NOT NULL DEFAULT now(),
  "expires_at" timestamptz NOT NULL,
  "public_jwk" jsonb NOT NULL,
  "kms_id" text UNIQUE,
  PRIMARY KEY ("id")
);

COMMENT ON TABLE "public"."jwks" IS
  'Stores valid JWKs used for offline signature verification';

CREATE TRIGGER "set_public_jwks_updated_at"
BEFORE UPDATE ON "public"."jwks"
FOR EACH ROW
EXECUTE PROCEDURE "public"."set_current_timestamp_updated_at"();

CREATE TABLE "public"."redirect" (
  "id" varchar(50) NOT NULL DEFAULT gen_random_friendly_id('uri'),
  "created_at" timestamptz NOT NULL DEFAULT now(),
  "updated_at" timestamptz NOT NULL DEFAULT now(),
  "action_id" varchar(50) NOT NULL,
  "redirect_uri" varchar(256) NOT NULL,
  PRIMARY KEY ("id"),
  FOREIGN KEY ("action_id") REFERENCES "public"."action"("id")
    ON UPDATE RESTRICT ON DELETE CASCADE
);

CREATE TRIGGER "set_public_redirect_updated_at"
BEFORE UPDATE ON "public"."redirect"
FOR EACH ROW
EXECUTE PROCEDURE "public"."set_current_timestamp_updated_at"();

CREATE FUNCTION "public"."validate_url"()
RETURNS trigger AS $$
DECLARE
  url text;
BEGIN
  url := NEW.redirect_uri;
  IF url IS NOT NULL AND url != '' THEN
    IF strpos(url, 'http://localhost') = 1 OR strpos(url, 'https://localhost') = 1 THEN
      IF NOT (url ~* '^https?://localhost(:[0-9]+)?(/[^\s?]*)(\\?[^\s]*)?$') THEN
        RAISE EXCEPTION USING ERRCODE = '22000', MESSAGE = 'Invalid localhost URL format.';
      END IF;
    ELSE
      IF NOT (url ~* '^https?://([[:alnum:]_-]+\.)+[[:alnum:]_-]+(/[[:alnum:]_\-./?%&=]*)?$') THEN
        RAISE EXCEPTION USING ERRCODE = '22000', MESSAGE = 'Invalid URL format.';
      END IF;
      IF strpos(url, 'https://') = 0 THEN
        RAISE EXCEPTION USING
          ERRCODE = '22000',
          MESSAGE = 'URL must use HTTPS protocol unless it is localhost.';
      END IF;
    END IF;
  END IF;
  RETURN NEW;
END;
$$ LANGUAGE plpgsql;

CREATE TRIGGER "validate_redirect_uri_on_redirect"
BEFORE INSERT OR UPDATE ON "public"."redirect"
FOR EACH ROW
EXECUTE FUNCTION "public"."validate_url"();

CREATE FUNCTION "public"."count_redirects"("public"."action")
RETURNS integer
LANGUAGE sql
STABLE
AS $function$
  SELECT COUNT(id)::integer
  FROM "public"."redirect"
  WHERE action_id = $1.id
$function$;
