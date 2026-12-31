-- 2026-12-31 Research table: each settled 15-min crypto window's strike (price at open) and expiration value (price at close).
-- Filled by edge function pbm-crypto15-moves (public Kalshi data). Seeded from crypto15_hist.
create table if not exists crypto15_moves (ticker text primary key, coin text not null, open_time timestamptz, close_time timestamptz not null, strike numeric, final_value numeric, result text);
create index if not exists crypto15_moves_coin_close on crypto15_moves(coin, close_time);
alter table crypto15_moves enable row level security;
insert into crypto15_moves select ticker, coin, open_time, close_time, strike, final_value, result from crypto15_hist on conflict do nothing;
