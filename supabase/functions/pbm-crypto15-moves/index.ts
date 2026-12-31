// ===== SUPABASE EDGE FUNCTION: pbm-crypto15-moves =====
// 2026-12-31 Research only (public Kalshi data, no orders): stores each settled 15-min crypto window's
// strike (coin price at open) and expiration value (price at close) in crypto15_moves, so the paper
// panel can measure how much each coin has been moving (volatility filter tiles). Cron only (x-pbm-cron).
// Body: { days?: number } how far back to fill (default 1).
import { createClient } from "npm:@supabase/supabase-js@2";
const json = (b: unknown, s = 200) => new Response(JSON.stringify(b), { status: s, headers: { "Content-Type": "application/json" } });
const K = "https://api.elections.kalshi.com/trade-api/v2";
const SERIES: Record<string, string> = { BTC: "KXBTC15M", ETH: "KXETH15M", SOL: "KXSOL15M", XRP: "KXXRP15M" };
const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));
async function get(url: string) {
  for (let i = 0; i < 5; i++) {
    const r = await fetch(url, { headers: { Accept: "application/json" } });
    if (r.status === 429) { await sleep(1000 * (i + 1)); continue; }
    if (!r.ok) throw new Error(`${r.status}`);
    return await r.json();
  }
  throw new Error("rate limited");
}
Deno.serve(async (req) => {
  const sb = createClient(Deno.env.get("SUPABASE_URL")!, Deno.env.get("SUPABASE_SERVICE_ROLE_KEY")!);
  const { data: cfg } = await sb.from("private_config").select("value").eq("key", "cron_token").single();
  if (!cfg?.value || req.headers.get("x-pbm-cron") !== cfg.value) return json({ ok: false, error: "not allowed" }, 401);
  const body = await req.json().catch(() => ({}));
  const days = Math.min(Number(body.days ?? 1), 14);
  const minTs = Math.floor((Date.now() - days * 86400e3) / 1000);
  const out: Record<string, number> = {};
  for (const coin of Object.keys(SERIES)) {
    let cursor = "", n = 0;
    for (let page = 0; page < 30; page++) {
      const d = await get(`${K}/markets?series_ticker=${SERIES[coin]}&status=settled&min_close_ts=${minTs}&limit=1000${cursor ? "&cursor=" + encodeURIComponent(cursor) : ""}`);
      const rows = (d.markets ?? []).filter((m: any) => m.floor_strike != null && m.expiration_value != null && ["yes", "no"].includes(m.result))
        .map((m: any) => ({ ticker: m.ticker, coin, open_time: m.open_time, close_time: m.close_time, strike: Number(m.floor_strike), final_value: Number(m.expiration_value), result: m.result }));
      if (rows.length) { const { error } = await sb.from("crypto15_moves").upsert(rows); if (error) return json({ ok: false, error: error.message }, 500); n += rows.length; }
      if (!d.cursor || !(d.markets ?? []).length) break;
      cursor = d.cursor;
    }
    out[coin] = n;
  }
  return json({ ok: true, out });
});
