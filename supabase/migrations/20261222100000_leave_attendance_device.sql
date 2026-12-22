BEGIN;
ALTER TABLE portal.leave_requests ADD COLUMN source_attendance_device_id text REFERENCES portal.attendance_devices(id);
ALTER TABLE portal.leave_requests DROP CONSTRAINT leave_request_source;
ALTER TABLE portal.leave_requests ADD CONSTRAINT leave_request_source CHECK (
 (submission_source='PORTAL' AND created_by IS NOT NULL AND source_form_link_id IS NULL AND source_shared_form_link_id IS NULL AND source_attendance_device_id IS NULL)
 OR (submission_source='FORM' AND created_by IS NULL AND source_attendance_device_id IS NULL AND
  ((source_form_link_id IS NOT NULL AND source_shared_form_link_id IS NULL)
   OR (source_form_link_id IS NULL AND source_shared_form_link_id IS NOT NULL)))
 OR (submission_source='DEVICE' AND created_by IS NULL AND source_form_link_id IS NULL AND source_shared_form_link_id IS NULL AND source_attendance_device_id IS NOT NULL)
);
CREATE UNIQUE INDEX leave_request_device_idempotency ON portal.leave_requests(employee_id,client_key) WHERE submission_source='DEVICE';
COMMIT;
