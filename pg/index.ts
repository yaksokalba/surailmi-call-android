// 헤이콜 PG 연결 서버 — 가게가 이미 계약한 PG(결제대행사)에 붙어서 카드 결제·가상계좌·환불을 처리
// 지원: toss(토스페이먼츠 직접), portone_v2(포트원 V2: KG이니시스·NHN KCP·나이스·다날·KICC·스마트로·토스 등), portone_v1(포트원 V1·구 아임포트)
// 원칙
//  - 손님 화면·웹훅이 보낸 금액·상태는 믿지 않음. 항상 가게 키로 PG에 다시 조회해서 확인
//  - 같은 결제 완료 알림이 여러 번 와도 예약 확정은 한 번만, 같은 환불 요청이 여러 번 와도 환불은 한 번만
//  - 가게 PG 비밀키는 암호화해서 저장. 화면·응답·로그에 비밀키를 내보내지 않음
import { createClient } from "npm:@supabase/supabase-js@2";

const cors = {
  "Access-Control-Allow-Origin": "*",
  "Access-Control-Allow-Headers": "content-type, authorization, apikey, x-client-info, webhook-id, webhook-timestamp, webhook-signature",
  "Access-Control-Allow-Methods": "POST, OPTIONS",
};
const json = (o: unknown, s = 200) => new Response(JSON.stringify(o), { status: s, headers: { ...cors, "Content-Type": "application/json" } });
const enc = new TextEncoder(), dec = new TextDecoder();
const PROVIDERS = ["toss", "portone_v2", "portone_v1"];
const PAY_PAGE = Deno.env.get("PAY_PAGE_URL") ?? "https://yaksokalba.github.io/sura1me/pay/";
const str = (x: unknown, n: number) => (typeof x === "string" ? x.trim().slice(0, n) : "");
const int = (x: unknown, lo: number, hi: number, d: number) => {
  const n = typeof x === "number" ? Math.round(x) : parseInt(String(x ?? ""), 10);
  return Number.isFinite(n) && n >= lo && n <= hi ? n : d;
};
function b64(u: Uint8Array): string { let s = ""; u.forEach((x) => (s += String.fromCharCode(x))); return btoa(s); }
function unb64(s: string): Uint8Array { return Uint8Array.from(atob(s), (c) => c.charCodeAt(0)); }
function safeEq(a: string, b: string): boolean {
  if (a.length !== b.length) return false;
  let r = 0; for (let i = 0; i < a.length; i++) r |= a.charCodeAt(i) ^ b.charCodeAt(i); return r === 0;
}
const rid = (n = 20) => Array.from(crypto.getRandomValues(new Uint8Array(n)), (x) => "abcdefghijkmnpqrstuvwxyz23456789"[x % 32]).join("");

// ---------------------------------------------------------------- 비밀키 암호화 (AES-GCM, 서버 비밀값에서 만든 열쇠)
let aesKey: CryptoKey | null = null;
async function key(): Promise<CryptoKey> {
  if (aesKey) return aesKey;
  const base = Deno.env.get("PG_ENC_KEY") || Deno.env.get("SUPABASE_SERVICE_ROLE_KEY") || "";
  const raw = await crypto.subtle.digest("SHA-256", enc.encode(base + "|heycall-pg-keys-v1"));
  aesKey = await crypto.subtle.importKey("raw", raw, "AES-GCM", false, ["encrypt", "decrypt"]);
  return aesKey;
}
async function seal(s: string): Promise<string | null> {
  if (!s) return null;
  const iv = crypto.getRandomValues(new Uint8Array(12));
  const ct = new Uint8Array(await crypto.subtle.encrypt({ name: "AES-GCM", iv }, await key(), enc.encode(s)));
  return `v1:${b64(iv)}:${b64(ct)}`;
}
async function open(s: string | null): Promise<string> {
  if (!s) return "";
  const [v, iv, ct] = s.split(":");
  if (v !== "v1") return "";
  try { return dec.decode(await crypto.subtle.decrypt({ name: "AES-GCM", iv: unb64(iv) }, await key(), unb64(ct))); } catch { return ""; }
}
const mask = (s: string) => (s ? s.slice(0, 6) + "…" + s.slice(-2) : "");

