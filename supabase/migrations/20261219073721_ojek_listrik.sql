BEGIN;

-- Versi uji lama berkas ini (alur petugas halte) memakai bentuk tabel yang berbeda.
-- Hentikan migrasi supaya tidak setengah jadi; hapus dulu tabel lama (docs/OJEK-LISTRIK.md).
DO $guard$
BEGIN
  IF to_regclass('portal.ojek_drivers') IS NOT NULL AND NOT EXISTS (
    SELECT 1 FROM information_schema.columns
    WHERE table_schema = 'portal' AND table_name = 'ojek_drivers' AND column_name = 'employee_id'
  ) THEN
    RAISE EXCEPTION 'Tabel ojek_* versi uji lama masih ada. Hapus dulu (docs/OJEK-LISTRIK.md bagian Rollback), lalu jalankan ulang migrasi ini.';
  END IF;
END
$guard$;

CREATE TABLE IF NOT EXISTS portal.ojek_stops (
  id text PRIMARY KEY CHECK (id ~ '^[a-z0-9]+(-[a-z0-9]+)*$'),
  name text NOT NULL,
  directions text NOT NULL DEFAULT '',
  is_pickup smallint NOT NULL DEFAULT 1 CHECK (is_pickup IN (0,1)),
  booking_open smallint NOT NULL DEFAULT 0 CHECK (booking_open IN (0,1)),
  opens_at time NOT NULL DEFAULT '07:00',
  closes_at time NOT NULL DEFAULT '17:00',
  waiting_limit integer NOT NULL DEFAULT 10 CHECK (waiting_limit BETWEEN 1 AND 100),
  pickup_timeout_min integer NOT NULL DEFAULT 10 CHECK (pickup_timeout_min BETWEEN 3 AND 60),
  merchant_name text,
  qris_image text,
  latitude double precision CHECK (latitude BETWEEN -90 AND 90),
  longitude double precision CHECK (longitude BETWEEN -180 AND 180),
  radius_m integer NOT NULL DEFAULT 75 CHECK (radius_m BETWEEN 20 AND 500),
  -- Kunci QR antre (berganti tiap hari WITA) dan QR selesai (tetap) halte ini.
  qr_secret text NOT NULL DEFAULT encode(sha256(convert_to(gen_random_uuid()::text || gen_random_uuid()::text,'UTF8')),'hex')
    CHECK (qr_secret ~ '^[a-f0-9]{64}$'),
  qr_version integer NOT NULL DEFAULT 1 CHECK (qr_version BETWEEN 1 AND 1000000),
  display_key_hash text CHECK (display_key_hash ~ '^[a-f0-9]{64}$'),
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now(),
  row_version integer NOT NULL DEFAULT 1,
  CHECK (opens_at < closes_at),
  CHECK (qris_image IS NULL OR octet_length(qris_image) <= 110000),
  CHECK ((latitude IS NULL) = (longitude IS NULL)),
  CHECK (display_key_hash IS NULL OR is_pickup = 1),
  CHECK (booking_open = 0 OR (is_pickup = 1 AND merchant_name IS NOT NULL AND qris_image IS NOT NULL AND latitude IS NOT NULL))
);

CREATE TABLE IF NOT EXISTS portal.ojek_routes (
  id text PRIMARY KEY,
  from_stop_id text NOT NULL REFERENCES portal.ojek_stops(id),
  to_stop_id text NOT NULL REFERENCES portal.ojek_stops(id),
  instructions text NOT NULL DEFAULT '',
  est_minutes integer CHECK (est_minutes BETWEEN 1 AND 180),
  fare integer NOT NULL CHECK (fare BETWEEN 100 AND 1000000),
  is_active smallint NOT NULL DEFAULT 0 CHECK (is_active IN (0,1)),
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now(),
  row_version integer NOT NULL DEFAULT 1,
  UNIQUE (from_stop_id,to_stop_id),
  CHECK (from_stop_id <> to_stop_id)
);

CREATE TABLE IF NOT EXISTS portal.ojek_units (
  id text PRIMARY KEY,
  code text NOT NULL UNIQUE,
  plate_no text NOT NULL UNIQUE CHECK (plate_no ~ '^[A-Z0-9]+( [A-Z0-9]+){0,3}$' AND length(plate_no) BETWEEN 3 AND 15),
  is_active smallint NOT NULL DEFAULT 1 CHECK (is_active IN (0,1)),
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now(),
  row_version integer NOT NULL DEFAULT 1
);

