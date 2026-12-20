-- ===== PSQL WINDOW =====
-- Top 6 SportsLine (CBS) NFL experts by their posted record (min 30 decided picks),
-- and their latest spread / moneyline (2way) / total pick per game, for the "Top 6 experts" panel on game cards.
create or replace view public.sportsline_top6 with (security_invoker = true) as
with latest as (
  select distinct on (expert_name) expert_name, streak_label
  from sportsline_expert_picks where streak_label ~ '^\d+-\d+.*NFL Picks'
  order by expert_name, captured_at desc
), rec as (
  select expert_name, streak_label,
    (regexp_match(streak_label,'^(\d+)-(\d+)'))[1]::int as w,
    (regexp_match(streak_label,'^(\d+)-(\d+)'))[2]::int as l
  from latest
)
select expert_name, streak_label, w, l, round(100.0*w/nullif(w+l,0),1) as win_pct,
  row_number() over (order by w::numeric/nullif(w+l,0) desc, w+l desc) as rank
from rec where w + l >= 30
order by rank limit 6;

create or replace view public.sportsline_top6_picks with (security_invoker = true) as
select distinct on (p.game_id, p.expert_name, p.market)
  p.game_id, p.expert_name, t.rank, t.win_pct, t.streak_label, p.market, p.label, p.odds, p.unit, p.captured_at
from sportsline_expert_picks p join sportsline_top6 t using (expert_name)
where p.market in ('spread','2way','total') and p.game_id is not null
order by p.game_id, p.expert_name, p.market, p.captured_at desc;

grant select on public.sportsline_top6, public.sportsline_top6_picks to authenticated;
