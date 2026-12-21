BEGIN;
CREATE TABLE IF NOT EXISTS portal.attendance_permit_requests (
 id TEXT PRIMARY KEY, employee_id TEXT NOT NULL REFERENCES portal.employees(id),
 device_id TEXT NOT NULL REFERENCES portal.attendance_devices(id), client_key TEXT NOT NULL,
 work_date TEXT NOT NULL CHECK(length(work_date)=10), reason TEXT NOT NULL CHECK(length(reason) BETWEEN 1 AND 500),
 status TEXT NOT NULL CHECK(status IN ('PENDING','APPROVED','REJECTED')),
 decided_by UUID REFERENCES public.app_users(id), decided_at TEXT, day_note_id TEXT REFERENCES portal.attendance_day_notes(id),
 created_at TEXT NOT NULL, updated_at TEXT NOT NULL, row_version INTEGER NOT NULL,
 UNIQUE(device_id,client_key),
 CHECK ((status='PENDING' AND decided_by IS NULL AND decided_at IS NULL) OR
        (status<>'PENDING' AND decided_by IS NOT NULL AND decided_at IS NOT NULL)),
 CHECK ((status='APPROVED')=(day_note_id IS NOT NULL)));
CREATE UNIQUE INDEX IF NOT EXISTS attendance_permit_pending ON portal.attendance_permit_requests(employee_id,work_date) WHERE status='PENDING';
CREATE INDEX IF NOT EXISTS attendance_permit_history ON portal.attendance_permit_requests(employee_id,created_at);
ALTER TABLE portal.attendance_permit_requests ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON portal.attendance_permit_requests FROM PUBLIC, anon, authenticated, service_role;
COMMIT;
