-- ===== PSQL WINDOW =====
-- Measured in-game hit rate of Jamie legs by leg type (tiger = catch/yardage unders) and price bucket, last 75 days.
-- pbm-jamie v26 shows chance = Kalshi price + this bucket's bias (buckets with 200+ graded legs; else price - 1 pt).
create or replace view public.jamie_calibration as
select (side='no' and stat in ('rec','rec_yds','rush_yds','rr_yds')) as tiger,
  least(9, floor(price*10))::int as bucket,
  count(*) as n, round(avg(price),4) as avg_price,
  round(avg(case when result in ('win','won','hit') then 1.0 else 0 end),4) as hit_rate,
  round(avg(case when result in ('win','won','hit') then 1.0 else 0 end) - avg(price),4) as bias
from jamie_leg_results
where result is not null and game_state='in' and logged_at > now() - interval '75 days'
group by 1,2;
