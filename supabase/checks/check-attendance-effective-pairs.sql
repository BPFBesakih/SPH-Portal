-- Jalankan di SQL Editor sebelum dan sesudah migrasi 20261129040000.
-- Hasil hanya berisi status skema dan jumlah ketidaksesuaian, tanpa data pegawai.
BEGIN ISOLATION LEVEL REPEATABLE READ READ ONLY;

WITH relations AS (
 SELECT to_regclass('portal.attendance_events') AS events,
        to_regclass('portal.attendance_corrections') AS corrections,
        to_regclass('portal.attendance_current_pairs') AS pairs
), checks AS (
 SELECT events IS NOT NULL AND corrections IS NOT NULL AS base_ready,
        pairs IS NOT NULL AS pairs_exists,
        EXISTS (SELECT 1 FROM pg_index
          WHERE indexrelid=to_regclass('portal.attendance_events_one_pair')
            AND indrelid=events AND indisunique AND indisvalid) AS legacy_index,
        EXISTS (SELECT 1 FROM pg_index
          WHERE indexrelid=to_regclass('portal.attendance_events_pair_lookup')
            AND indrelid=events AND indisvalid) AS lookup_index,
        EXISTS (SELECT 1 FROM pg_index
          WHERE indexrelid=to_regclass('portal.attendance_corrections_active_void')
            AND indrelid=corrections AND indisvalid) AS active_void_index,
        EXISTS (SELECT 1 FROM pg_class WHERE oid=pairs AND relrowsecurity) AS pairs_rls,
        pairs IS NOT NULL AND NOT EXISTS (SELECT 1 FROM (VALUES ('anon'), ('authenticated'), ('service_role')) AS roles(role_name)
          WHERE has_table_privilege(role_name, pairs, 'SELECT,INSERT,UPDATE,DELETE,TRUNCATE,REFERENCES,TRIGGER')) AS pairs_private,
        EXISTS (SELECT 1 FROM pg_trigger
          WHERE tgrelid=events AND tgname='attendance_claim_pair' AND tgenabled IN ('O','A')) AS claim_trigger,
        EXISTS (SELECT 1 FROM pg_trigger
          WHERE tgrelid=corrections AND tgname='attendance_update_pair' AND tgenabled IN ('O','A')) AS update_trigger,
        -- SQL ini diparsing hanya ketika semua tabel tersedia. Bentuk EXCEPT dua arah
        -- menangkap pasangan yang hilang maupun pasangan tersimpan yang sudah disisihkan.
        CASE WHEN pairs IS NOT NULL AND events IS NOT NULL AND corrections IS NOT NULL THEN
          (xpath('/row/mismatch_count/text()', query_to_xml($sql$
            WITH expected AS (
             SELECT e.pair_event_id AS in_event_id,e.id AS out_event_id
             FROM portal.attendance_events e
             WHERE e.pair_event_id IS NOT NULL AND NOT EXISTS (
              SELECT 1 FROM portal.attendance_corrections c
              WHERE c.void_event_id=e.id AND c.revoked_at IS NULL)
            ), actual AS (SELECT in_event_id,out_event_id FROM portal.attendance_current_pairs)
            SELECT count(*) AS mismatch_count FROM (
             (SELECT * FROM expected EXCEPT SELECT * FROM actual)
             UNION ALL
             (SELECT * FROM actual EXCEPT SELECT * FROM expected)
            ) AS differences
          $sql$,false,true,'')))[1]::text::bigint
        END AS pair_mismatches
 FROM relations
)
SELECT CASE
        WHEN base_ready AND legacy_index AND NOT pairs_exists
          AND NOT claim_trigger AND NOT update_trigger AND NOT active_void_index AND NOT lookup_index
          THEN 'SIAP_MIGRASI'
        WHEN base_ready AND NOT legacy_index AND pairs_exists AND pairs_rls AND pairs_private
          AND claim_trigger AND update_trigger AND active_void_index AND pair_mismatches=0
          THEN 'TERPASANG'
        ELSE 'PERLU_DIPERIKSA'
       END AS status,
       base_ready, legacy_index, pairs_exists, pairs_rls, pairs_private,
       active_void_index, lookup_index, claim_trigger, update_trigger, pair_mismatches
FROM checks;

ROLLBACK;