-- Pengemudi adalah pegawai portal. Ia masuk ke SPH-Portal dengan akunnya sendiri
-- (role Pengemudi Ojek Listrik) dan memakai satu motor tetap.
CREATE TABLE IF NOT EXISTS portal.ojek_drivers (
  id text PRIMARY KEY,
  employee_id text NOT NULL REFERENCES portal.employees(id),
  name text NOT NULL,
  badge_code text NOT NULL UNIQUE,
  unit_id text NOT NULL REFERENCES portal.ojek_units(id),
  is_active smallint NOT NULL DEFAULT 1 CHECK (is_active IN (0,1)),
  stop_id text REFERENCES portal.ojek_stops(id),
  state text NOT NULL DEFAULT 'OFF_DUTY'
    CHECK (state IN ('OFF_DUTY','READY','ASSIGNED','IN_TRIP','RETURNING','BREAK','CHARGING','SERVICE','RELOCATING')),
  queued_at timestamptz,
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now(),
  row_version integer NOT NULL DEFAULT 1,
  -- Pengemudi yang sedang menjemput tetap memegang urutannya, supaya kembali ke
  -- depan bila penumpangnya tidak datang.
  CHECK ((state IN ('READY','ASSIGNED')) = (queued_at IS NOT NULL)),
  CHECK (state = 'OFF_DUTY' OR stop_id IS NOT NULL),
  CHECK (is_active = 1 OR state = 'OFF_DUTY')
);

-- Satu data pengemudi selamanya milik satu pegawai. Rekap bagi hasil dikelompokkan per data
-- pengemudi, jadi mengganti pegawainya akan mencampur perjalanan dua orang dalam satu baris.
CREATE OR REPLACE FUNCTION portal.ojek_driver_identity_guard() RETURNS trigger LANGUAGE plpgsql SET search_path='' AS $guard$
BEGIN
  IF NEW.employee_id IS DISTINCT FROM OLD.employee_id THEN
    RAISE EXCEPTION 'Pegawai pada data pengemudi Ojek Listrik tidak boleh diganti. Nonaktifkan lalu tambahkan pengemudi baru.';
  END IF;
  RETURN NEW;
END $guard$;
REVOKE ALL ON FUNCTION portal.ojek_driver_identity_guard() FROM PUBLIC,anon,authenticated,service_role;
CREATE OR REPLACE TRIGGER ojek_driver_identity BEFORE UPDATE OF employee_id ON portal.ojek_drivers
  FOR EACH ROW EXECUTE FUNCTION portal.ojek_driver_identity_guard();

