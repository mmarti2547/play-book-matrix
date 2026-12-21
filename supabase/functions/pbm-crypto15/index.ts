// ===== SUPABASE EDGE FUNCTION: pbm-crypto15 =====
// 2026-12-21 Read-only monitor for Kalshi's 15-minute crypto "Up or Down" markets (BTC, ETH, SOL, XRP).
// For each coin: the open window's start / end time, Kalshi's target (start) price, a live spot price
// (Coinbase, close to but not exactly CF Benchmarks' index that Kalshi settles on), whether it's trending
// up or down vs the target, and Kalshi's UP / DOWN prices. Never places orders. Signed-in app users only.
import { createClient } from "npm:@supabase/supabase-js@2";

const cors = { "Access-Control-Allow-Origin": "*", "Access-Control-Allow-Headers": "authorization, x-client-info, apikey, content-type" };
const json = (o: unknown, s = 200) => new Response(JSON.stringify(o), { status: s, headers: { ...cors, "Content-Type": "application/json" } });
const KALSHI = "https://api.elections.kalshi.com/trade-api/v2";
const COINS = [
  { coin: "BTC", series: "KXBTC15M" },
  { coin: "ETH", series: "KXETH15M" },
  { coin: "SOL", series: "KXSOL15M" },
  { coin: "XRP", series: "KXXRP15M" },
];
const num = (v: unknown) => (v == null || v === "" ? null : Number.isFinite(Number(v)) ? Number(v) : null);
const cents = (d: unknown, c: unknown) => (num(d) != null ? Number(d) : num(c) != null ? Number(c) / 100 : null);

async function getJson(url: string) {
  const r = await fetch(url, { headers: { Accept: "application/json" } });
  if (!r.ok) throw new Error(`${new URL(url).host} ${r.status}`);
  return await r.json();
}

async function coinRow({ coin, series }: { coin: string; series: string }) {
  const [mk, spotJ] = await Promise.all([
    getJson(`${KALSHI}/markets?series_ticker=${series}&status=open&limit=10`).catch((e) => ({ error: String(e) })),
    getJson(`https://api.coinbase.com/v2/prices/${coin}-USD/spot`).catch(() => null),
  ]);
  const spot = num(spotJ?.data?.amount);
  const now = Date.now();
  const markets = ((mk as any).markets ?? [])
    .filter((m: any) => new Date(m.close_time).getTime() > now)
    .sort((a: any, b: any) => new Date(a.close_time).getTime() - new Date(b.close_time).getTime());
  const m = markets[0];
  if (!m) return { coin, series, spot, error: (mk as any).error ?? "no open 15-minute market right now" };
  const target = num(m.floor_strike) ?? num(String(m.yes_sub_title ?? "").replace(/[^0-9.]/g, ""));
  const diff = target != null && spot != null ? spot - target : null;
  const open = new Date(m.open_time).getTime(), close = new Date(m.close_time).getTime();
  return {
    coin, series, ticker: m.ticker, title: m.title,
    open_time: m.open_time, close_time: m.close_time,
    seconds_left: Math.max(0, Math.round((close - now) / 1000)),
    started: now >= open,
    target, spot,
    diff, diff_pct: diff != null && target ? (diff / target) * 100 : null,
    trend: diff == null ? null : diff > 0 ? "UP" : diff < 0 ? "DOWN" : "FLAT",
    up_bid: cents(m.yes_bid_dollars, m.yes_bid), up_ask: cents(m.yes_ask_dollars, m.yes_ask),
    down_bid: cents(m.no_bid_dollars, m.no_bid), down_ask: cents(m.no_ask_dollars, m.no_ask),
    volume: num(m.volume_fp ?? m.volume),
    kalshi_url: `https://kalshi.com/markets/${series.toLowerCase()}`,
  };
}

Deno.serve(async (req) => {
  if (req.method === "OPTIONS") return new Response("ok", { headers: cors });
  // signed-in users only (verify_jwt is on; also confirm the token belongs to a real user)
  const auth = req.headers.get("Authorization") ?? "";
  const sb = createClient(Deno.env.get("SUPABASE_URL")!, Deno.env.get("SUPABASE_ANON_KEY")!, { global: { headers: { Authorization: auth } } });
  const { data: u } = await sb.auth.getUser();
  if (!u?.user) return json({ ok: false, error: "sign in required" }, 401);
  try {
    const rows = await Promise.all(COINS.map(coinRow));
    return json({ ok: true, at: new Date().toISOString(), coins: rows });
  } catch (e) {
    return json({ ok: false, error: String(e instanceof Error ? e.message : e) }, 500);
  }
});
