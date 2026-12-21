// ===== SUPABASE EDGE FUNCTION: pbm-crypto15-spotfill =====
// 2026-12-21 Research only. Pulls Coinbase 1-minute candles (public) into crypto15_spot1m for flat-line / burst studies.
// Body: { coin: "BTC", days: 7 }. Paced requests (Coinbase public limit). Cron-token only.
import { createClient } from "npm:@supabase/supabase-js@2";
const json = (b: unknown, s = 200) => new Response(JSON.stringify(b), { status: s, headers: { "Content-Type": "application/json" } });
const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));

Deno.serve(async (req) => {
  const sb = createClient(Deno.env.get("SUPABASE_URL")!, Deno.env.get("SUPABASE_SERVICE_ROLE_KEY")!);
  const { data: cfg } = await sb.from("private_config").select("value").eq("key", "cron_token").single();
  if (!cfg?.value || req.headers.get("x-pbm-cron") !== cfg.value) return json({ ok: false, error: "not allowed" }, 401);
  const body = await req.json().catch(() => ({}));
  const coin = String(body.coin ?? "BTC"), days = Number(body.days ?? 7);
  const end = Math.floor(Date.now() / 60000) * 60000;
  let start = end - days * 86400e3, rows = 0, errors = 0;
  while (start < end) {
    const stop = Math.min(start + 300 * 60000, end);
    const url = `https://api.exchange.coinbase.com/products/${coin}-USD/candles?granularity=60&start=${new Date(start).toISOString()}&end=${new Date(stop).toISOString()}`;
    let data: any = null;
    for (let i = 0; i < 5 && !data; i++) {
      const r = await fetch(url, { headers: { "User-Agent": "pbm-research", Accept: "application/json" } });
      if (r.status === 429) { await sleep(800 * (i + 1)); continue; }
      if (r.ok) data = await r.json(); else { errors++; break; }
    }
    if (Array.isArray(data) && data.length) {
      const up = data.map((c: number[]) => ({ coin, t: new Date(c[0] * 1000).toISOString(), low: c[1], high: c[2], open: c[3], close: c[4], volume: c[5] }));
      const { error } = await sb.from("crypto15_spot1m").upsert(up, { onConflict: "coin,t" });
      if (error) errors++; else rows += up.length;
    }
    start = stop;
    await sleep(250);
  }
  return json({ ok: true, coin, rows, errors });
});
