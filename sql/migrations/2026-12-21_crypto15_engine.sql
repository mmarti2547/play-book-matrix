-- ===== PSQL WINDOW =====
-- 15-minute crypto engine: settings (OFF by default), per-pass snapshots, trades. Owner-only reads/updates.
create table if not exists public.crypto15_settings (
  id int primary key default 1 check (id = 1),
  enabled boolean not null default false,
  per_trade numeric not null default 10,
  daily_stop numeric not null default 100,
  coins text[] not null default array['BTC','ETH','SOL','XRP'],
  min_edge numeric not null default 0.06,
  entry_window_sec int not null default 240,
  min_seconds_left int not null default 30,
  min_price numeric not null default 0.10,
  max_price numeric not null default 0.85,
  paused_reason text,
  updated_at timestamptz not null default now()
);
insert into public.crypto15_settings (id) values (1) on conflict do nothing;
create table if not exists public.crypto15_snapshots (
  id bigserial primary key, at timestamptz not null default now(), coin text, ticker text, seconds_left int,
  spot numeric, target numeric, sigma_min numeric, model_up numeric, up_ask numeric, down_ask numeric, decision text
);
create index if not exists crypto15_snapshots_at on public.crypto15_snapshots(at);
create table if not exists public.crypto15_trades (
  id bigserial primary key, placed_at timestamptz not null default now(), coin text not null, ticker text not null,
  side text not null, limit_price numeric, contracts numeric, cost numeric, fee_est numeric, model_prob numeric, ask numeric,
  spot numeric, target numeric, seconds_left int, order_id text, status text, fill_count numeric, error text,
  result text, payout numeric, pnl numeric, settled_at timestamptz,
  unique (ticker)
);
alter table public.crypto15_settings enable row level security;
alter table public.crypto15_snapshots enable row level security;
alter table public.crypto15_trades enable row level security;
create policy c15s_read on public.crypto15_settings for select to authenticated using (exists (select 1 from app_members m where m.user_id = auth.uid() and m.role = 'owner'));
create policy c15s_upd on public.crypto15_settings for update to authenticated using (exists (select 1 from app_members m where m.user_id = auth.uid() and m.role = 'owner'));
create policy c15t_read on public.crypto15_trades for select to authenticated using (exists (select 1 from app_members m where m.user_id = auth.uid() and m.role = 'owner'));
create policy c15n_read on public.crypto15_snapshots for select to authenticated using (exists (select 1 from app_members m where m.user_id = auth.uid() and m.role = 'owner'));
select cron.schedule('pbm-crypto15-engine', '* * * * *', $$select net.http_post(url := 'https://ljlzpysnikwbhspzlpmu.supabase.co/functions/v1/pbm-crypto15-engine', body := '{}'::jsonb, headers := jsonb_build_object('Content-Type','application/json','x-pbm-cron',(select value from private_config where key='cron_token')), timeout_milliseconds := 90000)$$);
-- settings changes need the owner signed in WITH the authenticator (aal2); hard ceilings $25/trade, $250/day
drop policy if exists c15s_upd on public.crypto15_settings;
create policy c15s_upd on public.crypto15_settings for update to authenticated
  using (exists (select 1 from app_members m where m.user_id = auth.uid() and m.role = 'owner') and coalesce(auth.jwt()->>'aal','') = 'aal2')
  with check (per_trade > 0 and per_trade <= 25 and daily_stop > 0 and daily_stop <= 250);
