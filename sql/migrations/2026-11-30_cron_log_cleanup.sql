-- ===== PSQL WINDOW =====
-- 2026-11-30 Disk IO fix: cron.job_run_details had grown to 338k rows / 215 MB (never cleaned since Sep 25).
-- pbm_watchdog_health() scans it every 15 min, which used up the Disk IO budget.
-- One-time purge (kept last 2 days) + nightly cleanup at 3:17 AM ET.
delete from cron.job_run_details where start_time < now() - interval '2 days';
select cron.schedule('pbm-cron-log-cleanup', '17 8 * * *', $$delete from cron.job_run_details where start_time < now() - interval '2 days'$$);
