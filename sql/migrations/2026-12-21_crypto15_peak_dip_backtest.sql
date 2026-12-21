-- ===== PSQL WINDOW =====
-- Research only: early peak/dip backtest on crypto15_hist (21 days, 4 coins). Download cron 'pbm-crypto15-backfill' unscheduled when done.
-- Rule tested: price peaked (or bottomed) in minutes 3-5, moved back >= X cents, buy the reversal side at the real Kalshi price at minute D (5/6/7); Kalshi fee included.
-- Result 2026-12-21: dip->buy UP loses everywhere (-7% to -12%); peak->buy DOWN at minute 5 with a 15c drop = +3.1% on 468 trades (within luck range).
select cron.unschedule('pbm-crypto15-backfill');
create table crypto15_bt_dec as
with p as (
  select h.ticker, h.coin, h.close_time, h.result='yes' up, 15-(e->>0)::int el,
    (e->>1)::numeric ask, (e->>2)::numeric bid, ((e->>1)::numeric+(e->>2)::numeric)/2 mid
  from crypto15_hist h, jsonb_array_elements(h.series) e where (e->>1) is not null and (e->>2) is not null and (e->>0)::int between 1 and 14)
select x.ticker, x.coin, x.close_time, x.up, x.el D, x.ask, x.bid, x.mid,
    min(q.mid) lo, (array_agg(q.el order by q.mid asc, q.el desc))[1] lo_el,
    max(q.mid) hi, (array_agg(q.el order by q.mid desc, q.el desc))[1] hi_el
from p x join p q on q.ticker=x.ticker and q.el<=x.el
where x.el between 5 and 7 group by 1,2,3,4,5,6,7,8;
alter table crypto15_bt_dec enable row level security;