CREATE TABLE IF NOT EXISTS portal.ojek_orders (
  id text PRIMARY KEY,
  ticket_no bigint GENERATED ALWAYS AS IDENTITY UNIQUE,
  token_hash text NOT NULL UNIQUE CHECK (token_hash ~ '^[a-f0-9]{64}$'),
  booking_ip_hash text CHECK (booking_ip_hash IS NULL OR booking_ip_hash ~ '^[a-f0-9]{64}$'),
  route_id text NOT NULL REFERENCES portal.ojek_routes(id),
  from_stop_id text NOT NULL REFERENCES portal.ojek_stops(id),
  to_stop_id text NOT NULL REFERENCES portal.ojek_stops(id),
  from_name text NOT NULL,
  to_name text NOT NULL,
  fare integer NOT NULL CHECK (fare BETWEEN 100 AND 1000000),
  expires_at timestamptz NOT NULL,
  status text NOT NULL DEFAULT 'PENDING_PAYMENT' CHECK (status IN ('PENDING_PAYMENT','WAITING','IN_TRIP','COMPLETED','CANCELLED')),
  payment_status text NOT NULL DEFAULT 'UNPAID' CHECK (payment_status IN ('UNPAID','PAID','REFUND_PENDING','REFUNDED')),
  payment_ref text UNIQUE,
  refund_ref text UNIQUE,
  boarding_code text CHECK (boarding_code ~ '^[0-9]{6}$'),
  paid_at timestamptz,
  assigned_at timestamptz,
  released_at timestamptz,
  departed_at timestamptz,
  completed_at timestamptz,
  refunded_at timestamptz,
  cancellation_reason text,
  driver_id text REFERENCES portal.ojek_drivers(id),
  driver_name text,
  unit_id text REFERENCES portal.ojek_units(id),
  unit_code text,
  plate_no text,
  pickup_method text CHECK (pickup_method IN ('SCAN','CODE','OVERRIDE')),
  completion_method text CHECK (completion_method IN ('SCAN','OVERRIDE')),
  completion_latitude double precision,
  completion_longitude double precision,
  completion_accuracy_m integer,
  completion_distance_m integer,
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now(),
  row_version integer NOT NULL DEFAULT 1,
  CHECK (from_stop_id <> to_stop_id),
  CHECK ((payment_status = 'UNPAID') = (payment_ref IS NULL)),
  CHECK ((paid_at IS NOT NULL) = (payment_ref IS NOT NULL)),
  CHECK ((payment_status = 'REFUNDED') = (refund_ref IS NOT NULL AND refunded_at IS NOT NULL)),
  CHECK ((status IN ('WAITING','IN_TRIP','COMPLETED')) = (payment_status = 'PAID')),
  CHECK ((status IN ('WAITING','IN_TRIP','COMPLETED')) = (boarding_code IS NOT NULL)),
  -- Pengemudi ditugaskan saat tiket lunas (WAITING), lalu memindai QR penumpang (IN_TRIP).
  CHECK (status IN ('WAITING','IN_TRIP','COMPLETED') OR (driver_id IS NULL AND unit_id IS NULL)),
  CHECK ((driver_id IS NULL) = (unit_id IS NULL)),
  CHECK ((driver_id IS NULL) = (assigned_at IS NULL)),
  CHECK (status NOT IN ('IN_TRIP','COMPLETED') OR (driver_id IS NOT NULL AND departed_at IS NOT NULL AND pickup_method IS NOT NULL)),
  CHECK (status IN ('IN_TRIP','COMPLETED') OR (departed_at IS NULL AND pickup_method IS NULL)),
  CHECK (released_at IS NULL OR (status = 'WAITING' AND driver_id IS NULL)),
  CHECK ((status = 'COMPLETED') = (completed_at IS NOT NULL)),
  CHECK ((status = 'COMPLETED') = (completion_method IS NOT NULL)),
  CHECK (completion_method IS DISTINCT FROM 'SCAN' OR (completion_latitude IS NOT NULL AND completion_longitude IS NOT NULL
    AND completion_accuracy_m IS NOT NULL AND completion_distance_m IS NOT NULL)),
  CHECK ((status = 'CANCELLED') = (cancellation_reason IS NOT NULL))
);

CREATE TABLE IF NOT EXISTS portal.ojek_moves (
  id text PRIMARY KEY,
  driver_id text NOT NULL REFERENCES portal.ojek_drivers(id),
  unit_id text NOT NULL REFERENCES portal.ojek_units(id),
  unit_code text NOT NULL,
  from_stop_id text NOT NULL REFERENCES portal.ojek_stops(id),
  to_stop_id text NOT NULL REFERENCES portal.ojek_stops(id),
  reason text NOT NULL,
  arrived_at timestamptz,
  cancelled_at timestamptz,
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now(),
  row_version integer NOT NULL DEFAULT 1,
  CHECK (from_stop_id <> to_stop_id),
  CHECK (arrived_at IS NULL OR cancelled_at IS NULL)
);

CREATE TABLE IF NOT EXISTS portal.ojek_booking_quota (
  ip_hash text NOT NULL,
  operation text NOT NULL,
  bucket bigint NOT NULL,
  hits integer NOT NULL CHECK (hits > 0),
  PRIMARY KEY (ip_hash,operation,bucket)
);