// ---------------------------------------------------------------- 관리자 확인 (cc-api 와 같은 방식: 헤이콜 관리자 비밀번호)
async function verifyPw(pw: string, stored: string): Promise<boolean> {
  const p = stored.split("$");
  if (p.length !== 4 || p[0] !== "pbkdf2") return false;
  const iter = parseInt(p[1], 10); if (!(iter > 0)) return false;
  const k = await crypto.subtle.importKey("raw", enc.encode(pw), "PBKDF2", false, ["deriveBits"]);
  const bits = await crypto.subtle.deriveBits({ name: "PBKDF2", hash: "SHA-256", salt: unb64(p[2]), iterations: iter }, k, 256);
  return safeEq(b64(new Uint8Array(bits)), p[3]);
}
async function checkAdmin(sb: any, code: string, pw: unknown): Promise<"ok" | "bad" | "locked"> {
  const { data: shop } = await sb.from("shops").select("code,admin_code,admin_hash,admin_fails,admin_locked_until").eq("code", code).maybeSingle();
  if (!shop) return "bad";
  if (shop.admin_locked_until && new Date(shop.admin_locked_until) > new Date()) return "locked";
  let ok = false;
  if (typeof pw === "string" && pw && pw.length <= 200) {
    if (shop.admin_hash) ok = await verifyPw(pw, shop.admin_hash);
    else if (shop.admin_code) ok = safeEq(pw, shop.admin_code);
  }
  if (ok) { if (shop.admin_fails) await sb.from("shops").update({ admin_fails: 0 }).eq("code", code); return "ok"; }
  const fails = (shop.admin_fails ?? 0) + 1;
  await sb.from("shops").update(fails >= 5 ? { admin_fails: 0, admin_locked_until: new Date(Date.now() + 15 * 60000).toISOString() } : { admin_fails: fails }).eq("code", code);
  return "bad";
}
// 서버끼리 부르는 요청(cc-api → pg)은 서비스 열쇠로 확인
function internal(req: Request): boolean {
  const k = Deno.env.get("SUPABASE_SERVICE_ROLE_KEY") ?? "";
  const h = req.headers.get("authorization") ?? "";
  return k.length > 0 && safeEq(h, "Bearer " + k);
}

// ---------------------------------------------------------------- PG 어댑터
// 공통 결과: { ok, status: 'ready'|'waiting_deposit'|'paid'|'partial_canceled'|'canceled'|'failed'|'expired', amount, method, tid, vbank, canceled }
type Acct = { provider: string; mode: string; client_key: string; secret: string; webhook_secret: string; extra: any };
type PgState = { ok: boolean; status: string; amount: number; method: string; tid: string; vbank: any; canceled: number; reason?: string };
const BAD = (reason: string): PgState => ({ ok: false, status: "", amount: 0, method: "", tid: "", vbank: null, canceled: 0, reason });
async function http(url: string, init: RequestInit): Promise<{ status: number; body: any }> {
  try {
    const r = await fetch(url, { ...init, signal: AbortSignal.timeout(12000) });
    const t = await r.text();
    let body: any = null; try { body = JSON.parse(t); } catch { body = { raw: t.slice(0, 200) }; }
    return { status: r.status, body };
  } catch (e) { return { status: 0, body: { message: String(e).slice(0, 120) } }; }
}

// --- 토스페이먼츠 (API 개별 연동 키: test_sk / live_sk)
const TOSS = "https://api.tosspayments.com/v1";
const tossAuth = (a: Acct) => ({ Authorization: "Basic " + btoa(a.secret + ":"), "Content-Type": "application/json" });
function tossState(p: any): PgState {
  const st: Record<string, string> = { READY: "ready", IN_PROGRESS: "ready", WAITING_FOR_DEPOSIT: "waiting_deposit", DONE: "paid",
    CANCELED: "canceled", PARTIAL_CANCELED: "partial_canceled", ABORTED: "failed", EXPIRED: "expired" };
  const va = p.virtualAccount;
  return { ok: true, status: st[p.status] ?? "failed", amount: Number(p.totalAmount ?? 0), method: va ? "vbank" : String(p.method ?? "") === "가상계좌" ? "vbank" : "card",
    tid: String(p.paymentKey ?? ""), canceled: (p.cancels ?? []).reduce((s: number, c: any) => s + Number(c.cancelAmount ?? 0), 0),
    vbank: va ? { bank: va.bankCode, account: va.accountNumber, holder: va.customerName, due: va.dueDate } : null };
}
const toss = {
  async confirm(a: Acct, orderId: string, amount: number, extra: any): Promise<PgState> {
    const paymentKey = str(extra?.paymentKey, 200);
    if (!paymentKey) return BAD("no_payment_key");
    const r = await http(`${TOSS}/payments/confirm`, { method: "POST", headers: { ...tossAuth(a), "Idempotency-Key": "confirm-" + orderId },
      body: JSON.stringify({ paymentKey, orderId, amount }) });
    if (r.status === 200) return tossState(r.body);
    if (r.body?.code === "ALREADY_PROCESSED_PAYMENT") return await toss.fetch(a, orderId);
    return BAD(String(r.body?.code ?? "confirm_failed"));
  },
  async fetch(a: Acct, orderId: string): Promise<PgState> {
    const r = await http(`${TOSS}/payments/orders/${encodeURIComponent(orderId)}`, { headers: tossAuth(a) });
    return r.status === 200 ? tossState(r.body) : BAD(String(r.body?.code ?? "fetch_failed"));
  },
  async cancel(a: Acct, tid: string, amount: number, reason: string, refund: any, idem: string): Promise<{ ok: boolean; reason?: string }> {
    const body: any = { cancelReason: reason.slice(0, 200) || "예약 취소", cancelAmount: amount };
    if (refund) body.refundReceiveAccount = { bank: refund.bank, accountNumber: refund.number, holderName: refund.holder };
    const r = await http(`${TOSS}/payments/${encodeURIComponent(tid)}/cancel`, { method: "POST", headers: { ...tossAuth(a), "Idempotency-Key": idem }, body: JSON.stringify(body) });
    return r.status === 200 ? { ok: true } : { ok: false, reason: String(r.body?.code ?? "cancel_failed") };
  },
  orderIdFromHook(body: any): string { return str(body?.orderId ?? body?.data?.orderId, 64); },
};

