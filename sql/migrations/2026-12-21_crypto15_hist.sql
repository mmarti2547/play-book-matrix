-- ===== PSQL WINDOW =====
-- Research data for 15-min crypto backtests: settled markets + 1-minute Kalshi candles (filled by pbm-crypto15-backfill).
create table if not exists public.crypto15_hist (
  ticker text primary key, coin text not null, open_time timestamptz, close_time timestamptz,
  strike numeric, final_value numeric, result text, n_trades int, volume numeric,
  series jsonb,   -- [[minutes_left, ask_close, bid_close, ask_high, ask_low, bid_high, bid_low, volume], ...] (YES side)
  fetched_at timestamptz default now()
);
create table if not exists public.crypto15_hist_progress (coin text primary key, cursor text, done boolean default false, markets int default 0, updated_at timestamptz default now());
alter table public.crypto15_hist enable row level security;
alter table public.crypto15_hist_progress enable row level security;
select cron.schedule('pbm-crypto15-backfill', '* * * * *', $$select net.http_post(url := 'https://ljlzpysnikwbhspzlpmu.supabase.co/functions/v1/pbm-crypto15-backfill', body := '{"max_days":21}'::jsonb, headers := jsonb_build_object('Content-Type','application/json','x-pbm-cron',(select value from private_config where key='cron_token')), timeout_milliseconds := 60000)$$);
