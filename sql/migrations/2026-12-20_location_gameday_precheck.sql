-- ===== PSQL WINDOW =====
-- Game-day morning Kalshi location pre-check (9:47 AM ET Thu/Sat/Sun/Mon).
-- Calls pbm-location-check with {"precheck":true}: one 1c IOC test order; emails Michael at once if
-- Kalshi's location check has expired, and opens a check cycle so the "verified" email follows.
select cron.schedule('pbm-location-gameday-precheck', '47 14 * * 0,1,4,6', $$select net.http_post(url := 'https://ljlzpysnikwbhspzlpmu.supabase.co/functions/v1/pbm-location-check', body := '{"precheck":true}'::jsonb, headers := jsonb_build_object('Content-Type','application/json','x-pbm-cron',(select value from private_config where key='cron_token')), timeout_milliseconds := 60000)$$);