// --- 포트원 V2 (V2 API Secret)
const PO2 = "https://api.portone.io";
const po2Auth = (a: Acct) => ({ Authorization: "PortOne " + a.secret, "Content-Type": "application/json" });
function po2State(p: any): PgState {
  const st: Record<string, string> = { READY: "ready", PENDING: "ready", VIRTUAL_ACCOUNT_ISSUED: "waiting_deposit", PAID: "paid",
    PARTIAL_CANCELLED: "partial_canceled", CANCELLED: "canceled", FAILED: "failed" };
  const m = p.method ?? {};
  const isVa = m.type === "PaymentMethodVirtualAccount";
  return { ok: true, status: st[p.status] ?? "failed", amount: Number(p.amount?.total ?? 0), method: isVa ? "vbank" : "card",
    tid: String(p.transactionId ?? p.id ?? ""), canceled: Number(p.amount?.cancelled ?? 0),
    vbank: isVa ? { bank: m.bank, account: m.accountNumber, holder: m.remitteeName, due: m.expiredAt } : null };
}
const portone_v2 = {
  async confirm(a: Acct, paymentId: string): Promise<PgState> { return await portone_v2.fetch(a, paymentId); },
  async fetch(a: Acct, paymentId: string): Promise<PgState> {
    const q = a.extra?.store_id ? `?storeId=${encodeURIComponent(a.extra.store_id)}` : "";
    const r = await http(`${PO2}/payments/${encodeURIComponent(paymentId)}${q}`, { headers: po2Auth(a) });
    return r.status === 200 ? po2State(r.body) : BAD(String(r.body?.type ?? "fetch_failed"));
  },
  async cancel(a: Acct, paymentId: string, amount: number, reason: string, refund: any): Promise<{ ok: boolean; reason?: string }> {
    const body: any = { amount, reason: reason.slice(0, 200) || "예약 취소" };
    if (a.extra?.store_id) body.storeId = a.extra.store_id;
    if (refund) body.refundAccount = { bank: refund.bank, number: refund.number, holderName: refund.holder };
    const r = await http(`${PO2}/payments/${encodeURIComponent(paymentId)}/cancel`, { method: "POST", headers: po2Auth(a), body: JSON.stringify(body) });
    return r.status === 200 ? { ok: true } : { ok: false, reason: String(r.body?.type ?? "cancel_failed") };
  },
  orderIdFromHook(body: any): string { return str(body?.data?.paymentId ?? body?.payment_id, 64); },
  // Standard Webhooks 서명: base64(HMAC-SHA256(secret, `${id}.${ts}.${body}`)) — 비밀값이 있으면 확인
  async verify(a: Acct, req: Request, raw: string): Promise<boolean> {
    if (!a.webhook_secret) return true;   // 서명을 못 써도 어차피 PG 재조회로 확인함
    const id = req.headers.get("webhook-id") ?? "", ts = req.headers.get("webhook-timestamp") ?? "", sig = req.headers.get("webhook-signature") ?? "";
    if (!id || !ts || !sig || Math.abs(Date.now() / 1000 - Number(ts)) > 600) return false;
    const sec = a.webhook_secret.startsWith("whsec_") ? unb64(a.webhook_secret.slice(6)) : enc.encode(a.webhook_secret);
    const k = await crypto.subtle.importKey("raw", sec, { name: "HMAC", hash: "SHA-256" }, false, ["sign"]);
    const mac = b64(new Uint8Array(await crypto.subtle.sign("HMAC", k, enc.encode(`${id}.${ts}.${raw}`))));
    return sig.split(" ").some((p) => { const v = p.split(",")[1] ?? ""; return safeEq(v, mac); });
  },
};

