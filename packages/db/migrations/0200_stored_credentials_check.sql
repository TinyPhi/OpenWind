-- analytics: excluded (one yes/no function for a startup check, no new data)
--
-- Migration: 0200_stored_credentials_check
-- ADR-023 Amendment 1 (#1796): the API and worker refuse to start with SECRETS_PROVIDER=none
-- while any organisation has a connector or WhatsApp credential saved, because nothing could
-- decrypt it. Both connect as app_user, which row-level security limits to one tenant, so a
-- plain query would answer "none" for every other tenant.
--
-- This exposes one bit and nothing else: no tenant, no count, no ciphertext. SECURITY DEFINER
-- runs it as the owner (migration_user, BYPASSRLS), with search_path pinned (as in 0114).
-- tenant_messaging_credentials forces RLS on its owner too, so an owner without BYPASSRLS would
-- see no rows and the function would wrongly answer false. It raises an error instead.
--
-- A connector installation without any credential has secrets = '{}' and does not count.
--
-- Rollback:
--   DROP FUNCTION IF EXISTS public.stored_credentials_exist();

CREATE OR REPLACE FUNCTION public.stored_credentials_exist()
RETURNS boolean
LANGUAGE plpgsql
STABLE
SECURITY DEFINER
SET search_path = public, pg_temp
AS $$
BEGIN
  IF NOT EXISTS (
    SELECT 1 FROM pg_roles
    WHERE rolname = current_user AND (rolsuper OR rolbypassrls)
  ) THEN
    RAISE EXCEPTION 'stored_credentials_exist: its owner % cannot see every tenant (needs BYPASSRLS)', current_user;
  END IF;

  RETURN EXISTS (SELECT 1 FROM connector_credentials WHERE secrets <> '{}'::jsonb)
      OR EXISTS (SELECT 1 FROM tenant_messaging_credentials);
END;
$$;

REVOKE ALL ON FUNCTION public.stored_credentials_exist() FROM PUBLIC;
DO $$
BEGIN
  IF EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'app_user') THEN
    EXECUTE 'GRANT EXECUTE ON FUNCTION public.stored_credentials_exist() TO app_user';
  END IF;
END
$$;
