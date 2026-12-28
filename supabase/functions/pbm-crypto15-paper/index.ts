// ===== SUPABASE EDGE FUNCTION: pbm-crypto15-paper =====
// 2026-12-21 PAPER TEST ONLY - never places orders (public Kalshi data, no keys used).
// Runs at minute 5 of every 15-min window (cron :05/:20/:35/:50). For BTC/ETH/SOL/XRP it reads the window's 1-minute Kalshi
// candles, and logs a pretend $10 trade when:
//   PEAK rule (the one we're testing): UP price peaked in minutes 3-4 above 50c and has since dropped >= 15c  -> buy DOWN now
//   PEAK_REV: same signal as PEAK but buys UP ("Peak Rule Reversed", added 12-23)
//   PEAK_WIDE: same as PEAK but peak in minutes 2-4 and a 12c drop (more trades, thinner edge)
//   DIP rule (control, expected to lose):  UP price bottomed in minutes 2-4 below 50c and bounced >= 10c       -> buy UP now (was 3-4 / 15c until 12-21 12:05)
//   LONGSHOT (mode "longshot", every minute): first minute a side's ask is <= 4c with 1-13 min left -> buy it (logged at all hours,
//            us_day = weekday window opening 8:15a-4:15p ET; backtest: daytime ~break-even to positive, nights/weekends lose)
//            Since 2026-12-21 12:13 ET long shots are logged ONLY on weekday daytime windows (us_day).
// 2026-12-28: peak rules retired; long shots skip US market holidays.
// Stakes: PEAK/DIP pretend $10, LONGSHOT pretend $2 (from 2026-12-21 10:56 ET, earlier long shots restated at $2).
// Entry = live ask at that moment + Kalshi fee (0.07*C*p*(1-p), rounded up once per order). Later runs settle finished windows.
import { createClient } from "npm:@supabase/supabase-js@2";

const K = "https://api.elections.kalshi.com/trade-api/v2";
const SERIES: Record<string, string> = { BTC: "KXBTC15M", ETH: "KXETH15M", SOL: "KXSOL15M", XRP: "KXXRP15M" };
const json = (b: unknown, s = 200) => new Response(JSON.stringify(b), { status: s, headers: { "Content-Type": "application/json" } });
const num = (v: unknown) => (v == null || v === "" ? null : Number.isFinite(Number(v)) ? Number(v) : null);
const dollars = (d: unknown, c: unknown) => (num(d) != null ? Number(d) : num(c) != null ? Number(c) / 100 : null);
const fee = (p: number) => 0.07 * p * (1 - p);   // per contract, unrounded; the order total is rounded up to the cent
const r4 = (x: number) => Math.round(x * 1e4) / 1e4;
// US stock-market holidays (ET dates). Long shots skip these days: crypto trades like a quiet weekend (12-28: Christmas Day UP long shots 0 for 37).
const MARKET_HOLIDAYS = new Set(["2026-12-25", "2027-01-01", "2027-01-18", "2027-02-15", "2027-03-26", "2027-05-31", "2027-06-18", "2027-07-05", "2027-09-06", "2027-11-25", "2027-12-24"]);
const etDate = (d: Date) => d.toLocaleDateString("en-CA", { timeZone: "America/New_York" });
async function get(url: string) {
  const r = await fetch(url, { headers: { Accept: "application/json", "User-Agent": "pbm-crypto15-paper" } });
  if (!r.ok) throw new Error(`${r.status} ${url.slice(0, 100)}`);
  return await r.json();
}

async function settle(sb: any) {
  const { data: open } = await sb.from("crypto15_paper").select("*").is("result", null)
    .lt("close_time", new Date(Date.now() - 90e3).toISOString()).limit(40);
  for (const t of open ?? []) {
    const m = (await get(`${K}/markets/${t.ticker}`).catch(() => null))?.market;
    const res = String(m?.result ?? "").toLowerCase();
    if (!["yes", "no"].includes(res)) continue;
    const won = (t.side === "UP") === (res === "yes");
    const stake = Number(t.stake ?? (String(t.rule).startsWith("LONGSHOT") ? 2 : 10));   // long shots $2, peak/dip $10
    const contracts = Math.floor(stake / (Number(t.price) + Number(t.fee)));
    const feeTotal = Math.ceil(contracts * Number(t.fee) * 100) / 100;
    const pnl = r4(contracts * ((won ? 1 : 0) - Number(t.price)) - feeTotal);
    await sb.from("crypto15_paper").update({ result: won ? "won" : "lost", contracts, pnl_10: pnl, settled_at: new Date().toISOString() }).eq("id", t.id);
  }
}