// --- 포트원 V1 (구 아임포트: imp_key / imp_secret)
const PO1 = "https://api.iamport.kr";
const tokCache: Record<string, { t: string; exp: number }> = {};
async function po1Token(a: Acct): Promise<string> {
  const ck = a.client_key + "|" + a.secret.slice(0, 6), c = tokCache[ck];
  if (c && c.exp > Date.now() + 60000) return c.t;
  const r = await http(`${PO1}/users/getToken`, { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ imp_key: a.client_key, imp_secret: a.secret }) });
  const t = r.body?.response?.access_token ?? "";
  if (t) tokCache[ck] = { t, exp: (Number(r.body.response.expired_at ?? 0) * 1000) || Date.now() + 20 * 60000 };
  return t;
}
function po1State(p: any): PgState {
  const st: Record<string, string> = { ready: p.pay_method === "vbank" ? "waiting_deposit" : "ready", paid: "paid", cancelled: "canceled", failed: "failed" };
  const amt = Number(p.amount ?? 0), canc = Number(p.cancel_amount ?? 0);
  let s = st[p.status] ?? "failed";
  if (s === "paid" && canc > 0) s = canc >= amt ? "canceled" : "partial_canceled";
  if (s === "canceled" && canc > 0 && canc < amt) s = "partial_canceled";
  return { ok: true, status: s, amount: amt, method: p.pay_method === "vbank" ? "vbank" : "card", tid: String(p.imp_uid ?? ""), canceled: canc,
    vbank: p.pay_method === "vbank" ? { bank: p.vbank_name, account: p.vbank_num, holder: p.vbank_holder, due: p.vbank_date ? new Date(p.vbank_date * 1000).toISOString() : "" } : null };
}
const portone_v1 = {
  async confirm(a: Acct, merchantUid: string): Promise<PgState> { return await portone_v1.fetch(a, merchantUid); },
  async fetch(a: Acct, merchantUid: string): Promise<PgState> {
    const t = await po1Token(a); if (!t) return BAD("auth_failed");
    const r = await http(`${PO1}/payments/find/${encodeURIComponent(merchantUid)}`, { headers: { Authorization: t } });
    return r.status === 200 && r.body?.code === 0 && r.body.response ? po1State(r.body.response) : BAD(String(r.body?.message ?? "fetch_failed").slice(0, 40));
  },
  async cancel(a: Acct, merchantUid: string, amount: number, reason: string, refund: any): Promise<{ ok: boolean; reason?: string }> {
    const t = await po1Token(a); if (!t) return { ok: false, reason: "auth_failed" };
    const body: any = { merchant_uid: merchantUid, amount, reason: reason.slice(0, 200) || "예약 취소" };
    if (refund) Object.assign(body, { refund_holder: refund.holder, refund_bank: refund.bank, refund_account: refund.number });
    const r = await http(`${PO1}/payments/cancel`, { method: "POST", headers: { Authorization: t, "Content-Type": "application/json" }, body: JSON.stringify(body) });
    return r.status === 200 && r.body?.code === 0 ? { ok: true } : { ok: false, reason: String(r.body?.message ?? "cancel_failed").slice(0, 40) };
  },
  orderIdFromHook(body: any): string { return str(body?.merchant_uid, 64); },
};
const ADAPTERS: Record<string, any> = { toss, portone_v2, portone_v1 };
// 가상계좌 환불 받을 은행: 화면에서는 은행 이름으로 고르고, PG마다 다른 코드로 바꿔 보냄 [토스 코드, 포트원 V2 값, 포트원 V1 코드]
// ※ 실제 가게 연결 때 각 PG 문서로 한 번 더 확인할 것 (특히 은행 이름이 바뀐 곳: 대구→iM뱅크 등)
const BANKS: Record<string, [string, string, string]> = {
  "KB국민": ["06", "KOOKMIN", "004"], "신한": ["88", "SHINHAN", "088"], "우리": ["20", "WOORI", "020"], "하나": ["81", "HANA", "081"],
  "NH농협": ["11", "NONGHYUP", "011"], "IBK기업": ["03", "INDUSTRIAL_BANK_OF_KOREA", "003"], "카카오뱅크": ["90", "KAKAO", "090"],
  "토스뱅크": ["92", "TOSS", "092"], "케이뱅크": ["89", "K_BANK", "089"], "우체국": ["71", "POST", "071"], "새마을금고": ["45", "SAEMAUL", "045"],
  "SC제일": ["23", "STANDARD_CHARTERED", "023"], "수협": ["07", "SUHYUP", "007"], "부산": ["32", "BUSAN", "032"], "iM뱅크(대구)": ["31", "DAEGU", "031"],
  "광주": ["34", "GWANGJU", "034"], "경남": ["39", "KYONGNAM", "039"], "전북": ["37", "JEONBUK", "037"], "제주": ["35", "JEJU", "035"],
  "신협": ["48", "SHINHYUP", "048"], "KDB산업": ["02", "KOREA_DEVELOPMENT_BANK", "002"], "씨티": ["27", "CITI", "027"],
};
function bankCode(provider: string, name: string): string {
  const b = BANKS[name]; if (!b) return "";
  return provider === "toss" ? b[0] : provider === "portone_v2" ? b[1] : b[2];
}

