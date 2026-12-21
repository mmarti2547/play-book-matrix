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

function erf(x: number) {
  const s = Math.sign(x); x = Math.abs(x);
  const t = 1 / (1 + 0.3275911 * x);
  return s * (1 - (((((1.061405429 * t - 1.453152027) * t) + 1.421413741) * t - 0.284496736) * t + 0.254829592) * t * Math.exp(-x * x));
}
const Phi = (z: number) => 0.5 * (1 + erf(z / Math.SQRT2));
const fee = (p: number) => Math.ceil(0.07 * p * (1 - p) * 100) / 100;
type Cfg = { min_edge: number; entry_window_sec: number; min_seconds_left: number; min_price: number; max_price: number };
const DEFAULTS: Cfg = { min_edge: 0.06, entry_window_sec: 240, min_seconds_left: 30, min_price: 0.10, max_price: 0.85 };

// 1-minute volatility (std of log returns, last 30 min) - same as the auto engine
async function sigmaFor(coin: string) {
  const c = await getJson(`https://api.exchange.coinbase.com/products/${coin}-USD/candles?granularity=60`).catch(() => null);
  if (!Array.isArray(c)) return null;
  const closes = (c as any[]).slice(0, 31).map((x) => Number(x[4])).reverse();
  const rets: number[] = [];
  for (let i = 1; i < closes.length; i++) if (closes[i] > 0 && closes[i - 1] > 0) rets.push(Math.log(closes[i] / closes[i - 1]));
  if (rets.length < 5) return null;
  const mean = rets.reduce((a, b) => a + b, 0) / rets.length;
  return Math.max(0.0002, Math.sqrt(rets.reduce((a, b) => a + (b - mean) ** 2, 0) / (rets.length - 1)));
}

async function coinRow({ coin, series }: { coin: string; series: string }, cfg: Cfg) {
  const [mk, spotJ, sigma] = await Promise.all([
    getJson(`${KALSHI}/markets?series_ticker=${series}&status=open&limit=10`).catch((e) => ({ error: String(e) })),
    getJson(`https://api.coinbase.com/v2/prices/${coin}-USD/spot`).catch(() => null),
    sigmaFor(coin),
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
  const secLeft = Math.max(0, Math.round((close - now) / 1000));
  const upAsk = cents(m.yes_ask_dollars, m.yes_ask), downAsk = cents(m.no_ask_dollars, m.no_ask);
  // same decision rule as the auto engine
  let model_up: number | null = null, up_edge: number | null = null, down_edge: number | null = null;
  if (target != null && spot != null && sigma != null && target > 0) {
    model_up = Phi(Math.log(spot / target) / (sigma * Math.sqrt(Math.max(0.25, secLeft / 60))));
    if (upAsk != null) up_edge = model_up - upAsk - fee(upAsk);
    if (downAsk != null) down_edge = (1 - model_up) - downAsk - fee(downAsk);
  }
  const inRange = (p: number | null) => p != null && p >= cfg.min_price && p <= cfg.max_price;
  const opts = [
    { side: "UP", edge: up_edge, ask: upAsk },
    { side: "DOWN", edge: down_edge, ask: downAsk },
  ].filter((o) => o.edge != null && inRange(o.ask)).sort((a, b) => (b.edge as number) - (a.edge as number));
  const best = opts[0] ?? null;
  const inWindow = secLeft <= cfg.entry_window_sec && secLeft >= cfg.min_seconds_left;
  const signal = !inWindow ? (secLeft > cfg.entry_window_sec ? "WAIT" : "CLOSED")
    : best && (best.edge as number) >= cfg.min_edge ? `BUY ${best.side}` : "NO EDGE";
  return {
    model_up, up_edge, down_edge, signal,
    signal_side: best?.side ?? null, signal_edge: best?.edge ?? null, signal_price: best?.ask ?? null,
    buy_window_opens_in: Math.max(0, secLeft - cfg.entry_window_sec),
    buy_window_closes_in: Math.max(0, secLeft - cfg.min_seconds_left),
    min_edge: cfg.min_edge,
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
    // the owner's engine settings drive the signal (others / missing row -> defaults)
    const { data: st } = await sb.from("crypto15_settings").select("min_edge,entry_window_sec,min_seconds_left,min_price,max_price").eq("id", 1).maybeSingle();
    const cfg: Cfg = { ...DEFAULTS, ...Object.fromEntries(Object.entries(st ?? {}).filter(([, v]) => v != null).map(([k, v]) => [k, Number(v)])) };
    const rows = await Promise.all(COINS.map((c) => coinRow(c, cfg)));
    return json({ ok: true, at: new Date().toISOString(), coins: rows });
  } catch (e) {
    return json({ ok: false, error: String(e instanceof Error ? e.message : e) }, 500);
  }
});
