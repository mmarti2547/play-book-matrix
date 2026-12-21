// ===== SUPABASE EDGE FUNCTION: pbm-crypto15-ticks =====
// 2026-12-21 Research only. Walks Coinbase public trades backwards (newest -> older) for one coin and stores a
// second-by-second price series in crypto15_spot1s (last price, high, low, trade count, size per second).
// Body: { coin: "XRP", hours: 48 }. Resumes from crypto15_ticks_progress. ~45 s of work per call. Cron-token only.
import { createClient } from "npm:@supabase/supabase-js@2";
const json = (b: unknown, s = 200) => new Response(JSON.stringify(b), { status: s, headers: { "Content-Type": "application/json" } });
const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));

Deno.serve(async (req) => {
  const sb = createClient(Deno.env.get("SUPABASE_URL")!, Deno.env.get("SUPABASE_SERVICE_ROLE_KEY")!);
  const { data: cfg } = await sb.from("private_config").select("value").eq("key", "cron_token").single();
  if (!cfg?.value || req.headers.get("x-pbm-cron") !== cfg.value) return json({ ok: false, error: "not allowed" }, 401);
  const body = await req.json().catch(() => ({}));
  const coin = String(body.coin ?? "XRP"), hours = Number(body.hours ?? 48);
  const { data: pr } = await sb.from("crypto15_ticks_progress").select("*").eq("coin", coin).maybeSingle();
  if (pr?.done) return json({ ok: true, coin, done: true });
  const started = Date.now();
  const stopAt = pr?.stop_at ? new Date(pr.stop_at).getTime() : Date.now() - hours * 3600e3;
  let after: string | null = pr?.cursor ?? null, pages = 0, done = false, oldest: number | null = null;
  const secs = new Map<number, { t: number; price: number; hi: number; lo: number; n: number; size: number }>();
  while (Date.now() - started < 45000) {
    const url = `https://api.exchange.coinbase.com/products/${coin}-USD/trades?limit=1000${after ? `&after=${after}` : ""}`;
    const r = await fetch(url, { headers: { "User-Agent": "pbm-research", Accept: "application/json" } });
    if (r.status === 429) { await sleep(1000); continue; }
    if (!r.ok) break;
    const trades = await r.json();
    if (!Array.isArray(trades) || !trades.length) { done = true; break; }
    pages++;
    after = r.headers.get("cb-after") ?? String(trades[trades.length - 1].trade_id);
    for (const tr of trades) {
      const ms = new Date(tr.time).getTime(), s = Math.floor(ms / 1000), p = Number(tr.price), z = Number(tr.size);
      oldest = oldest == null ? ms : Math.min(oldest, ms);
      const cur = secs.get(s);
      // trades arrive newest first: the first one seen for a second is that second's last price
      if (!cur) secs.set(s, { t: s, price: p, hi: p, lo: p, n: 1, size: z });
      else { cur.hi = Math.max(cur.hi, p); cur.lo = Math.min(cur.lo, p); cur.n++; cur.size += z; }
    }
    if (oldest != null && oldest < stopAt) { done = true; break; }
    await sleep(170);
  }
  const rows = [...secs.values()].map((x) => ({ coin, t: new Date(x.t * 1000).toISOString(), price: x.price, hi: x.hi, lo: x.lo, n: x.n, size: x.size }));
  // a second split across two calls: merge by keeping more complete counts (upsert adds the older part's trades)
  for (let i = 0; i < rows.length; i += 2000) {
    const { error } = await sb.rpc("crypto15_ticks_merge", { p_rows: rows.slice(i, i + 2000) });
    if (error) return json({ ok: false, error: error.message });
  }
  await sb.from("crypto15_ticks_progress").upsert({ coin, cursor: after, done, stop_at: new Date(stopAt).toISOString(),
    oldest: oldest ? new Date(oldest).toISOString() : pr?.oldest ?? null, updated_at: new Date().toISOString() });
  return json({ ok: true, coin, pages, seconds: rows.length, oldest: oldest ? new Date(oldest).toISOString() : null, done });
});