async function account(sb: any, code: string): Promise<Acct | null> {
  const { data } = await sb.from("pg_accounts").select("provider,mode,client_key,secret_enc,webhook_secret_enc,extra,active").eq("shop_code", code).maybeSingle();
  if (!data || data.active === false || !ADAPTERS[data.provider]) return null;
  return { provider: data.provider, mode: data.mode ?? "test", client_key: data.client_key ?? "", secret: await open(data.secret_enc),
    webhook_secret: await open(data.webhook_secret_enc), extra: data.extra ?? {} };
}

// ---------------------------------------------------------------- 상태 반영 (여러 번 와도 결과는 한 번)
async function notifyPaid(pay: any) {
  // 콜센터 쪽에 '결제 완료'를 알려 예약을 확정 (콜센터도 같은 결제를 두 번 확정하지 않음)
  try {
    const k = Deno.env.get("SUPABASE_SERVICE_ROLE_KEY") ?? "";
    const r = await fetch(`${Deno.env.get("SUPABASE_URL")}/functions/v1/cc-api`, { method: "POST",
      headers: { "Content-Type": "application/json", Authorization: "Bearer " + k },
      body: JSON.stringify({ action: "pg_paid", code: pay.shop_code, booking_id: pay.booking_id, payment_id: pay.id, amount: pay.amount, method: pay.method }) });
    await r.text();
  } catch (e) { console.error("notify_paid_failed", String(e).slice(0, 120)); }
}
async function apply(sb: any, pay: any, s: PgState): Promise<any> {
  if (!s.ok) return { ok: false, reason: s.reason };
  if (s.amount !== pay.amount) {   // 금액이 다르면 확정하지 않음 (위조·오류)
    await sb.from("pg_payments").update({ status: "review", note: `amount_mismatch:${s.amount}` }).eq("id", pay.id).neq("status", "paid");
    return { ok: false, reason: "amount_mismatch" };
  }
  const upd: any = { method: s.method || pay.method, pg_tid: s.tid || pay.pg_tid, canceled_amount: s.canceled };
  if (s.vbank) upd.vbank = s.vbank;
  if (s.status === "paid") {
    const { data: won } = await sb.from("pg_payments").update({ ...upd, status: "paid", paid_at: new Date().toISOString() })
      .eq("id", pay.id).in("status", ["ready", "waiting_deposit", "review", "canceled"]).eq("refunded", 0).select("id");   // 취소 후 열린 링크로 결제된 경우도 콜센터에 알려 사장님 확인으로
    if (won && won.length === 1) await notifyPaid({ ...pay, ...upd });   // 처음 '결제 완료'가 된 한 번만
    return { ok: true, status: "paid", first: !!(won && won.length === 1) };
  }
  if (s.status === "waiting_deposit") {
    await sb.from("pg_payments").update({ ...upd, status: "waiting_deposit" }).eq("id", pay.id).in("status", ["ready", "waiting_deposit"]);
    return { ok: true, status: "waiting_deposit", vbank: s.vbank };
  }
  if (s.status === "canceled" || s.status === "partial_canceled" || s.status === "expired" || s.status === "failed") {
    const keep = ["paid", "partial_canceled", "canceled"].includes(pay.status) && (s.status === "expired" || s.status === "failed");
    if (!keep) await sb.from("pg_payments").update({ ...upd, status: s.status }).eq("id", pay.id);
    return { ok: true, status: keep ? pay.status : s.status };
  }
  return { ok: true, status: pay.status };
}