CREATE UNIQUE INDEX IF NOT EXISTS ojek_one_active_driver_per_motor ON portal.ojek_drivers(unit_id) WHERE is_active=1;
CREATE UNIQUE INDEX IF NOT EXISTS ojek_one_active_driver_per_employee ON portal.ojek_drivers(employee_id) WHERE is_active=1;
CREATE INDEX IF NOT EXISTS ojek_ready_queue ON portal.ojek_drivers(stop_id,queued_at,id) WHERE state='READY';
CREATE INDEX IF NOT EXISTS ojek_waiting_queue ON portal.ojek_orders(from_stop_id,paid_at,ticket_no) WHERE status='WAITING';
CREATE INDEX IF NOT EXISTS ojek_order_created ON portal.ojek_orders(created_at DESC);
CREATE INDEX IF NOT EXISTS ojek_order_paid ON portal.ojek_orders(paid_at) WHERE paid_at IS NOT NULL;
CREATE INDEX IF NOT EXISTS ojek_order_completed ON portal.ojek_orders(completed_at) WHERE completed_at IS NOT NULL;
CREATE UNIQUE INDEX IF NOT EXISTS ojek_one_driver_order ON portal.ojek_orders(driver_id)
  WHERE status IN ('WAITING','IN_TRIP') AND driver_id IS NOT NULL;
CREATE UNIQUE INDEX IF NOT EXISTS ojek_one_unit_order ON portal.ojek_orders(unit_id)
  WHERE status IN ('WAITING','IN_TRIP') AND unit_id IS NOT NULL;
CREATE UNIQUE INDEX IF NOT EXISTS ojek_one_active_move ON portal.ojek_moves(driver_id) WHERE arrived_at IS NULL AND cancelled_at IS NULL;
CREATE INDEX IF NOT EXISTS ojek_order_booking_ip ON portal.ojek_orders(booking_ip_hash) WHERE status='PENDING_PAYMENT';
CREATE INDEX IF NOT EXISTS ojek_move_created ON portal.ojek_moves(created_at DESC);
CREATE INDEX IF NOT EXISTS ojek_quota_bucket ON portal.ojek_booking_quota(bucket);

DO $rls$
DECLARE table_name text;
BEGIN
  FOREACH table_name IN ARRAY ARRAY['ojek_stops','ojek_routes','ojek_units','ojek_drivers','ojek_orders','ojek_moves','ojek_booking_quota'] LOOP
    EXECUTE format('ALTER TABLE portal.%I ENABLE ROW LEVEL SECURITY',table_name);
    EXECUTE format('REVOKE ALL ON TABLE portal.%I FROM PUBLIC,anon,authenticated,service_role',table_name);
  END LOOP;
END
$rls$;