Deno.serve(async (req) => {
  const sb = createClient(Deno.env.get("SUPABASE_URL")!, Deno.env.get("SUPABASE_SERVICE_ROLE_KEY")!);
  const { data: cfg } = await sb.from("private_config").select("value").eq("key", "cron_token").single();
  if (!cfg?.value || req.headers.get("x-pbm-cron") !== cfg.value) return json({ ok: false, error: "not allowed" }, 401);
  const body = await req.json().catch(() => ({}));
  const out: any = {};
  await settle(sb).catch((e) => (out.settle_error = String(e)));
  if (body.settle_only) return json({ ok: true, out });
  if (body.mode === "longshot") {
    for (const coin of Object.keys(SERIES)) {
      try {
        const mk = (await get(`${K}/markets?series_ticker=${SERIES[coin]}&status=open&limit=10`)).markets ?? [];
        const m = mk.filter((x: any) => new Date(x.close_time).getTime() > Date.now()).sort((a: any, b: any) => +new Date(a.close_time) - +new Date(b.close_time))[0];
        if (!m) continue;
        const left = (new Date(m.close_time).getTime() - Date.now()) / 60e3;
        if (left < 1 || left > 13) { out[coin] = `skip (${left.toFixed(1)} min left)`; continue; }
        const upAsk = dollars(m.yes_ask_dollars, m.yes_ask), downAsk = dollars(m.no_ask_dollars, m.no_ask);
        const o = new Date(new Date(m.open_time).toLocaleString("en-US", { timeZone: "America/New_York" }));
        const hm = o.getHours() * 60 + o.getMinutes();
        const usDay = o.getDay() >= 1 && o.getDay() <= 5 && hm >= 8 * 60 + 15 && hm <= 16 * 60 + 15;
        // 12-21 12:13 ET: long shots only on weekday daytime windows (nights/weekends lost money in the backtest)
        if (!usDay) { out[coin] = "skip (long shots: weekday 8:15a-4:30p ET only)"; continue; }
        // 12-28: no long shots on US market holidays
        if (MARKET_HOLIDAYS.has(etDate(new Date(m.open_time)))) { out[coin] = "skip (market holiday)"; continue; }
        const rows: any[] = [];
        if (upAsk != null && upAsk > 0 && upAsk <= 0.04) rows.push({ rule: "LONGSHOT_UP", side: "UP", price: upAsk });
        if (downAsk != null && downAsk > 0 && downAsk <= 0.04) rows.push({ rule: "LONGSHOT_DOWN", side: "DOWN", price: downAsk });
        for (const r of rows)
          await sb.from("crypto15_paper").upsert({ ...r, coin, ticker: m.ticker, close_time: m.close_time, fee: fee(r.price), stake: 2,
            minutes_left: r4(left), us_day: usDay }, { onConflict: "ticker,rule", ignoreDuplicates: true });
        out[coin] = rows.length ? rows.map((r) => `${r.rule} @${r.price}`).join(", ") : "none";
      } catch (e) { out[coin] = String(e); }
    }
    return json({ ok: true, out });
  }
  await new Promise((r) => setTimeout(r, 8000));   // let minute 5's candle close
  for (const coin of Object.keys(SERIES)) {
    try {
      const mk = (await get(`${K}/markets?series_ticker=${SERIES[coin]}&status=open&limit=10`)).markets ?? [];
      const m = mk.filter((x: any) => new Date(x.close_time).getTime() > Date.now()).sort((a: any, b: any) => +new Date(a.close_time) - +new Date(b.close_time))[0];
      if (!m) { out[coin] = "no open market"; continue; }
      const openMs = new Date(m.open_time).getTime(), closeMs = new Date(m.close_time).getTime();
      const el = (Date.now() - openMs) / 60e3;
      if (el < 5 || el > 6.5) { out[coin] = `not minute 5 (${el.toFixed(1)})`; continue; }
      const cs = (await get(`${K}/series/${SERIES[coin]}/markets/${m.ticker}/candlesticks?start_ts=${Math.floor(openMs / 1000)}&end_ts=${Math.floor(Date.now() / 1000)}&period_interval=1`)).candlesticks ?? [];
      const mids: Record<number, number> = {};
      for (const c of cs) {
        const a = num(c.yes_ask?.close_dollars), b = num(c.yes_bid?.close_dollars);
        const e = Math.round((c.end_period_ts * 1000 - openMs) / 60e3);
        if (a != null && b != null && e >= 1 && e <= 5) mids[e] = (a + b) / 2;
      }
      const pts = Object.entries(mids).map(([e, v]) => ({ e: Number(e), v }));
      if (pts.length < 4) { out[coin] = "not enough candles"; continue; }
      const hi = pts.reduce((x, y) => (y.v > x.v || (y.v === x.v && y.e > x.e) ? y : x));
      const lo = pts.reduce((x, y) => (y.v < x.v || (y.v === x.v && y.e > x.e) ? y : x));
      const upAsk = dollars(m.yes_ask_dollars, m.yes_ask), downAsk = dollars(m.no_ask_dollars, m.no_ask);
      const upBid = dollars(m.yes_bid_dollars, m.yes_bid);
      if (upAsk == null || downAsk == null || upBid == null) { out[coin] = "no prices"; continue; }
      const midNow = (upAsk + upBid) / 2;
      // us_day tag for every rule (12-21 6:40 PM ET) so the scoreboard can split day vs night
      const oET = new Date(new Date(m.open_time).toLocaleString("en-US", { timeZone: "America/New_York" }));
      const hmET = oET.getHours() * 60 + oET.getMinutes();
      const usDayW = oET.getDay() >= 1 && oET.getDay() <= 5 && hmET >= 8 * 60 + 15 && hmET <= 16 * 60 + 15;
      const rows: any[] = [];
      // 12-28: PEAK, PEAK_REV and PEAK_WIDE retired after the 1-week review (all lost: -10.5%, -9.0%, -6.8%); history kept
      const RETIRED = true;
      if (!RETIRED && hi.e >= 3 && hi.e <= 4 && hi.v > 0.5 && hi.v - midNow >= 0.15 && downAsk >= 0.05 && downAsk <= 0.95)
        rows.push({ rule: "PEAK", side: "DOWN", price: downAsk });
      // PEAK_REV (added 12-23 11:55 PM ET, "Peak Rule Reversed"): same signal as PEAK, but buy UP instead of DOWN
      if (!RETIRED && hi.e >= 3 && hi.e <= 4 && hi.v > 0.5 && hi.v - midNow >= 0.15 && upAsk >= 0.05 && upAsk <= 0.95)
        rows.push({ rule: "PEAK_REV", side: "UP", price: upAsk });
      // PEAK_WIDE (added 12-21 12:05 ET): peak in minutes 2-4, 12c drop (backtest ~57/day, +2.4%)
      if (!RETIRED && hi.e >= 2 && hi.e <= 4 && hi.v > 0.5 && hi.v - midNow >= 0.12 && downAsk >= 0.05 && downAsk <= 0.95)
        rows.push({ rule: "PEAK_WIDE", side: "DOWN", price: downAsk });
      // DIP (control) widened 12-21 12:05 ET: low in minutes 2-4, 10c bounce (backtest still loses, ~61/day)
      if (lo.e >= 2 && lo.e <= 4 && lo.v < 0.5 && midNow - lo.v >= 0.10 && upAsk >= 0.05 && upAsk <= 0.95)
        rows.push({ rule: "DIP", side: "UP", price: upAsk });
      for (const r of rows)
        await sb.from("crypto15_paper").upsert({ ...r, coin, ticker: m.ticker, close_time: m.close_time, fee: fee(r.price), stake: 10, us_day: usDayW,
          peak: r4(hi.v), peak_min: hi.e, low: r4(lo.v), low_min: lo.e, mid_now: r4(midNow) }, { onConflict: "ticker,rule", ignoreDuplicates: true });
      out[coin] = rows.length ? rows.map((r) => `${r.rule} ${r.side} @${r.price}`).join(", ") : "no signal";
    } catch (e) { out[coin] = String(e); }
  }
  return json({ ok: true, out });
});

