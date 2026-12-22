BEGIN;
CREATE TABLE portal.personal_notifications (
 id bigint GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
 employee_id text NOT NULL REFERENCES portal.employees(id),
 event_key text NOT NULL, kind text NOT NULL, state text NOT NULL,
 created_at timestamptz NOT NULL DEFAULT now(), read_at timestamptz,
 UNIQUE(employee_id,event_key)
);
CREATE INDEX personal_notifications_history ON portal.personal_notifications(employee_id,id DESC);
CREATE INDEX personal_notifications_unread ON portal.personal_notifications(employee_id,id DESC) WHERE read_at IS NULL;
CREATE INDEX personal_notifications_retention ON portal.personal_notifications(created_at);
-- Payloadless push. The endpoint is private and bound to one verified personal device.
CREATE TABLE portal.personal_push_devices (
 device_id text PRIMARY KEY REFERENCES portal.attendance_devices(id) ON DELETE CASCADE,
 employee_id text NOT NULL REFERENCES portal.employees(id), endpoint text NOT NULL UNIQUE,
 subscription_id uuid NOT NULL DEFAULT gen_random_uuid()
);
CREATE INDEX personal_push_owner ON portal.personal_push_devices(employee_id);
CREATE TABLE portal.personal_push_queue (
 device_id text PRIMARY KEY REFERENCES portal.personal_push_devices(device_id) ON DELETE CASCADE,
 generation bigint NOT NULL DEFAULT 1, attempts integer NOT NULL DEFAULT 0,
 due_at timestamptz NOT NULL DEFAULT now(), lease uuid
);
CREATE INDEX personal_push_due ON portal.personal_push_queue(due_at);
ALTER TABLE portal.personal_notifications ENABLE ROW LEVEL SECURITY;
ALTER TABLE portal.personal_push_devices ENABLE ROW LEVEL SECURITY;
ALTER TABLE portal.personal_push_queue ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON portal.personal_notifications,portal.personal_push_devices,portal.personal_push_queue FROM PUBLIC,anon,authenticated,service_role;

-- Notifications must never block the request that raises them. Every function below runs inside the
-- leave, permit, purchasing or archive transaction, so a failure is logged (SQLSTATE only) and dropped.
CREATE FUNCTION portal.personal_notice(recipient text, event_key text, kind text, state text) RETURNS void
LANGUAGE plpgsql SET search_path='' AS $$
BEGIN
 IF recipient IS NULL THEN RETURN; END IF;
 INSERT INTO portal.personal_notifications(employee_id,event_key,kind,state)
 SELECT recipient,$2,$3,$4 FROM portal.employees e WHERE e.id=recipient AND e.is_active=1
 ON CONFLICT DO NOTHING;
 IF NOT FOUND THEN RETURN; END IF;
 -- A push subscription removed at the same moment must not undo the inbox entry above.
 BEGIN
  INSERT INTO portal.personal_push_queue AS q(device_id)
  SELECT device_id FROM portal.personal_push_devices WHERE employee_id=recipient ORDER BY device_id
  ON CONFLICT(device_id) DO UPDATE SET generation=q.generation+1,
    due_at=CASE WHEN q.lease IS NULL THEN now() ELSE q.due_at END;
 EXCEPTION WHEN OTHERS THEN RAISE WARNING 'personal push queue skipped: %',SQLSTATE;
 END;
EXCEPTION WHEN OTHERS THEN RAISE WARNING 'personal notice skipped: %',SQLSTATE;
END $$;

CREATE FUNCTION portal.notify_leave_change() RETURNS trigger LANGUAGE plpgsql SET search_path='' AS $$
DECLARE pending boolean := NEW.status IN ('PENDING','CANCELLATION_PENDING');
BEGIN
 IF TG_OP='UPDATE' AND OLD.status=NEW.status AND
    (NOT pending OR OLD.approver_employee_id IS NOT DISTINCT FROM NEW.approver_employee_id) THEN RETURN NEW; END IF;
 PERFORM portal.personal_notice(CASE WHEN pending THEN NEW.approver_employee_id ELSE NEW.employee_id END,
  concat('leave:',NEW.id,':',NEW.approval_cycle,':',NEW.row_version,':',NEW.status),
  CASE WHEN pending THEN 'leave-approval' ELSE 'leave-result' END,
  CASE WHEN TG_OP='UPDATE' AND OLD.status='CANCELLATION_PENDING' AND NEW.status='APPROVED' THEN 'CANCELLATION_REJECTED' ELSE NEW.status END);
 RETURN NEW;
