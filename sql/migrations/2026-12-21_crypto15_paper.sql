-- ===== PSQL WINDOW =====
-- Paper test (no orders): pbm-crypto15-paper logs pretend $10 trades for the PEAK rule (and the DIP rule as a control) at minute 5 of each window.
create table if not exists public.crypto15_paper (
  id bigserial primary key, created_at timestamptz default now(), coin text, ticker text, close_time timestamptz,
  rule text, side text, price numeric, fee numeric, peak numeric, peak_min int, low numeric, low_min int, mid_now numeric,
  result text, contracts int, pnl_10 numeric, settled_at timestamptz, unique (ticker, rule));
alter table public.crypto15_paper enable row level security;
create policy crypto15_paper_owner_read on public.crypto15_paper for select to authenticated
  using (exists (select 1 from app_members am where am.user_id = auth.uid() and am.role = 'owner'));
select cron.schedule('pbm-crypto15-paper', '5,20,35,50 * * * *', $$select net.http_post(url := 'https://ljlzpysnikwbhspzlpmu.supabase.co/functions/v1/pbm-crypto15-paper', body := '{}'::jsonb, headers := jsonb_build_object('Content-Type','application/json','x-pbm-cron',(select value from private_config where key='cron_token')), timeout_milliseconds := 60000)$$);

-- Long-shot paper test (every minute; logs first <=4c price per side per window, tagged us_day)
alter table public.crypto15_paper add column if not exists us_day boolean, add column if not exists minutes_left numeric;
select cron.schedule('pbm-crypto15-paper-longshot', '* * * * *', $$select net.http_post(url := 'https://ljlzpysnikwbhspzlpmu.supabase.co/functions/v1/pbm-crypto15-paper', body := '{"mode":"longshot"}'::jsonb, headers := jsonb_build_object('Content-Type','application/json','x-pbm-cron',(select value from private_config where key='cron_token')), timeout_milliseconds := 30000)$$);
