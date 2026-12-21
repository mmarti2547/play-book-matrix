// ===== SUPABASE EDGE FUNCTION: pbm-crypto15-engine =====
// 2026-12-21 Automatic small-stakes engine for Kalshi's 15-minute crypto Up/Down markets (BTC, ETH, SOL, XRP).
// OFF unless Michael switches it on (crypto15_settings.enabled). Cron every minute; each run makes 4 passes ~14 s apart.
// Each pass, per coin with an open window:
//   chance UP = Phi( ln(spot / target) / (1-min volatility x sqrt(minutes left)) )   (spot + volatility from Coinbase 1-min candles)
//   only in the last entry_window_sec (default 4 min) and with at least min_seconds_left (30 s) to go,
//   buy the side whose chance beats Kalshi's ask by min_edge (6 pts) AFTER Kalshi's fee, price between min_price and max_price,
//   one trade per coin per window, per_trade dollars max ($10), immediate-or-cancel at the ask (never chases).
// Daily stop: if today's (ET) settled P/L plus money still riding is down daily_stop ($100) or more, it stops until tomorrow.
// Every pass is logged to crypto15_snapshots; trades and their results to crypto15_trades. Cron only (x-pbm-cron).
import { createClient } from "npm:@supabase/supabase-js@2";

const json = (b: unknown, status = 200) => new Response(JSON.stringify(b), { status, headers: { "Content-Type": "application/json" } });
const ENV = (Deno.env.get("KALSHI_ENV") ?? "prod").toLowerCase();
const BASE = ENV === "demo" ? "https://external-api.demo.kalshi.co" : "https://api.elections.kalshi.com";
const PREFIX = "/trade-api/v2";
const SERIES: Record<string, string> = { BTC: "KXBTC15M", ETH: "KXETH15M", SOL: "KXSOL15M", XRP: "KXXRP15M" };

function pemBytes(pem: string) {
  const b64 = pem.replace(/-----[^-]+-----/g, "").replace(/\\n/g, "").replace(/\s+/g, "");
  return Uint8Array.from(atob(b64), (c) => c.charCodeAt(0));
}
function derLen(n: number) { if (n < 0x80) return [n]; const o: number[] = []; while (n > 0) { o.unshift(n & 0xff); n >>= 8; } return [0x80 | o.length, ...o]; }
function pkcs1ToPkcs8(p1: Uint8Array) {
  const algo = [0x30, 0x0d, 0x06, 0x09, 0x2a, 0x86, 0x48, 0x86, 0xf7, 0x0d, 0x01, 0x01, 0x01, 0x05, 0x00];
  const body = [0x02, 0x01, 0x00, ...algo, 0x04, ...derLen(p1.length)];
  const total = body.length + p1.length;
  const out = new Uint8Array(1 + derLen(total).length + total);
  out.set([0x30, ...derLen(total), ...body]); out.set(p1, out.length - p1.length); return out;
}
let signer: ((m: Uint8Array) => Promise<ArrayBuffer>) | null = null;
async function getSigner() {
  if (signer) return signer;
  const pem = Deno.env.get("KALSHI_PRIVATE_KEY")!;
  const raw = pemBytes(pem);
  const der = pem.includes("BEGIN RSA PRIVATE KEY") ? pkcs1ToPkcs8(raw) : raw;
  try {
    const k = await crypto.subtle.importKey("pkcs8", der, { name: "RSA-PSS", hash: "SHA-256" }, false, ["sign"]);
    signer = (m) => crypto.subtle.sign({ name: "RSA-PSS", saltLength: 32 }, k, m);
  } catch {
    const k = await crypto.subtle.importKey("pkcs8", der, { name: "Ed25519" }, false, ["sign"]);
    signer = (m) => crypto.subtle.sign({ name: "Ed25519" }, k, m);
  }
  return signer;
}
async function kalshi(method: string, path: string, body?: unknown) {
  const sign = await getSigner();
  const ts = Date.now().toString();
  const full = PREFIX + path;
  const sig = await sign(new TextEncoder().encode(ts + method + full.split("?")[0]));
  const r = await fetch(BASE + full, {
    method,
    headers: {
      "KALSHI-ACCESS-KEY": Deno.env.get("KALSHI_API_KEY_ID")!, "KALSHI-ACCESS-TIMESTAMP": ts,
      "KALSHI-ACCESS-SIGNATURE": btoa(String.fromCharCode(...new Uint8Array(sig))), "Content-Type": "application/json",
    },
    body: body ? JSON.stringify(body) : undefined,
  });
  const t = await r.text();
  let d: any = null; try { d = JSON.parse(t); } catch { d = { raw: t.slice(0, 300) }; }
  return { ok: r.ok, status: r.status, data: d };
}
async function getJson(url: string) {
  const r = await fetch(url, { headers: { Accept: "application/json", "User-Agent": "pbm-crypto15" } });
  if (!r.ok) throw new Error(`${new URL(url).host} ${r.status}`);
  return await r.json();
}
const num = (v: unknown) => (v == null || v === "" ? null : Number.isFinite(Number(v)) ? Number(v) : null);
const dollars = (d: unknown, c: unknown) => (num(d) != null ? Number(d) : num(c) != null ? Number(c) / 100 : null);
const r4 = (x: number) => Math.round(x * 1e4) / 1e4;
function erf(x: number) {
  const s = Math.sign(x); x = Math.abs(x);
  const t = 1 / (1 + 0.3275911 * x);
  return s * (1 - (((((1.061405429 * t - 1.453152027) * t) + 1.421413741) * t - 0.284496736) * t + 0.254829592) * t * Math.exp(-x * x));
}
const Phi = (z: number) => 0.5 * (1 + erf(z / Math.SQRT2));
const fee = (p: number) => Math.ceil(0.07 * p * (1 - p) * 100) / 100;   // Kalshi taker fee per contract, rounded up
const etDay = (d: Date) => d.toLocaleDateString("en-CA", { timeZone: "America/New_York" });

