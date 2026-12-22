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

-- 2026-12-21 10:56 ET: long shots switched to pretend $2 stakes (peak/dip stay $10); earlier long-shot rows restated at $2.
alter table public.crypto15_paper add column if not exists stake numeric;
update public.crypto15_paper set stake = case when rule like 'LONGSHOT%' then 2 else 10 end where stake is null;
update public.crypto15_paper set contracts = floor(stake/(price+fee)) where result is not null;
update public.crypto15_paper set pnl_10 = round(contracts*((result='won')::int - price) - ceil(contracts*fee*100)/100, 4) where result is not null;

-- 2026-12-21 6:40 PM ET: every paper row tagged day/night (us_day) for the day-vs-night scoreboard split
update crypto15_paper set us_day = (extract(dow from ((close_time - interval '15 minutes') at time zone 'America/New_York')) between 1 and 5
  and to_char((close_time - interval '15 minutes') at time zone 'America/New_York','HH24:MI') between '08:15' and '16:15')
where us_day is null;

-- 2026-12-22 11:30 ET: comparison flag for a filtered long-shot set (no XRP, price 2-4c)
alter table public.crypto15_paper add column if not exists ls_filtered boolean generated always as (rule in ('LONGSHOT_UP','LONGSHOT_DOWN') and coin <> 'XRP' and price >= 0.02) stored;
