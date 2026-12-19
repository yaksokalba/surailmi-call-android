// 헤이콜 운영자 통계 서버 — 업체(가게)별 AI 통화·음성 메시지·문자·예약·결제 사용량을 모아서 보여줌
// 회사(운영자) 전용 아이디·비밀번호로 로그인 (ops_company, 5회 틀리면 15분 잠금). 처음 설정·재설정은 한 번만 쓰는 가입코드(ops_invite)로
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

async function hashPw(pw: string): Promise<string> {
  const salt = crypto.getRandomValues(new Uint8Array(16)), iter = 150000;
  const key = await crypto.subtle.importKey("raw", enc.encode(pw), "PBKDF2", false, ["deriveBits"]);
  const bits = await crypto.subtle.deriveBits({ name: "PBKDF2", hash: "SHA-256", salt, iterations: iter }, key, 256);
  return `pbkdf2$${iter}$${b64(salt)}$${b64(new Uint8Array(bits))}`;
}


// ---------------------------------------------------------------- 인증 앱(TOTP, RFC 6238) · 비밀값 암호화 · 세션
const B32 = "ABCDEFGHIJKLMNOPQRSTUVWXYZ234567";
function b32enc(u: Uint8Array): string { let bits = 0, v = 0, o = ""; for (const x of u) { v = (v << 8) | x; bits += 8; while (bits >= 5) { o += B32[(v >>> (bits - 5)) & 31]; bits -= 5; } } if (bits > 0) o += B32[(v << (5 - bits)) & 31]; return o; }
function b32dec(s: string): Uint8Array { let bits = 0, v = 0; const o: number[] = []; for (const c of s.toUpperCase().replace(/=+$/, "")) { const i = B32.indexOf(c); if (i < 0) continue; v = (v << 5) | i; bits += 5; if (bits >= 8) { o.push((v >>> (bits - 8)) & 255); bits -= 8; } } return new Uint8Array(o); }
async function totpAt(secretB32: string, step: number): Promise<string> {
  const key = await crypto.subtle.importKey("raw", b32dec(secretB32), { name: "HMAC", hash: "SHA-1" }, false, ["sign"]);
  const buf = new ArrayBuffer(8); const dv = new DataView(buf); dv.setUint32(0, Math.floor(step / 2 ** 32)); dv.setUint32(4, step >>> 0);
  const h = new Uint8Array(await crypto.subtle.sign("HMAC", key, buf)); const off = h[19] & 15;
  const n = ((h[off] & 0x7f) << 24) | (h[off + 1] << 16) | (h[off + 2] << 8) | h[off + 3];
  return String(n % 1000000).padStart(6, "0");
}
// 코드가 맞으면 맞은 시간 단계를 돌려줌 (앞뒤 30초 허용, 이미 쓴 단계는 거절 = 같은 코드 재사용 방지)
async function totpCheck(secretB32: string, code: string, lastStep: number): Promise<number> {
  if (!/^\d{6}$/.test(code)) return 0;
  const now = Math.floor(Date.now() / 30000);
  for (const d of [0, -1, 1]) { const st = now + d; if (st > lastStep && safeEq(await totpAt(secretB32, st), code)) return st; }
  return 0;
}
let aes: CryptoKey | null = null;
async function aesKey(): Promise<CryptoKey> {
  if (aes) return aes;
  const raw = await crypto.subtle.digest("SHA-256", enc.encode((Deno.env.get("SUPABASE_SERVICE_ROLE_KEY") ?? "") + "|heycall-ops-totp-v1"));
  aes = await crypto.subtle.importKey("raw", raw, "AES-GCM", false, ["encrypt", "decrypt"]); return aes;
}
async function seal(s: string): Promise<string> { const iv = crypto.getRandomValues(new Uint8Array(12)); const ct = new Uint8Array(await crypto.subtle.encrypt({ name: "AES-GCM", iv }, await aesKey(), enc.encode(s))); return b64(iv) + "." + b64(ct); }
async function open(s: string): Promise<string> { try { const [iv, ct] = s.split("."); return new TextDecoder().decode(await crypto.subtle.decrypt({ name: "AES-GCM", iv: unb64(iv) }, await aesKey(), unb64(ct))); } catch { return ""; } }
async function sha(s: string): Promise<string> { return Array.from(new Uint8Array(await crypto.subtle.digest("SHA-256", enc.encode(s)))).map((x) => x.toString(16).padStart(2, "0")).join(""); }
function newToken(): string { return b64(crypto.getRandomValues(new Uint8Array(32))).replace(/[+/=]/g, (c) => ({ "+": "-", "/": "_", "=": "" }[c] as string)); }