// spot + 1-minute volatility (std of log returns over the last 30 minutes)
async function market(coin: string) {
  const c = await getJson(`https://api.exchange.coinbase.com/products/${coin}-USD/candles?granularity=60`);
  const closes = (c as any[]).slice(0, 31).map((x) => Number(x[4])).reverse();
  const rets: number[] = [];
  for (let i = 1; i < closes.length; i++) if (closes[i] > 0 && closes[i - 1] > 0) rets.push(Math.log(closes[i] / closes[i - 1]));
  const mean = rets.reduce((a, b) => a + b, 0) / Math.max(1, rets.length);
  const sigma = Math.sqrt(rets.reduce((a, b) => a + (b - mean) ** 2, 0) / Math.max(1, rets.length - 1));
  const t = await getJson(`https://api.exchange.coinbase.com/products/${coin}-USD/ticker`).catch(() => null);
  const spot = num((t as any)?.price) ?? closes[closes.length - 1];
  return { spot, sigma: Math.max(sigma, 0.0002) };
}

async function settle(sb: any) {
  const { data: open } = await sb.from("crypto15_trades").select("*").is("result", null).not("order_id", "is", null)
    .lt("placed_at", new Date(Date.now() - 60e3).toISOString()).limit(40);
  for (const t of open ?? []) {
    const m = await kalshi("GET", `/markets/${t.ticker}`);
    const mk = m.data?.market;
    const res = String(mk?.result ?? "").toLowerCase();
    if (!["yes", "no"].includes(res)) continue;
    const fill = Number(t.fill_count ?? 0);
    const won = fill > 0 && ((t.side === "yes" && res === "yes") || (t.side === "no" && res === "no"));
    const cost = fill * Number(t.limit_price) + (t.fee_est ?? 0);
    const payout = won ? fill : 0;
    await sb.from("crypto15_trades").update({ result: fill > 0 ? (won ? "won" : "lost") : "unfilled", payout, pnl: r4(payout - cost), settled_at: new Date().toISOString() }).eq("id", t.id);
  }
}

