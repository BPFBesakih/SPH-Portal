BEGIN;
SET LOCAL lock_timeout = '5s';
-- Keep the raw IN/OUT links immutable. The primary key of this projection also
-- protects simultaneous submissions and restoration of a superseded checkout.
LOCK TABLE portal.attendance_events, portal.attendance_corrections IN SHARE ROW EXCLUSIVE MODE;
CREATE TABLE portal.attendance_current_pairs (
 in_event_id text PRIMARY KEY REFERENCES portal.attendance_events(id),
 out_event_id text NOT NULL UNIQUE REFERENCES portal.attendance_events(id));
ALTER TABLE portal.attendance_current_pairs ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON portal.attendance_current_pairs FROM PUBLIC,anon,authenticated,service_role;
CREATE INDEX attendance_corrections_active_void ON portal.attendance_corrections(void_event_id)
 WHERE void_event_id IS NOT NULL AND revoked_at IS NULL;
INSERT INTO portal.attendance_current_pairs(in_event_id,out_event_id)
 SELECT e.pair_event_id,e.id FROM portal.attendance_events e WHERE e.pair_event_id IS NOT NULL
 AND NOT EXISTS (SELECT 1 FROM portal.attendance_corrections c WHERE c.void_event_id=e.id AND c.revoked_at IS NULL);
CREATE FUNCTION portal.attendance_claim_pair() RETURNS trigger LANGUAGE plpgsql SET search_path='' AS $$
BEGIN
 INSERT INTO portal.attendance_current_pairs VALUES(NEW.pair_event_id,NEW.id);
 RETURN NULL;
END $$;
CREATE TRIGGER attendance_claim_pair AFTER INSERT ON portal.attendance_events
 FOR EACH ROW WHEN (NEW.pair_event_id IS NOT NULL) EXECUTE FUNCTION portal.attendance_claim_pair();
CREATE FUNCTION portal.attendance_update_pair() RETURNS trigger LANGUAGE plpgsql SET search_path='' AS $$
BEGIN
 IF TG_OP <> 'DELETE' THEN
  IF NEW.void_event_id IS NOT NULL AND NEW.revoked_at IS NULL THEN
   DELETE FROM portal.attendance_current_pairs WHERE out_event_id=NEW.void_event_id;
  END IF;
 END IF;
 IF TG_OP <> 'INSERT' THEN
  INSERT INTO portal.attendance_current_pairs(in_event_id,out_event_id)
  SELECT e.pair_event_id,e.id FROM portal.attendance_events e WHERE e.id=OLD.void_event_id AND e.pair_event_id IS NOT NULL
  AND NOT EXISTS (SELECT 1 FROM portal.attendance_corrections c WHERE c.void_event_id=e.id AND c.revoked_at IS NULL)
  ON CONFLICT(out_event_id) DO NOTHING;
 END IF;
 RETURN NULL;
END $$;
CREATE TRIGGER attendance_update_pair AFTER INSERT OR UPDATE OF revoked_at,void_event_id OR DELETE ON portal.attendance_corrections
 FOR EACH ROW EXECUTE FUNCTION portal.attendance_update_pair();
REVOKE ALL ON FUNCTION portal.attendance_claim_pair(),portal.attendance_update_pair() FROM PUBLIC,anon,authenticated,service_role;
CREATE INDEX attendance_events_pair_lookup ON portal.attendance_events(pair_event_id) WHERE pair_event_id IS NOT NULL;
DROP INDEX portal.attendance_events_one_pair;
COMMIT;
