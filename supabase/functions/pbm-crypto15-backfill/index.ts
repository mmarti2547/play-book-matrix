// ===== SUPABASE EDGE FUNCTION: pbm-crypto15-backfill =====
// 2026-12-21 Research only (no orders, public Kalshi data): pulls settled 15-minute crypto markets (BTC/ETH/SOL/XRP) and their
// 1-minute Kalshi candles (YES bid/ask open-high-low-close, volume), into crypto15_hist,
// so swing / reversal strategies can be backtested. Walks back from newest using a saved cursor per coin; stops at max_days.
// Each call works ~45 s. Cron only (x-pbm-cron).
import { createClient } from "npm:@supabase/supabase-js@2";

const json = (b: unknown, s = 200) => new Response(JSON.stringify(b), { status: s, headers: { "Content-Type": "application/json" } });
const K = "https://api.elections.kalshi.com/trade-api/v2";
const SERIES: Record<string, string> = { BTC: "KXBTC15M", ETH: "KXETH15M", SOL: "KXSOL15M", XRP: "KXXRP15M" };
const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));
async function get(url: string) {
  for (let i = 0; i < 4; i++) {
    const r = await fetch(url, { headers: { Accept: "application/json" } });
    if (r.status === 429) { await sleep(1000 * (i + 1)); continue; }
    if (!r.ok) throw new Error(`${r.status} ${url.slice(0, 120)}`);
    return await r.json();
  }
  throw new Error("rate limited");
}

// 1-minute candles (real tradable YES bid/ask): series = [[minutes_left_at_candle_end, ask_close, bid_close, ask_high, ask_low, bid_high, bid_low, volume], ...]
async function trades(series: string, ticker: string, openMs: number, closeMs: number) {
  const d = await get(`${K}/series/${series}/markets/${ticker}/candlesticks?start_ts=${Math.floor(openMs / 1000)}&end_ts=${Math.floor(closeMs / 1000)}&period_interval=1`);
  const n2 = (x: any) => (x == null ? null : Number(x));
  let vol = 0;
  const out = (d.candlesticks ?? []).map((c: any) => {
    const v = Number(c.volume_fp ?? c.volume ?? 0); vol += v;
    return [Math.round((closeMs / 1000 - c.end_period_ts) / 60), n2(c.yes_ask?.close_dollars), n2(c.yes_bid?.close_dollars),
      n2(c.yes_ask?.high_dollars), n2(c.yes_ask?.low_dollars), n2(c.yes_bid?.high_dollars), n2(c.yes_bid?.low_dollars), Math.round(v)];
  });
  return { series: out, n: out.length, vol };
}

Deno.serve(async (req) => {
  const sb = createClient(Deno.env.get("SUPABASE_URL")!, Deno.env.get("SUPABASE_SERVICE_ROLE_KEY")!);
  const { data: cfg } = await sb.from("private_config").select("value").eq("key", "cron_token").single();
  if (!cfg?.value || req.headers.get("x-pbm-cron") !== cfg.value) return json({ ok: false, error: "not allowed" }, 401);
  const body = await req.json().catch(() => ({}));
  const maxDays = Number(body.max_days ?? 21);
  const oldest = Date.now() - maxDays * 86400e3;
  const started = Date.now(); const out: any = {};
  for (const coin of Object.keys(SERIES).filter((c) => !body.coin || c === body.coin)) {
    const { data: pr } = await sb.from("crypto15_hist_progress").select("*").eq("coin", coin).maybeSingle();
    if (pr?.done) { out[coin] = "done"; continue; }
    let cursor = pr?.cursor ?? "", added = 0, done = false;
    while (Date.now() - started < 42000) {
      const d = await get(`${K}/markets?series_ticker=${SERIES[coin]}&status=settled&limit=20${cursor ? "&cursor=" + encodeURIComponent(cursor) : ""}`);
      const ms = d.markets ?? [];
      const tickers = ms.map((m: any) => m.ticker);
      const { data: have } = await sb.from("crypto15_hist").select("ticker").in("ticker", tickers);
      const haveSet = new Set((have ?? []).map((h: any) => h.ticker));
      for (const m of ms) {
        const close = new Date(m.close_time).getTime();
        if (close < oldest) { done = true; break; }
        if (haveSet.has(m.ticker) || !["yes", "no"].includes(m.result)) continue;
        const t = await trades(SERIES[coin], m.ticker, new Date(m.open_time).getTime(), close);
        await sb.from("crypto15_hist").upsert({ ticker: m.ticker, coin, open_time: m.open_time, close_time: m.close_time,
          strike: m.floor_strike ?? null, final_value: Number(m.expiration_value) || null, result: m.result,
          n_trades: t.n, volume: Math.round(t.vol), series: t.series });
        added++;
        if (Date.now() - started > 42000) break;
      }
      if (done || !d.cursor || !ms.length) { done = true; break; }
      if (Date.now() - started > 42000) break;   // keep cursor at this page; already-stored ones are skipped next time
      cursor = d.cursor;
    }
    await sb.from("crypto15_hist_progress").upsert({ coin, cursor, done, markets: (pr?.markets ?? 0) + added, updated_at: new Date().toISOString() });
    out[coin] = { added, done };
    if (Date.now() - started > 42000) break;
  }
  return json({ ok: true, out });
});