-- Pengosongan harian (hari WITA). pg_cron menjalankannya tepat 00.00 WITA; portal-api juga
-- memanggilnya di awal setiap perubahan Ojek sebagai cadangan bila jadwal terlambat.
-- Antrean dan status pengemudi kemarin dikosongkan, tiket lunas kemarin yang tidak pernah
-- dijemput dibatalkan dan masuk antrean pengembalian dana. Perjalanan dan perpindahan yang
-- masih berjalan tidak disentuh. Versi baris pengemudi sengaja tidak dinaikkan: tampilan portal
-- sudah menampilkan status kemarin sebagai Selesai bertugas, jadi isian yang dibuka dari
-- tampilan itu tidak boleh ditolak sebagai "data sudah berubah".
CREATE OR REPLACE FUNCTION portal.ojek_reset_stale_day(p_actor uuid DEFAULT NULL) RETURNS integer
LANGUAGE plpgsql VOLATILE SECURITY INVOKER SET search_path='' AS $reset$
DECLARE
  v_now timestamptz := statement_timestamp();
  v_day date := (v_now AT TIME ZONE 'Asia/Makassar')::date;
  v_start timestamptz := v_day::timestamp AT TIME ZONE 'Asia/Makassar';
  v_stamp text := to_char(v_now AT TIME ZONE 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS.MS"Z"');
  v_orders integer;
  v_drivers integer;
BEGIN
  -- Kunci yang sama dengan setiap perubahan portal-api, supaya jadwal tidak berjalan di tengah perubahan lain.
  PERFORM pg_advisory_xact_lock(734829610160009);
  UPDATE portal.ojek_orders SET status='CANCELLED',payment_status='REFUND_PENDING',boarding_code=NULL,
    driver_id=NULL,driver_name=NULL,unit_id=NULL,unit_code=NULL,plate_no=NULL,assigned_at=NULL,released_at=NULL,
    cancellation_reason='Tidak dijemput sampai hari layanan berakhir.',updated_at=v_now,row_version=row_version+1
  WHERE status='WAITING' AND paid_at<v_start;
  GET DIAGNOSTICS v_orders = ROW_COUNT;
  UPDATE portal.ojek_drivers SET state='OFF_DUTY',stop_id=NULL,queued_at=NULL,updated_at=v_now
  WHERE (state IN ('READY','ASSIGNED') AND queued_at<v_start)
     OR (state IN ('RETURNING','BREAK','CHARGING','SERVICE') AND updated_at<v_start);
  GET DIAGNOSTICS v_drivers = ROW_COUNT;
  IF v_orders > 0 OR v_drivers > 0 THEN
    INSERT INTO portal.audit_events(id,actor_user_id,action,object_type,object_key,occurred_at,outcome,request_id,reason,
      change_summary,created_at,updated_at,row_version)
    VALUES (gen_random_uuid()::text,p_actor,'DAILY_RESET','ojek_drivers',v_day::text,v_stamp,'SUCCESS',gen_random_uuid()::text,'',
      jsonb_build_object('cancelled_orders',v_orders,'drivers_off_duty',v_drivers)::text,v_stamp,v_stamp,1);
  END IF;
  RETURN v_orders + v_drivers;
END
$reset$;
REVOKE ALL ON FUNCTION portal.ojek_reset_stale_day(uuid) FROM PUBLIC,anon,authenticated,service_role;
-- 16.00 UTC = 00.00 WITA.
SELECT cron.schedule('portal-ojek-daily-reset','0 16 * * *','SELECT portal.ojek_reset_stale_day()');

-- Satu rute dulu: Manik Mas → Padma Bhuana. Padma Bhuana menjadi titik selesai;
-- rute baliknya disimpan nonaktif untuk pengembangan berikutnya.
INSERT INTO portal.ojek_stops (id,name,directions,is_pickup) VALUES
  ('manik-mas','Wantilan Manik Mas','Di sebelah halte shuttle bus Manik Mas.',1),
  ('padma-bhuana','Padma Bhuana','Di tikungan pemberhentian shuttle bus depan Patung Padma Bhuana.',0),
  ('batu-madeg','Batu Madeg','Titik turun.',0),
  ('pedarman','Pedarman','Titik turun.',0)
ON CONFLICT(id) DO NOTHING;

INSERT INTO portal.ojek_routes (id,from_stop_id,to_stop_id,instructions,fare,is_active) VALUES
  ('manik-mas-padma-bhuana','manik-mas','padma-bhuana','',10000,1),
  ('padma-bhuana-manik-mas','padma-bhuana','manik-mas','Melalui Margi Agung.',10000,0),
  ('manik-mas-batu-madeg','manik-mas','batu-madeg','',15000,0),
  ('manik-mas-pedarman','manik-mas','pedarman','',15000,0)
ON CONFLICT(id) DO NOTHING;

INSERT INTO public.app_permissions(code,module_code,resource,action) VALUES
  ('ojek.operations.manage','ojek','ojek.operations','manage'),
  ('ojek.settings.manage','ojek','ojek.settings','manage'),
  ('ojek.finance.manage','ojek','ojek.finance','manage'),
  ('ojek.driver.use','ojek','ojek.driver','use')
ON CONFLICT(code) DO NOTHING;

INSERT INTO public.app_roles(code,name) VALUES
  ('OJEK_PENGELOLA','Pengelola Ojek Listrik'),
  ('OJEK_PETUGAS','Petugas Halte Ojek Listrik'),
  ('OJEK_KEUANGAN','Keuangan Ojek Listrik'),
  ('OJEK_PENGEMUDI','Pengemudi Ojek Listrik')
ON CONFLICT(code) DO NOTHING;

INSERT INTO public.app_role_permissions(role_id,permission_id)
SELECT r.id,p.id FROM public.app_roles r CROSS JOIN public.app_permissions p
WHERE p.module_code='ojek' AND (
  r.code='SUPER_ADMIN' OR
  (r.code='OJEK_PENGELOLA' AND p.code<>'ojek.driver.use') OR
  (r.code='OJEK_PETUGAS' AND p.code='ojek.operations.manage') OR
  (r.code='OJEK_KEUANGAN' AND p.code='ojek.finance.manage') OR
  (r.code='OJEK_PENGEMUDI' AND p.code='ojek.driver.use')
)
ON CONFLICT DO NOTHING;

COMMIT;