EXCEPTION WHEN OTHERS THEN RAISE WARNING 'notify_leave_change skipped: %',SQLSTATE; RETURN NEW;
END $$;
CREATE TRIGGER personal_leave AFTER INSERT OR UPDATE OF status,approver_employee_id ON portal.leave_requests FOR EACH ROW EXECUTE FUNCTION portal.notify_leave_change();

CREATE FUNCTION portal.notify_permit_change() RETURNS trigger LANGUAGE plpgsql SET search_path='' AS $$
DECLARE recipient text; day text := to_char(now() AT TIME ZONE 'Asia/Makassar','YYYY-MM-DD');
BEGIN
 IF TG_OP='UPDATE' AND OLD.status=NEW.status THEN RETURN NEW; END IF;
 IF NEW.status='PENDING' THEN
  SELECT min(p.supervisor_employee_id) INTO recipient FROM portal.employee_placements p
  WHERE p.employee_id=NEW.employee_id AND p.is_primary=1 AND p.valid_from<=day AND (p.valid_to IS NULL OR p.valid_to>=day) HAVING count(*)=1;
 ELSE recipient:=NEW.employee_id; END IF;
 PERFORM portal.personal_notice(recipient,concat('permit:',NEW.id,':',NEW.status),
  CASE WHEN NEW.status='PENDING' THEN 'permit-approval' ELSE 'permit-result' END,NEW.status);
 RETURN NEW;
EXCEPTION WHEN OTHERS THEN RAISE WARNING 'notify_permit_change skipped: %',SQLSTATE; RETURN NEW;
END $$;
CREATE TRIGGER personal_permit AFTER INSERT OR UPDATE OF status ON portal.attendance_permit_requests FOR EACH ROW EXECUTE FUNCTION portal.notify_permit_change();

CREATE FUNCTION portal.notify_purchase_step() RETURNS trigger LANGUAGE plpgsql SET search_path='' AS $$
DECLARE recipient text; requester text; unit_id text; day text:=to_char(now() AT TIME ZONE 'Asia/Makassar','YYYY-MM-DD');
BEGIN
 IF NEW.status<>'PENDING' THEN RETURN NEW; END IF;
 IF TG_OP='UPDATE' AND OLD.status=NEW.status AND OLD.target_employee_id IS NOT DISTINCT FROM NEW.target_employee_id THEN RETURN NEW; END IF;
 SELECT r.requester_employee_id,r.org_unit_id INTO requester,unit_id FROM portal.purchase_requests r WHERE r.id=NEW.request_id;
 FOR recipient IN
  WITH RECURSIVE ancestors(id) AS (SELECT unit_id UNION SELECT u.parent_id FROM portal.org_units u JOIN ancestors a ON a.id=u.id WHERE u.parent_id IS NOT NULL),
  targets(id) AS (
   SELECT NEW.target_employee_id WHERE NEW.target_kind='EMPLOYEE'
   UNION SELECT d.to_employee_id FROM portal.purchase_delegations d WHERE d.from_employee_id=NEW.target_employee_id AND d.revoked_at IS NULL AND day BETWEEN d.starts_on AND d.ends_on
   UNION SELECT u.employee_id FROM public.app_users u JOIN portal.user_roles ur ON ur.user_id=u.id
    JOIN portal.roles r ON r.id=ur.role_id AND r.is_active=1 JOIN portal.role_permissions rp ON rp.role_id=r.id
    JOIN portal.permissions p ON p.id=rp.permission_id AND p.code='purchasing.requests.verify'
    WHERE NEW.target_kind='VERIFIERS' AND (ur.scope_kind='ALL' OR (ur.scope_kind='ASSIGNED_UNITS' AND EXISTS(
      SELECT 1 FROM portal.user_role_units s WHERE s.user_role_id=ur.id AND (s.org_unit_id=unit_id OR (s.include_descendants=1 AND s.org_unit_id IN (SELECT id FROM ancestors)))))))
  SELECT t.id FROM targets t JOIN public.app_users u ON u.employee_id=t.id AND u.status='ACTIVE' WHERE t.id<>requester ORDER BY t.id
 LOOP
  PERFORM portal.personal_notice(recipient,concat('purchase-step:',NEW.id,':',NEW.row_version),'purchase-approval',NEW.step_kind);
 END LOOP;
 RETURN NEW;
