-- Migration: 0176_api_key_lookup_returns_expiry
-- analytics: excluded (no table: a lookup function is recreated)
--
-- ADR-012 OQ-1 and the Phase A spec R12: a partner calling with an API key should see, on every successful
-- response, when that key expires (X-API-Key-Expires-At). The middleware authenticates a key through
-- resolve_api_key_by_hash (0031, recreated by 0047 and 0053), which did not return expires_at. This returns it as
-- a fifth column. A function's return type cannot be changed in place, so it is dropped and created again.
--
-- Unchanged: it is SECURITY DEFINER with search_path = public, returns nothing for a revoked or expired key, never
-- returns key_hash, is not executable by PUBLIC, and app_user keeps EXECUTE. Ordering: the middleware selects the
-- function's whole row and reads expires_at only when the column is there, so the code can ship before this runs
-- (there is no header until it does) and the migration can ship before the code (the extra column is ignored).
-- The migrator runs every pending migration in one transaction, so the drop and the create are atomic.
--
-- Must apply after 0053 and after any later migration that recreates resolve_api_key_by_hash.
--
-- DOWN MIGRATION (rollback; code that reads expires_at then gets no header, nothing else changes):
--   DROP FUNCTION IF EXISTS resolve_api_key_by_hash(text);
--   CREATE FUNCTION resolve_api_key_by_hash(p_key_hash text)
--   RETURNS TABLE (id uuid, tenant_id uuid, scopes text[], key_hash_argon2 text)
--   LANGUAGE sql SECURITY DEFINER SET search_path = public AS $$
--     SELECT id, tenant_id, scopes, key_hash_argon2 FROM api_keys
--     WHERE key_hash = p_key_hash AND revoked_at IS NULL AND (expires_at IS NULL OR expires_at > now()) LIMIT 1;
--   $$;
--   REVOKE ALL ON FUNCTION resolve_api_key_by_hash(text) FROM PUBLIC;
--   GRANT EXECUTE ON FUNCTION resolve_api_key_by_hash(text) TO app_user;

DROP FUNCTION IF EXISTS resolve_api_key_by_hash(text);

CREATE FUNCTION resolve_api_key_by_hash(p_key_hash text)
RETURNS TABLE (
  id uuid,
  tenant_id uuid,
  scopes text[],
  key_hash_argon2 text,
  expires_at timestamptz
)
LANGUAGE sql
SECURITY DEFINER
SET search_path = public
AS $$
  SELECT k.id, k.tenant_id, k.scopes, k.key_hash_argon2, k.expires_at
  FROM api_keys k
  WHERE k.key_hash = p_key_hash
    AND k.revoked_at IS NULL
    AND (k.expires_at IS NULL OR k.expires_at > now())
  LIMIT 1;
$$;

REVOKE ALL ON FUNCTION resolve_api_key_by_hash(text) FROM PUBLIC;

DO $$
BEGIN
  IF EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'app_user') THEN
    GRANT EXECUTE ON FUNCTION resolve_api_key_by_hash(text) TO app_user;
  END IF;
END
$$;
