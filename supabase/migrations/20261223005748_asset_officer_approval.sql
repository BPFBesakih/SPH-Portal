BEGIN;
CREATE TABLE IF NOT EXISTS portal.asset_event_proposals (
 id TEXT PRIMARY KEY REFERENCES portal.asset_events(id), asset_version INTEGER NOT NULL,
 changes_json TEXT NOT NULL, history_json TEXT NOT NULL, summary TEXT NOT NULL,
 created_at TEXT NOT NULL, updated_at TEXT NOT NULL, row_version INTEGER NOT NULL
);
ALTER TABLE portal.asset_event_proposals ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON portal.asset_event_proposals FROM PUBLIC,anon,authenticated,service_role;
CREATE INDEX IF NOT EXISTS asset_events_pending_lookup ON portal.asset_events(asset_id) WHERE decision='PENDING';
COMMIT;
