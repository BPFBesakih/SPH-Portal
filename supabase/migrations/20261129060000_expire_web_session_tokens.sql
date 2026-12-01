BEGIN;

-- Mark natural expiry at its original time. Keep session metadata for audit.
CREATE OR REPLACE FUNCTION portal_auth_private.expire_web_session_tokens()
RETURNS integer LANGUAGE sql VOLATILE SECURITY INVOKER SET search_path = '' AS $$
  WITH expired AS (
    SELECT id FROM portal_auth_private.web_sessions
    WHERE expires_at <= statement_timestamp() AND token_box IS NOT NULL
    ORDER BY expires_at, id LIMIT 500 FOR UPDATE SKIP LOCKED
  ), cleared AS (
    UPDATE portal_auth_private.web_sessions w
    SET revoked_at = w.expires_at, token_box = NULL, lease_hash = NULL,
        lease_until = NULL, version = w.version + 1
    FROM expired WHERE w.id = expired.id RETURNING w.id
  ) SELECT count(*)::integer FROM cleared
$$;
REVOKE ALL ON FUNCTION portal_auth_private.expire_web_session_tokens()
  FROM PUBLIC, anon, authenticated, service_role;

SELECT cron.schedule('portal-expire-web-session-tokens', '*/5 * * * *',
  'SELECT portal_auth_private.expire_web_session_tokens()');
COMMIT;