Deno.serve(async (req) => {
  if (req.method === "OPTIONS") return new Response("ok", { headers: cors });
  if (req.method !== "POST") return json({ error: "method" }, 405);
  let body: any; try { body = await req.json(); } catch { return json({ error: "bad_json" }, 400); }
  const sb = createClient(Deno.env.get("SUPABASE_URL")!, Deno.env.get("SUPABASE_SERVICE_ROLE_KEY")!, { auth: { persistSession: false } });

  const str = (x: unknown, n: number) => (typeof x === "string" ? x.trim().slice(0, n) : "");
  // ---- 처음 설정·비밀번호 재설정: 한 번만 쓰는 가입코드(ops_invite, 24시간, 5번 틀리면 폐기)로 회사 아이디·비밀번호를 정함
  if (body.action === "setup") {
    const inv = str(body.invite, 60).toLowerCase();
    const id = str(body.id, 30).toLowerCase(), npw = typeof body.new_pw === "string" ? body.new_pw : "";
    if (!inv) return json({ error: "verify" }, 401);
    if (!/^[a-z0-9_.-]{3,30}$/.test(id)) return json({ error: "bad_id" }, 400);
    if (npw.length < 8 || npw.length > 100) return json({ error: "weak_pw" }, 400);
    const { data: row } = await sb.from("ops_invite").select("id,code_hash,expires_at,fails").eq("used", false).gt("expires_at", new Date().toISOString()).order("id", { ascending: false }).limit(1).maybeSingle();
    if (!row) return json({ error: "verify" }, 401);
    const h = await sha(inv);
    if (!safeEq(h, row.code_hash)) {
      const fails = (row.fails ?? 0) + 1;
      await sb.from("ops_invite").update(fails >= 5 ? { fails, used: true } : { fails }).eq("id", row.id);
      return json({ error: "verify" }, 401);
    }
    const { data: claimed } = await sb.from("ops_invite").update({ used: true }).eq("id", row.id).eq("used", false).select("id");
    if (!claimed || !claimed.length) return json({ error: "verify" }, 401);
    await sb.from("ops_company").delete().neq("id", id);   // 회사 계정은 하나만 둠
    await sb.from("ops_company").upsert({ id, pw_hash: await hashPw(npw), fails: 0, locked_until: null, totp_secret_enc: null, totp_enabled: false, totp_last_step: 0, updated_at: new Date().toISOString() });
    await sb.from("ops_sessions").delete().neq("token_hash", "");   // 새로 만들면 이전 로그인은 모두 끊음
    return json({ ok: true });
  }
  if (body.action === "has_account") {
    const { count } = await sb.from("ops_company").select("id", { count: "exact", head: true });
    return json({ ok: true, exists: (count ?? 0) > 0 });
  }

  const SESSION_H = 8, TICKET_MIN = 5;
  const lockOf = async (id: string) => { await sb.from("ops_company").update({ fails: 0, locked_until: new Date(Date.now() + 15 * 60000).toISOString() }).eq("id", id); };
  // ---- 1단계: 아이디·비밀번호 (5회 틀리면 15분 잠금) → 2단계용 임시 표(5분)
  if (body.action === "login") {
    const cid = str(body.id, 30).toLowerCase(), pw = typeof body.pw === "string" ? body.pw : "";
    if (!cid || !pw || pw.length > 200) return json({ error: "login" }, 401);
    const { data: co } = await sb.from("ops_company").select("id,pw_hash,fails,locked_until,totp_enabled").eq("id", cid).maybeSingle();
    if (!co) { await verifyPw(pw, "pbkdf2$150000$AAAAAAAAAAAAAAAAAAAAAA==$AAAA"); return json({ error: "login" }, 401); }   // 아이디 유무를 시간으로 알 수 없게
    if (co.locked_until && new Date(co.locked_until) > new Date()) return json({ error: "locked" }, 429);
    if (!(await verifyPw(pw, co.pw_hash))) {
      const fails = (co.fails ?? 0) + 1;
      if (fails >= 5) await lockOf(cid); else await sb.from("ops_company").update({ fails }).eq("id", cid);
      return json({ error: "login" }, 401);
    }
    const ticket = newToken();
    await sb.from("ops_sessions").delete().lt("expires_at", new Date().toISOString());
    await sb.from("ops_sessions").insert({ token_hash: await sha(ticket), kind: "ticket", company_id: cid, expires_at: new Date(Date.now() + TICKET_MIN * 60000).toISOString() });
    if (co.totp_enabled) return json({ ok: true, step: "code", ticket });
    const secret = b32enc(crypto.getRandomValues(new Uint8Array(20)));   // 처음 한 번: 인증 앱에 등록할 비밀값
    await sb.from("ops_company").update({ totp_secret_enc: await seal(secret), totp_last_step: 0 }).eq("id", cid);
    const uri = `otpauth://totp/${encodeURIComponent("헤이콜 본사:" + cid)}?secret=${secret}&issuer=${encodeURIComponent("헤이콜 본사")}&algorithm=SHA1&digits=6&period=30`;
    return json({ ok: true, step: "enroll", ticket, secret, uri });
  }
  // ---- 2단계: 인증 앱 6자리 숫자 → 로그인 표(8시간)
  if (body.action === "mfa") {
    const ticket = str(body.ticket, 80), code = str(body.code, 10);
    const { data: tk } = await sb.from("ops_sessions").select("token_hash,company_id,expires_at,fails").eq("token_hash", await sha(ticket)).eq("kind", "ticket").maybeSingle();
    if (!tk || new Date(tk.expires_at) < new Date()) return json({ error: "expired" }, 401);
    const { data: co } = await sb.from("ops_company").select("id,totp_secret_enc,totp_enabled,totp_last_step").eq("id", tk.company_id).maybeSingle();
    const secret = co?.totp_secret_enc ? await open(co.totp_secret_enc) : "";
    const step = secret ? await totpCheck(secret, code, Number(co!.totp_last_step ?? 0)) : 0;
    if (!step) {
      const fails = (tk.fails ?? 0) + 1;
      if (fails >= 5) { await sb.from("ops_sessions").delete().eq("token_hash", tk.token_hash); await lockOf(tk.company_id); return json({ error: "locked" }, 429); }
      await sb.from("ops_sessions").update({ fails }).eq("token_hash", tk.token_hash);
      return json({ error: "code" }, 401);
    }
    await sb.from("ops_company").update({ totp_enabled: true, totp_last_step: step, fails: 0 }).eq("id", tk.company_id);
    await sb.from("ops_sessions").delete().eq("token_hash", tk.token_hash);
    const token = newToken();
    await sb.from("ops_sessions").insert({ token_hash: await sha(token), kind: "session", company_id: tk.company_id, expires_at: new Date(Date.now() + SESSION_H * 3600e3).toISOString() });
    return json({ ok: true, token });
  }
  // ---- 이후 요청은 로그인 표로만 확인
  const tok = str(body.token, 80);
  const { data: ses } = tok ? await sb.from("ops_sessions").select("token_hash,expires_at").eq("token_hash", await sha(tok)).eq("kind", "session").maybeSingle() : { data: null };
  if (!ses || new Date(ses.expires_at) < new Date()) return json({ error: "login" }, 401);
  if (body.action === "logout") { await sb.from("ops_sessions").delete().eq("token_hash", ses.token_hash); return json({ ok: true }); }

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
  const { data: calls } = await sb.from("cc_calls").select("started_at,shop_code,line,seconds,result,lang,cost_won,needs_callback").order("started_at", { ascending: false }).limit(300);
  return json({
    ok: true, days, since, win_per_min: 20,
    shops: (shops ?? []).map((s: any) => ({ code: s.code, name: s.name, kind: s.kind, created_at: s.created_at, devices: dn[s.code] ?? 0, push_phones: tn[s.code] ?? 0, last_day: last[s.code] ?? null })),
    rows: rows ?? [],
    calls: calls ?? [],
  });
});
