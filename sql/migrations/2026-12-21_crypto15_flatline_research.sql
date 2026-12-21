-- ===== PSQL WINDOW =====
-- Research: "flat line then cliff/moon" study. Coinbase 1-min candles (7 days, 4 coins) and XRP second-by-second trades (48h).
-- Filled by edge functions pbm-crypto15-spotfill and pbm-crypto15-ticks. Result 2026-12-21: flat stretches are followed by
-- SMALLER moves, not bigger, at both minute and second level; big moves almost always come while price is already moving.
create table if not exists public.crypto15_spot1m (coin text, t timestamptz, low numeric, high numeric, open numeric, close numeric, volume numeric, primary key (coin, t));
create table if not exists public.crypto15_spot1s (coin text, t timestamptz, price numeric, hi numeric, lo numeric, n int, size numeric, primary key (coin, t));
create table if not exists public.crypto15_ticks_progress (coin text primary key, cursor text, done boolean default false, stop_at timestamptz, oldest timestamptz, updated_at timestamptz);
alter table public.crypto15_spot1m enable row level security;
alter table public.crypto15_spot1s enable row level security;
alter table public.crypto15_ticks_progress enable row level security;
create or replace function public.crypto15_ticks_merge(p_rows jsonb) returns void language sql security definer set search_path = public as $$
  insert into crypto15_spot1s (coin, t, price, hi, lo, n, size)
  select r->>'coin', (r->>'t')::timestamptz, (r->>'price')::numeric, (r->>'hi')::numeric, (r->>'lo')::numeric, (r->>'n')::int, (r->>'size')::numeric
  from jsonb_array_elements(p_rows) r
  on conflict (coin, t) do update set hi = greatest(crypto15_spot1s.hi, excluded.hi), lo = least(crypto15_spot1s.lo, excluded.lo),
    n = crypto15_spot1s.n + excluded.n, size = crypto15_spot1s.size + excluded.size;
$$;
revoke all on function public.crypto15_ticks_merge(jsonb) from public, anon, authenticated;
grant execute on function public.crypto15_ticks_merge(jsonb) to service_role;