// ---------------------------------------------------------------- 진입점
Deno.serve(async (req: Request) => {
  if (req.method === "OPTIONS") return new Response("ok", { headers: cors });
  if (req.method !== "POST") return json({ error: "method" }, 405);
  const sb = createClient(Deno.env.get("SUPABASE_URL")!, Deno.env.get("SUPABASE_SERVICE_ROLE_KEY")!);
  const url = new URL(req.url);

  // ---- PG 웹훅: /functions/v1/pg?hook=<가게코드>  (가게마다 PG 관리자 화면에 이 주소를 등록)
  const hookShop = str(url.searchParams.get("hook"), 40).toLowerCase();
  if (hookShop) {
    const raw = await req.text();
    let body: any = {}; try { body = JSON.parse(raw); } catch { /* 포트원 V1은 form 형식일 수 있음 */ body = Object.fromEntries(new URLSearchParams(raw)); }
    const a = await account(sb, hookShop);
    if (!a) return json({ ok: true, ignored: "no_account" });
    if (a.provider === "portone_v2" && !(await portone_v2.verify(a, req, raw))) return json({ error: "signature" }, 401);
    const oid = ADAPTERS[a.provider].orderIdFromHook(body);
    const { data: pay } = await sb.from("pg_payments").select("*").eq("id", oid).eq("shop_code", hookShop).maybeSingle();
    if (!pay) return json({ ok: true, ignored: "unknown_payment" });   // 우리 링크로 만든 결제가 아니면 무시 (가게 홈페이지 결제 등)
    const r = await apply(sb, pay, await ADAPTERS[a.provider].fetch(a, pay.id));
    await sb.from("pg_events").insert({ key: `hook:${pay.id}:${Date.now()}:${rid(4)}`, shop_code: hookShop, payment_id: pay.id, kind: "hook", detail: { result: r.status ?? r.reason } });
    return json({ ok: true });
  }

  let body: any;
  try { body = JSON.parse(await req.text()); } catch { return json({ error: "bad json" }, 400); }
  const action = str(body.action, 20);
  const code = str(body.code, 40).toLowerCase();

  // ---- 운영: 가게 PG 키 저장/조회 (헤이콜 관리자 비밀번호 필요)
  if (action === "set" || action === "get" || action === "off") {
    if (!code) return json({ error: "forbidden" }, 403);
    const ck = await checkAdmin(sb, code, body.admin);
    if (ck === "locked") return json({ error: "locked" }, 429);
    if (ck !== "ok") return json({ error: "admin" }, 403);
    if (action === "get") {
      const { data } = await sb.from("pg_accounts").select("provider,mode,client_key,secret_enc,webhook_secret_enc,extra,active,updated_at").eq("shop_code", code).maybeSingle();
      const hook = `${Deno.env.get("SUPABASE_URL")}/functions/v1/pg?hook=${code}`;
      if (!data) return json({ ok: true, set: false, hook });
      return json({ ok: true, set: true, hook, provider: data.provider, mode: data.mode, active: data.active !== false, client_key: data.client_key,
        secret: mask(await open(data.secret_enc)), webhook_secret: data.webhook_secret_enc ? "설정됨" : "", extra: data.extra ?? {}, updated_at: data.updated_at });
    }
    if (action === "off") { await sb.from("pg_accounts").update({ active: false }).eq("shop_code", code); return json({ ok: true }); }
    const provider = str(body.provider, 20);
    if (!PROVIDERS.includes(provider)) return json({ error: "provider" }, 400);
    const mode = body.mode === "live" ? "live" : "test";
    const client_key = str(body.client_key, 200), secret = str(body.secret, 400), whs = str(body.webhook_secret, 400);
    const extra: any = {};
    if (provider === "portone_v2") { extra.store_id = str(body.store_id, 80); extra.channel_key = str(body.channel_key, 120); }
    if (provider === "portone_v1") { extra.imp_code = str(body.imp_code, 40); extra.pg = str(body.pg, 60); }
    const { data: old } = await sb.from("pg_accounts").select("secret_enc,webhook_secret_enc").eq("shop_code", code).maybeSingle();
    if (!secret && !old?.secret_enc) return json({ error: "secret_required" }, 400);
    if (provider === "toss" && !client_key) return json({ error: "client_key_required" }, 400);
    if (provider === "portone_v2" && (!extra.store_id || !extra.channel_key)) return json({ error: "store_channel_required" }, 400);
    if (provider === "portone_v1" && (!extra.imp_code || !client_key)) return json({ error: "imp_required" }, 400);
    if (mode === "test" && provider === "toss" && secret && !secret.startsWith("test_")) return json({ error: "mode_key_mismatch" }, 400);
    if (mode === "live" && provider === "toss" && secret && !secret.startsWith("live_")) return json({ error: "mode_key_mismatch" }, 400);
    await sb.from("pg_accounts").upsert({ shop_code: code, provider, mode, client_key, extra, active: true, updated_at: new Date().toISOString(),
      secret_enc: secret ? await seal(secret) : old?.secret_enc, webhook_secret_enc: whs ? await seal(whs) : old?.webhook_secret_enc ?? null }, { onConflict: "shop_code" });
    return json({ ok: true, hook: `${Deno.env.get("SUPABASE_URL")}/functions/v1/pg?hook=${code}` });
  }

  // ---- 서버끼리: 결제 링크 만들기 / 환불 / 상태
  if (action === "has" || action === "create" || action === "refund" || action === "status") {
    if (!internal(req)) return json({ error: "forbidden" }, 403);
    const a = await account(sb, code);
    if (action === "has") return json({ ok: true, has: !!a, provider: a?.provider ?? "", mode: a?.mode ?? "" });
    if (!a) return json({ ok: false, reason: "no_pg" });
    if (action === "create") {
      const amount = int(body.amount, 100, 100_000_000, 0), bid = str(body.booking_id, 40);
      if (!amount || !bid) return json({ ok: false, reason: "bad_args" });
      // 같은 예약에 아직 안 끝난 링크가 있으면 그대로 다시 씀 (금액이 같을 때)
      const { data: ex } = await sb.from("pg_payments").select("id,token,amount,status").eq("shop_code", code).eq("booking_id", bid).in("status", ["ready", "waiting_deposit"]).limit(1);
      if (ex && ex[0] && ex[0].amount === amount) return json({ ok: true, id: ex[0].id, url: `${PAY_PAGE}?p=${ex[0].id}&t=${ex[0].token}`, reused: true });
      const id = "hc" + Date.now().toString(36) + rid(10), token = rid(24);
      const { error } = await sb.from("pg_payments").insert({ id, token, shop_code: code, booking_id: bid, provider: a.provider, mode: a.mode, amount,
        order_name: str(body.order_name, 80) || "예약 결제", phone: str(body.phone, 20).replace(/[^0-9]/g, ""), status: "ready", refunded: 0, canceled_amount: 0,
        expires_at: body.expires_at ? new Date(String(body.expires_at)).toISOString() : new Date(Date.now() + 3 * 3600_000).toISOString() });
      if (error) return json({ ok: false, reason: "db" });
      return json({ ok: true, id, url: `${PAY_PAGE}?p=${id}&t=${token}` });
    }
    if (action === "status") {
      const { data: pays } = await sb.from("pg_payments").select("id,status,amount,method,canceled_amount,refunded,vbank").eq("shop_code", code).eq("booking_id", str(body.booking_id, 40)).order("created_at", { ascending: false }).limit(5);
      const paid = (pays ?? []).find((p: any) => ["paid", "partial_canceled"].includes(p.status));
      return json({ ok: true, banks: Object.keys(BANKS), paid: paid ? { id: paid.id, amount: paid.amount, method: paid.method, refunded: paid.refunded ?? 0, refundable: paid.amount - (paid.refunded ?? 0) } : null,
        pending: (pays ?? []).find((p: any) => ["ready", "waiting_deposit"].includes(p.status)) ?? null });
    }
    // refund: 같은 예약의 환불은 한 번만 (같은 요청이 여러 번 와도 PG에는 한 번만 보냄)
    const bid = str(body.booking_id, 40), amount = int(body.amount, 0, 100_000_000, -1);
    if (!bid || amount < 0) return json({ ok: false, reason: "bad_args" });
    const { data: pays } = await sb.from("pg_payments").select("*").eq("shop_code", code).eq("booking_id", bid).in("status", ["paid", "partial_canceled"]).limit(1);
    const pay = pays?.[0];
    if (!pay) {   // 결제 전(링크만 보낸 상태)이면 링크를 닫아 더 이상 결제 못 하게
      await sb.from("pg_payments").update({ status: "canceled", note: "booking_canceled" }).eq("shop_code", code).eq("booking_id", bid).in("status", ["ready", "waiting_deposit"]);
      return json({ ok: true, refunded: 0, status: "no_payment" });
    }
    const ikey = `refund:${pay.id}`;
    const { data: prev } = await sb.from("pg_events").select("detail").eq("key", ikey).maybeSingle();
    if (prev) return json({ ok: true, duplicate: true, ...(prev.detail ?? {}) });
    if (amount === 0) {
      await sb.from("pg_events").insert({ key: ikey, shop_code: code, payment_id: pay.id, kind: "refund", detail: { refunded: 0, status: "none" } });
      return json({ ok: true, refunded: 0, status: "none" });
    }
    if (amount > pay.amount - (pay.refunded ?? 0)) return json({ ok: false, reason: "over_refund" });
    const refundAcct = body.refund_account && typeof body.refund_account === "object"
      ? { bank: bankCode(a.provider, str(body.refund_account.bank, 20)), number: str(body.refund_account.number, 20).replace(/[^0-9]/g, ""), holder: str(body.refund_account.holder, 30) } : null;
    if (pay.method === "vbank" && !(refundAcct && refundAcct.bank && refundAcct.number && refundAcct.holder)) return json({ ok: false, reason: "need_refund_account" });
    // 먼저 '환불 중' 자리를 잡아 동시에 온 같은 요청이 PG에 두 번 가지 않게 함 (pg_events.key 고유)
    const { error: lockErr } = await sb.from("pg_events").insert({ key: ikey, shop_code: code, payment_id: pay.id, kind: "refund", detail: { refunded: 0, status: "pending" } });
    if (lockErr) { const { data: again } = await sb.from("pg_events").select("detail").eq("key", ikey).maybeSingle(); return json({ ok: true, duplicate: true, ...(again?.detail ?? {}) }); }
    const ad = ADAPTERS[a.provider];
    const r = a.provider === "toss" ? await ad.cancel(a, pay.pg_tid, amount, str(body.reason, 200), refundAcct, ikey)
      : await ad.cancel(a, pay.id, amount, str(body.reason, 200), refundAcct);
    if (!r.ok) {
      await sb.from("pg_events").delete().eq("key", ikey);   // 실패하면 다시 시도할 수 있게 자리 풀기
      return json({ ok: false, reason: r.reason ?? "cancel_failed" });
    }
    const refunded = (pay.refunded ?? 0) + amount;
    await sb.from("pg_payments").update({ refunded, status: refunded >= pay.amount ? "canceled" : "partial_canceled" }).eq("id", pay.id);
    await sb.from("pg_events").update({ detail: { refunded: amount, status: "done", method: pay.method } }).eq("key", ikey);
    return json({ ok: true, refunded: amount, status: "done", method: pay.method });
  }

  // ---- 손님 결제 화면 (링크의 p·t 로만 확인)
  if (action === "info" || action === "confirm") {
    const p = str(body.p, 64), t = str(body.t, 64);
    const { data: pay } = await sb.from("pg_payments").select("*").eq("id", p).maybeSingle();
    if (!pay || !t || !safeEq(String(pay.token), t)) return json({ error: "forbidden" }, 403);
    const a = await account(sb, pay.shop_code);
    if (!a) return json({ error: "no_pg" }, 409);
    const { data: shop } = await sb.from("shops").select("name").eq("code", pay.shop_code).maybeSingle();
    if (action === "info") {
      const expired = pay.status === "ready" && pay.expires_at && Date.parse(pay.expires_at) < Date.now();
      return json({ ok: true, shop: shop?.name ?? "", order_name: pay.order_name, amount: pay.amount, status: expired ? "expired" : pay.status, vbank: pay.vbank ?? null,
        provider: a.provider, mode: a.mode, phone: pay.phone ? pay.phone.slice(0, 3) + "****" + pay.phone.slice(-4) : "",
        client: a.provider === "toss" ? { client_key: a.client_key } : a.provider === "portone_v2" ? { store_id: a.extra.store_id, channel_key: a.extra.channel_key } : { imp_code: a.extra.imp_code, pg: a.extra.pg } });
    }
    if (pay.status === "ready" && pay.expires_at && Date.parse(pay.expires_at) < Date.now()) return json({ ok: false, reason: "expired" });
    const s = await ADAPTERS[a.provider].confirm(a, pay.id, pay.amount, body);   // 금액은 우리 기록값으로만 승인
    const r = await apply(sb, pay, s);
    const { data: after } = await sb.from("pg_payments").select("status,vbank,method").eq("id", pay.id).maybeSingle();
    return json({ ...r, status: after?.status ?? r.status, vbank: after?.vbank ?? null, method: after?.method ?? "" });
  }

  return json({ error: "action" }, 400);
});
