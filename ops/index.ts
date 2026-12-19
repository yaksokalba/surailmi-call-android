// 헤이콜 운영자 통계 서버 — 업체(가게)별 AI 통화·음성 메시지·문자·예약·결제 사용량을 모아서 보여줌
// 운영자 = ops_admins 에 등록된 가게의 관리자 비밀번호로 로그인 (5회 틀리면 15분 잠금, 가게 코드와 비밀번호는 헤이콜과 동일)
// 통계는 ops_daily(일별·가게별 집계)에서 읽음 — 원본이 지워져도 남도록 열 때마다 ops_snapshot 으로 갱신
import { createClient } from "npm:@supabase/supabase-js@2";

const cors = {
  "Access-Control-Allow-Origin": "*",
  "Access-Control-Allow-Headers": "content-type, authorization, apikey, x-client-info",
  "Access-Control-Allow-Methods": "POST, OPTIONS",
};
const json = (o: unknown, s = 200) => new Response(JSON.stringify(o), { status: s, headers: { ...cors, "Content-Type": "application/json" } });
const enc = new TextEncoder();
const b64 = (u: Uint8Array) => { let s = ""; u.forEach((x) => (s += String.fromCharCode(x))); return btoa(s); };
const unb64 = (s: string) => Uint8Array.from(atob(s), (c) => c.charCodeAt(0));
function safeEq(a: string, b: string): boolean {
  if (a.length !== b.length) return false;
  let r = 0; for (let i = 0; i < a.length; i++) r |= a.charCodeAt(i) ^ b.charCodeAt(i); return r === 0;
}
async function verifyPw(pw: string, stored: string): Promise<boolean> {
  const p = stored.split("$");
  if (p.length !== 4 || p[0] !== "pbkdf2") return false;
  const iter = parseInt(p[1], 10); if (!(iter > 0)) return false;
  const key = await crypto.subtle.importKey("raw", enc.encode(pw), "PBKDF2", false, ["deriveBits"]);
  const bits = await crypto.subtle.deriveBits({ name: "PBKDF2", hash: "SHA-256", salt: unb64(p[2]), iterations: iter }, key, 256);
  return safeEq(b64(new Uint8Array(bits)), p[3]);
}

Deno.serve(async (req) => {
  if (req.method === "OPTIONS") return new Response("ok", { headers: cors });
  if (req.method !== "POST") return json({ error: "method" }, 405);
  let body: any; try { body = await req.json(); } catch { return json({ error: "bad_json" }, 400); }
  const sb = createClient(Deno.env.get("SUPABASE_URL")!, Deno.env.get("SUPABASE_SERVICE_ROLE_KEY")!, { auth: { persistSession: false } });

  const code = typeof body.code === "string" ? body.code.trim().slice(0, 40) : "";
  const pw = typeof body.pw === "string" ? body.pw : "";
  if (!code || !pw || pw.length > 200) return json({ error: "login" }, 401);
  const { data: shop } = await sb.from("shops").select("code,admin_hash,admin_code,admin_fails,admin_locked_until").eq("code", code).maybeSingle();
  const { data: opAdmin } = await sb.from("ops_admins").select("shop_code").eq("shop_code", code).maybeSingle();
  if (!shop || !opAdmin) return json({ error: "login" }, 401);
  if (shop.admin_locked_until && new Date(shop.admin_locked_until) > new Date()) return json({ error: "locked" }, 429);
  let ok = false;
  if (shop.admin_hash) ok = await verifyPw(pw, shop.admin_hash);
  else if (shop.admin_code) ok = safeEq(pw, shop.admin_code);
  if (!ok) {
    const fails = (shop.admin_fails ?? 0) + 1;
    await sb.from("shops").update(fails >= 5 ? { admin_fails: 0, admin_locked_until: new Date(Date.now() + 15 * 60000).toISOString() } : { admin_fails: fails }).eq("code", code);
    return json({ error: "login" }, 401);
  }
  if (shop.admin_fails) await sb.from("shops").update({ admin_fails: 0 }).eq("code", code);

  if (body.action !== "stats") return json({ error: "unknown_action" }, 400);
  const days = Math.max(1, Math.min(120, Math.round(Number(body.days)) || 30));
  await sb.rpc("ops_snapshot", { p_days: 35 });
  const since = new Date(Date.now() + 9 * 3600e3 - (days - 1) * 86400e3).toISOString().slice(0, 10);
  const { data: rows } = await sb.from("ops_daily").select("*").gte("day", since).order("day", { ascending: true }).limit(20000);
  const [{ data: shops }, { data: devs }, { data: toks }, { data: lastAll }] = await Promise.all([
    sb.from("shops").select("code,name,kind,created_at").limit(5000),
    sb.from("cc_devices").select("shop_code").limit(20000),
    sb.from("fcm_tokens").select("shop_code").limit(20000),
    sb.from("ops_daily").select("shop_code,day").order("day", { ascending: false }).limit(20000),
  ]);
  const count = (arr: any[] | null) => { const m: Record<string, number> = {}; (arr ?? []).forEach((x) => { m[x.shop_code] = (m[x.shop_code] ?? 0) + 1; }); return m; };
  const last: Record<string, string> = {}; (lastAll ?? []).forEach((x: any) => { if (!last[x.shop_code]) last[x.shop_code] = x.day; });
  const dn = count(devs), tn = count(toks);
  return json({
    ok: true, days, since, win_per_min: 20,
    shops: (shops ?? []).map((s: any) => ({ code: s.code, name: s.name, kind: s.kind, created_at: s.created_at, devices: dn[s.code] ?? 0, push_phones: tn[s.code] ?? 0, last_day: last[s.code] ?? null })),
    rows: rows ?? [],
  });
});
