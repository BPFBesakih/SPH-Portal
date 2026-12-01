BEGIN;
CREATE TABLE IF NOT EXISTS portal.merchandise_checkouts (
  cashier_id uuid NOT NULL REFERENCES public.app_users(id),
  client_key uuid NOT NULL,
  payload_hash text NOT NULL CHECK (length(payload_hash)=64),
  sale_id text NOT NULL UNIQUE REFERENCES portal.merchandise_sales(id) DEFERRABLE INITIALLY DEFERRED,
  PRIMARY KEY (cashier_id,client_key)
);
ALTER TABLE portal.merchandise_checkouts ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON TABLE portal.merchandise_checkouts FROM PUBLIC, anon, authenticated, service_role;
COMMIT;
