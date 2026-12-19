// 카운터 '접속한 직원' 보조 함수: 마지막 접속 시각 조회(seen) + 직원 폰 내보내기(kick)
// - seen: 등록된 기기(dev 열쇠) 또는 관리자 비밀번호. kick: 관리자 비밀번호만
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
const b64url = (u: Uint8Array | string) => b64(typeof u === "string" ? enc.encode(u) : u).replace(/\+/g, "-").replace(/\//g, "_").replace(/=+$/, "");
function safeEq(a: string, b: string): boolean {
  if (a.length !== b.length) return false;
  let r = 0; for (let i = 0; i < a.length; i++) r |= a.charCodeAt(i) ^ b.charCodeAt(i); return r === 0;
}
async function sha256hex(s: string): Promise<string> {
  return Array.from(new Uint8Array(await crypto.subtle.digest("SHA-256", enc.encode(s)))).map((x) => x.toString(16).padStart(2, "0")).join("");
}
async function verifyPw(pw: string, stored: string): Promise<boolean> {
  const p = stored.split("$");
  if (p.length !== 4 || p[0] !== "pbkdf2") return false;
  const iter = parseInt(p[1], 10); if (!(iter > 0)) return false;
  const key = await crypto.subtle.importKey("raw", enc.encode(pw), "PBKDF2", false, ["deriveBits"]);
  const bits = await crypto.subtle.deriveBits({ name: "PBKDF2", hash: "SHA-256", salt: unb64(p[2]), iterations: iter }, key, 256);
  return safeEq(b64(new Uint8Array(bits)), p[3]);
}
// 5회 틀리면 15분 잠금 (헤이콜·콜센터와 같은 규칙)
async function checkAdmin(sb: any, shop: any, pw: unknown): Promise<"ok" | "bad" | "locked"> {
  if (shop.admin_locked_until && new Date(shop.admin_locked_until) > new Date()) return "locked";
  let ok = false;
  if (typeof pw === "string" && pw && pw.length <= 200) {
    if (shop.admin_hash) ok = await verifyPw(pw, shop.admin_hash);
    else if (shop.admin_code) ok = safeEq(pw, shop.admin_code);
  }
  if (ok) { if (shop.admin_fails) await sb.from("shops").update({ admin_fails: 0 }).eq("code", shop.code); return "ok"; }
  const fails = (shop.admin_fails ?? 0) + 1;
  await sb.from("shops").update(fails >= 5 ? { admin_fails: 0, admin_locked_until: new Date(Date.now() + 15 * 60000).toISOString() } : { admin_fails: fails }).eq("code", shop.code);
  return "bad";
}
async function fcmAccessToken(sa: any): Promise<string> {
  const now = Math.floor(Date.now() / 1000);
  const head = b64url(JSON.stringify({ alg: "RS256", typ: "JWT" }));
  const claim = b64url(JSON.stringify({ iss: sa.client_email, scope: "https://www.googleapis.com/auth/firebase.messaging", aud: "https://oauth2.googleapis.com/token", iat: now, exp: now + 3600 }));
  const pem = String(sa.private_key).replace(/-----BEGIN PRIVATE KEY-----|-----END PRIVATE KEY-----|\s/g, "");
  const key = await crypto.subtle.importKey("pkcs8", unb64(pem), { name: "RSASSA-PKCS1-v1_5", hash: "SHA-256" }, false, ["sign"]);
  const sig = new Uint8Array(await crypto.subtle.sign("RSASSA-PKCS1-v1_5", key, enc.encode(`${head}.${claim}`)));
  const r = await fetch("https://oauth2.googleapis.com/token", { method: "POST", headers: { "Content-Type": "application/x-www-form-urlencoded" },
    body: `grant_type=${encodeURIComponent("urn:ietf:params:oauth:grant-type:jwt-bearer")}&assertion=${head}.${claim}.${b64url(sig)}` });
  const j = await r.json();
  if (!j.access_token) throw new Error("fcm_auth");
  return j.access_token;
}

Deno.serve(async (req: Request) => {
  if (req.method === "OPTIONS") return new Response("ok", { headers: cors });
  if (req.method !== "POST") return json({ error: "method" }, 405);
  let body: any;
  try { body = await req.json(); } catch { return json({ error: "bad json" }, 400); }
  const action = typeof body.action === "string" ? body.action : "";
  const code = typeof body.code === "string" ? body.code.trim().toLowerCase().slice(0, 40) : "";
  if (!code || (action !== "seen" && action !== "kick")) return json({ error: "forbidden" }, 403);
  const sb = createClient(Deno.env.get("SUPABASE_URL")!, Deno.env.get("SUPABASE_SERVICE_ROLE_KEY")!);
  const { data: shop } = await sb.from("shops").select("code,admin_code,admin_hash,admin_fails,admin_locked_until").eq("code", code).maybeSingle();
  if (!shop) return json({ error: "forbidden" }, 403);

  let ok = false;   // seen: 등록된 기기면 비밀번호 없이
  if (action === "seen" && typeof body.dev === "string" && body.dev.length >= 32) {
    const { data: dv } = await sb.from("cc_devices").select("id").eq("shop_code", code).eq("token_hash", await sha256hex(body.dev.slice(0, 80))).maybeSingle();
    ok = !!dv;
  }
  if (!ok) {
    if (!body.admin) return json({ error: "admin" }, 403);
    const ck = await checkAdmin(sb, shop, body.admin);
    if (ck === "locked") return json({ error: "locked" }, 429);
    if (ck !== "ok") return json({ error: "admin" }, 403);
  }

  if (action === "seen") {   // 이름별 마지막으로 앱을 연 시각 (알림은 등록된 폰 전부에 가므로, 오래 안 연 폰도 목록에 보이게)
    const { data } = await sb.from("fcm_tokens").select("name,updated_at").eq("shop_code", code);
    const last: Record<string, string> = {};
    for (const r of data ?? []) { const n = String(r.name ?? "").trim(); if (n && (!last[n] || String(r.updated_at) > last[n])) last[n] = String(r.updated_at ?? ""); }
    return json({ ok: true, seen: last });
  }

  // kick: 같은 이름으로 등록된 폰 전부에 '내보냄' 신호 → 서버 명단에서 삭제 → 카운터·웹 직원에 신호
  const name = typeof body.name === "string" ? body.name.trim().slice(0, 12) : "";
  if (!name) return json({ error: "bad" }, 400);
  const { data: ft } = await sb.from("fcm_tokens").select("token").eq("shop_code", code).eq("name", name);
  const toks = (ft ?? []).map((r: any) => r.token as string);
  let pushed = 0;
  try {
    const raw = Deno.env.get("FCM_SERVICE_ACCOUNT"), sa = raw ? JSON.parse(raw) : null;
    if (sa && toks.length) {
      const at = await fcmAccessToken(sa);
      await Promise.all(toks.map(async (t) => {
        try {
          const r = await fetch(`https://fcm.googleapis.com/v1/projects/${sa.project_id}/messages:send`, { method: "POST",
            headers: { "Content-Type": "application/json", Authorization: `Bearer ${at}` },
            body: JSON.stringify({ message: { token: t, android: { priority: "HIGH", ttl: "300s" }, data: { type: "kick", id: "kick" } } }) });
          if (r.ok) pushed++; await r.text();
        } catch { /* */ }
      }));
    }
  } catch (e) { console.error("kick_fcm", String((e as any)?.message ?? e).slice(0, 200)); }
  await sb.from("fcm_tokens").delete().eq("shop_code", code).eq("name", name);
  await sb.from("push_subscriptions").delete().eq("shop_code", code).eq("name", name);
  await sb.from("cc_roles").delete().eq("shop_code", code).eq("name", name);
  await sb.from("cc_phone_lang").delete().eq("shop_code", code).eq("name", name);
  try {
    const k = Deno.env.get("SUPABASE_SERVICE_ROLE_KEY")!;
    const r = await fetch(`${Deno.env.get("SUPABASE_URL")}/realtime/v1/api/broadcast`, { method: "POST",
      headers: { "Content-Type": "application/json", apikey: k, Authorization: `Bearer ${k}` },
      body: JSON.stringify({ messages: [{ topic: `call:${code}`, event: "kick", payload: { name }, private: false }] }) });
    await r.text();
  } catch { /* */ }
  return json({ ok: true, removed: toks.length, pushed });
});
