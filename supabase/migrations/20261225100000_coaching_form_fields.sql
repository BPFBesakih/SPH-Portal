-- Isian tambahan coaching menurut Peraturan Badan Pengelola No. 15 Tahun 2026.
-- Semua kolom boleh kosong: sesi yang sudah tercatat tidak diubah dan fungsi versi lama
-- tetap berjalan sampai versi baru dipasang. Kewajiban isi diperiksa di lib/coaching.mjs.
BEGIN;
ALTER TABLE portal.coaching_sessions
  ADD COLUMN session_type TEXT CHECK(session_type IS NULL OR session_type IN('BERKALA','INSIDENTAL')),
  ADD COLUMN coaching_basis TEXT CHECK(coaching_basis IS NULL OR length(coaching_basis) BETWEEN 5 AND 300),
  ADD COLUMN coaching_basis_other TEXT CHECK(coaching_basis_other IS NULL OR length(coaching_basis_other)<=200),
  ADD COLUMN duration_minutes INTEGER CHECK(duration_minutes IS NULL OR duration_minutes BETWEEN 1 AND 480),
  ADD COLUMN positive_notes TEXT CHECK(positive_notes IS NULL OR length(positive_notes)<=3000),
  ADD COLUMN next_monitoring_on TEXT;
ALTER TABLE portal.coaching_actions
  ADD COLUMN target_text TEXT CHECK(target_text IS NULL OR length(target_text)<=3000);
COMMENT ON COLUMN portal.coaching_sessions.coaching_basis IS 'Daftar JSON kode dasar coaching, urut menurut lib/coaching.mjs.';
COMMENT ON COLUMN portal.coaching_actions.target_text IS 'Target perbaikan yang terukur; PIC adalah responsible_employee_id.';
COMMIT;