async function pass(sb: any, s: any, out: any[]) {
  const now = Date.now();
  // daily stop: settled P/L today + money still riding
  const dayStart = new Date(`${etDay(new Date())}T00:00:00-05:00`).toISOString();
  const { data: today } = await sb.from("crypto15_trades").select("pnl,cost,result,fill_count").gte("placed_at", dayStart);
  const settledPnl = (today ?? []).reduce((a: number, t: any) => a + (t.pnl != null ? Number(t.pnl) : 0), 0);
  const riding = (today ?? []).filter((t: any) => t.result == null && Number(t.fill_count ?? 0) > 0).reduce((a: number, t: any) => a + Number(t.cost ?? 0), 0);
  if (settledPnl - riding <= -Number(s.daily_stop)) {
    await sb.from("crypto15_settings").update({ paused_reason: `daily stop hit: ${settledPnl.toFixed(2)} settled, ${riding.toFixed(2)} riding` }).eq("id", 1);
    out.push({ stopped: "daily stop", settledPnl, riding });
    return;
  }
  for (const coin of s.coins as string[]) {
    const series = SERIES[coin]; if (!series) continue;
    try {
      const mk = await kalshi("GET", `/markets?series_ticker=${series}&status=open&limit=10`);
      const m = (mk.data?.markets ?? []).filter((x: any) => new Date(x.close_time).getTime() > now)
        .sort((a: any, b: any) => new Date(a.close_time).getTime() - new Date(b.close_time).getTime())[0];
      if (!m) { out.push({ coin, skip: "no open window" }); continue; }
      const secLeft = Math.round((new Date(m.close_time).getTime() - now) / 1000);
      const target = num(m.floor_strike);
      const upAsk = dollars(m.yes_ask_dollars, m.yes_ask), downAsk = dollars(m.no_ask_dollars, m.no_ask);
      if (target == null || secLeft > Number(s.entry_window_sec) || secLeft < Number(s.min_seconds_left)) {
        out.push({ coin, skip: target == null ? "no target yet" : `outside entry window (${secLeft}s left)` }); continue;
      }
      const { spot, sigma } = await market(coin);
      const minLeft = Math.max(0.25, secLeft / 60);
      const pUp = Phi(Math.log(spot / target) / (sigma * Math.sqrt(minLeft)));
      const cands = [
        { side: "yes", p: pUp, ask: upAsk },
        { side: "no", p: 1 - pUp, ask: downAsk },
      ].filter((c) => c.ask != null && c.ask >= Number(s.min_price) && c.ask <= Number(s.max_price))
        .map((c) => ({ ...c, edge: c.p - (c.ask as number) - fee(c.ask as number) }))
        .sort((a, b) => b.edge - a.edge);
      const best = cands[0];
      let decision = best ? `best ${best.side === "yes" ? "UP" : "DOWN"} edge ${(best.edge * 100).toFixed(1)} pts` : "no price in range";
      const go = best && best.edge >= Number(s.min_edge);
      if (go) {
        const { data: dup } = await sb.from("crypto15_trades").select("id").eq("ticker", m.ticker).maybeSingle();
        if (dup) { decision += " - already traded this window"; }
        else {
          const ask = best.ask as number;
          const count = Math.floor(Number(s.per_trade) / (ask + fee(ask)));
          if (count < 1) decision += " - stake too small";
          else {
            // Kalshi V2 quotes from the YES side: buy YES = bid at p, buy NO = ask (sell YES) at 1 - p
            const yesPrice = best.side === "yes" ? ask : 1 - ask;
            const body = { ticker: m.ticker, side: best.side === "yes" ? "bid" : "ask", count: count.toFixed(2),
              price: (Math.round(yesPrice * 100) / 100).toFixed(2), time_in_force: "immediate_or_cancel",
              self_trade_prevention_type: "taker_at_cross", client_order_id: crypto.randomUUID() };
            const r = await kalshi("POST", "/portfolio/events/orders", body);
            const d = r.data?.order ?? r.data ?? {};
            let fill = Number(d.fill_count_fp ?? d.fill_count ?? 0);
            if (r.ok && !(fill > 0) && d.order_id) {
              const g = await kalshi("GET", `/portfolio/orders/${d.order_id}`);
              fill = Number(g.data?.order?.fill_count_fp ?? g.data?.order?.fill_count ?? 0);
            }
            const err = r.ok ? null : JSON.stringify(r.data).slice(0, 300);
            await sb.from("crypto15_trades").insert({
              coin, ticker: m.ticker, side: best.side, limit_price: ask, contracts: count, cost: r4(fill * ask + fill * fee(ask)),
              fee_est: r4(fill * fee(ask)), model_prob: r4(best.p), ask, spot, target, seconds_left: secLeft,
              order_id: d.order_id ?? null, status: r.ok ? (fill > 0 ? "filled" : "not filled") : "error", fill_count: fill, error: err,
              result: r.ok && fill > 0 ? null : (r.ok ? "unfilled" : "error"),
            });
            decision += r.ok ? ` - BOUGHT ${fill}/${count} @ ${Math.round(ask * 100)}c` : ` - ORDER ERROR ${r.status}`;
            if (!r.ok && /location_attestation/i.test(err ?? "")) {
              await sb.from("crypto15_settings").update({ paused_reason: "Kalshi location check expired - verify in the Kalshi app" }).eq("id", 1);
            }
            if (!r.ok && /insufficient_shard_balance/i.test(err ?? "")) {
              await sb.from("crypto15_settings").update({ paused_reason: "Kalshi: no balance on the exchange shard these crypto markets trade on - funds need moving in Kalshi" }).eq("id", 1);
            }
          }
        }
      }
      await sb.from("crypto15_snapshots").insert({ coin, ticker: m.ticker, seconds_left: secLeft, spot, target, sigma_min: r4(sigma * 1e4) / 1e4,
        model_up: r4(pUp), up_ask: upAsk, down_ask: downAsk, decision });
      out.push({ coin, secLeft, pUp: r4(pUp), upAsk, downAsk, decision });
    } catch (e) {
      out.push({ coin, error: String(e instanceof Error ? e.message : e) });
    }
  }
}