EXCEPTION WHEN OTHERS THEN RAISE WARNING 'notify_purchase_step skipped: %',SQLSTATE; RETURN NEW;
END $$;
CREATE TRIGGER personal_purchase_step AFTER INSERT OR UPDATE OF status,target_employee_id ON portal.purchase_approval_steps FOR EACH ROW EXECUTE FUNCTION portal.notify_purchase_step();

CREATE FUNCTION portal.notify_purchase_change() RETURNS trigger LANGUAGE plpgsql SET search_path='' AS $$
BEGIN
 IF OLD.status<>NEW.status AND NEW.status IN ('returned','rejected','cancelled','pending_requester_confirmation','completed') THEN
  PERFORM portal.personal_notice(NEW.requester_employee_id,concat('purchase:',NEW.id,':',NEW.row_version),'purchase-result',NEW.status);
 END IF;
 IF NEW.pic_employee_id IS NOT NULL AND OLD.pic_employee_id IS DISTINCT FROM NEW.pic_employee_id THEN
  PERFORM portal.personal_notice(NEW.pic_employee_id,concat('purchase-pic:',NEW.id,':',NEW.row_version),'purchase-assigned',NEW.status);
 END IF;
 RETURN NEW;
EXCEPTION WHEN OTHERS THEN RAISE WARNING 'notify_purchase_change skipped: %',SQLSTATE; RETURN NEW;
END $$;
CREATE TRIGGER personal_purchase_change AFTER UPDATE OF status,pic_employee_id ON portal.purchase_requests FOR EACH ROW EXECUTE FUNCTION portal.notify_purchase_change();

CREATE FUNCTION portal.notify_archive_recipient() RETURNS trigger LANGUAGE plpgsql SET search_path='' AS $$
BEGIN
 PERFORM portal.personal_notice(u.employee_id,concat('archive:',NEW.id),'archive',NEW.notification_type)
 FROM public.app_users u WHERE u.id=NEW.recipient_user_id AND u.status='ACTIVE';
 RETURN NEW;
EXCEPTION WHEN OTHERS THEN RAISE WARNING 'notify_archive_recipient skipped: %',SQLSTATE; RETURN NEW;
END $$;
CREATE TRIGGER personal_archive AFTER INSERT ON portal.archive_notifications FOR EACH ROW EXECUTE FUNCTION portal.notify_archive_recipient();

CREATE FUNCTION portal.clear_personal_push_device() RETURNS trigger LANGUAGE plpgsql SET search_path='' AS $$
BEGIN
 IF NEW.status<>'ACTIVE' OR NEW.kind<>'PERSONAL' OR OLD.owner_employee_id IS DISTINCT FROM NEW.owner_employee_id THEN
  DELETE FROM portal.personal_push_devices WHERE device_id=NEW.id;
 END IF;
 RETURN NEW;
END $$;
CREATE TRIGGER personal_push_owner_change AFTER UPDATE OF status,kind,owner_employee_id ON portal.attendance_devices FOR EACH ROW EXECUTE FUNCTION portal.clear_personal_push_device();
REVOKE ALL ON FUNCTION portal.personal_notice(text,text,text,text),portal.notify_leave_change(),portal.notify_permit_change(),
 portal.notify_purchase_step(),portal.notify_purchase_change(),portal.notify_archive_recipient(),portal.clear_personal_push_device() FROM PUBLIC,anon,authenticated,service_role;
COMMIT;
