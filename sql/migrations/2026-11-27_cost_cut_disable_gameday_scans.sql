-- ===== PSQL WINDOW =====
-- 2026-11-27 cost cut: stop the game-day panel (12 outlets) + expert (10 core experts) AI agents.
-- They cost ~$284 in Nov 2026 and fed only the Experts page. Re-enable by setting active := true.
select cron.alter_job(job_id := jobid, active := false) from cron.job where jobname = 'pbm-gameday-scans';