Deno.serve(async (req) => {
  try {
    const sb = createClient(Deno.env.get("SUPABASE_URL")!, Deno.env.get("SUPABASE_SERVICE_ROLE_KEY")!);
    const { data: cfg } = await sb.from("private_config").select("value").eq("key", "cron_token").single();
    if (!cfg?.value || req.headers.get("x-pbm-cron") !== cfg.value) return json({ ok: false, error: "not allowed" }, 401);
    await settle(sb);
    const { data: s } = await sb.from("crypto15_settings").select("*").eq("id", 1).single();
    if (!s?.enabled) return json({ ok: true, skipped: "engine is off" });
    // a pause (daily stop / location / shard) holds until the next ET day or until Michael clears it
    if (s.paused_reason) {
      const sameDay = etDay(new Date(s.updated_at)) === etDay(new Date());
      if (sameDay || !/daily stop/.test(s.paused_reason)) return json({ ok: true, paused: s.paused_reason });
      await sb.from("crypto15_settings").update({ paused_reason: null }).eq("id", 1);
    }
    const out: any[] = [];
    for (let i = 0; i < 4; i++) {
      if (i) await new Promise((r) => setTimeout(r, 14000));
      const { data: s2 } = await sb.from("crypto15_settings").select("*").eq("id", 1).single();
      if (!s2?.enabled || s2.paused_reason) break;
      await pass(sb, s2, out);
    }
    // keep the snapshot log to 3 days
    await sb.from("crypto15_snapshots").delete().lt("at", new Date(Date.now() - 3 * 86400e3).toISOString());
    return json({ ok: true, passes: out });
  } catch (e) {
    return json({ ok: false, error: String(e instanceof Error ? e.message : e) }, 500);
  }
});
