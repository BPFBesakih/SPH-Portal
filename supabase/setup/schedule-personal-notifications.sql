-- Run after migration, VAPID configuration and Edge release.
-- Provision Vault secrets personal_push_edge_url (full HTTPS attendance-form URL)
-- and personal_push_edge_key (server secret key) in the dashboard before scheduling.
BEGIN;
CREATE EXTENSION IF NOT EXISTS pg_net;
CREATE EXTENSION IF NOT EXISTS pg_cron;
DO $$ BEGIN
 IF (SELECT count(*) FROM vault.decrypted_secrets WHERE name IN ('personal_push_edge_url','personal_push_edge_key') AND length(decrypted_secret)>0)<>2 THEN
  RAISE EXCEPTION 'Configure both personal_push Vault secrets before scheduling'; END IF;
END $$;
SELECT cron.schedule('personal-notifications-dispatch','* * * * *',$job$
 SELECT net.http_post(url:=(SELECT decrypted_secret FROM vault.decrypted_secrets WHERE name='personal_push_edge_url'),
 headers:=jsonb_build_object('Content-Type','application/json','apikey',(SELECT decrypted_secret FROM vault.decrypted_secrets WHERE name='personal_push_edge_key')),
 body:='{"operation":"dispatch-notifications","body":{}}'::jsonb,timeout_milliseconds:=55000)
 WHERE EXISTS(SELECT 1 FROM portal.personal_push_queue WHERE due_at<=now())
$job$);
SELECT cron.schedule('personal-notifications-retention','20 19 * * *',$job$
 DELETE FROM portal.personal_notifications WHERE created_at<now()-interval '90 days'
$job$);
COMMIT;
