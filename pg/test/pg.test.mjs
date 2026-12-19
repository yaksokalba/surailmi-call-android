// PG 연결 서버 시험: ESBUILD_FROM=/tmp/eb/ node pg/test/pg.test.mjs
// 토스페이먼츠·포트원 V2·포트원 V1 서버를 가짜(fetch 흉내)로 두고 확인:
//  키 암호화 저장 · 링크 확인 · 금액 위조 거절 · 같은 결제 알림 여러 번 → 확정 1번 · 가상계좌 입금 · 환불은 동시에 여러 번 와도 1번 · 웹훅 서명
import { createRequire } from "node:module";
import { fileURLToPath } from "node:url";
import path from "node:path";
import crypto from "node:crypto";
import assert from "node:assert/strict";
const here = path.dirname(fileURLToPath(import.meta.url));
const require = createRequire(process.env.ESBUILD_FROM || here + "/");
const esbuild = require("esbuild");
const out = await esbuild.build({
  entryPoints: [path.join(here, "../index.ts")], bundle: true, write: false, format: "esm", platform: "node",
  plugins: [{ name: "fake", setup(b) { b.onResolve({ filter: /^npm:@supabase/ }, () => ({ path: path.join(here, "../../cc-api/test/fake-supabase.js") })); } }],
});
const SRK = "service-key-test";
globalThis.Deno = { env: { get: (k) => ({ SUPABASE_URL: "http://x", SUPABASE_SERVICE_ROLE_KEY: SRK }[k]) }, serve: (fn) => { globalThis.__h = fn; } };

// ---- 가짜 PG 서버들
const T = { pays: {}, confirms: 0, cancels: [] };        // 토스
const P2 = { pays: {}, cancels: [] };                     // 포트원 V2
const P1 = { pays: {}, cancels: [], tokens: 0 };          // 포트원 V1
const PAID = [];                                          // cc-api pg_paid 로 간 알림
let tossConfirmAmount = null;                             // 금액 위조 흉내
const R = (status, body) => ({ status, ok: status === 200, text: async () => JSON.stringify(body), json: async () => body });
globalThis.fetch = async (url, init = {}) => {
  url = String(url); const body = init.body ? JSON.parse(init.body) : null; const h = init.headers || {};
  if (url.endsWith("/functions/v1/cc-api")) { assert.equal(h.Authorization, "Bearer " + SRK); PAID.push(body); return R(200, { ok: true }); }
  if (url.startsWith("https://api.tosspayments.com/v1/")) {
    assert.equal(h.Authorization, "Basic " + Buffer.from("test_sk_shop:").toString("base64"), "토스 비밀키로 인증");
    if (url.endsWith("/payments/confirm")) {
      T.confirms++;
      if (T.pays[body.orderId]) return R(400, { code: "ALREADY_PROCESSED_PAYMENT" });
      const va = body.paymentKey.startsWith("va_");
      T.pays[body.orderId] = { paymentKey: body.paymentKey, orderId: body.orderId, totalAmount: tossConfirmAmount ?? body.amount, status: va ? "WAITING_FOR_DEPOSIT" : "DONE",
        method: va ? "가상계좌" : "카드", virtualAccount: va ? { bankCode: "88", accountNumber: "56211102345678", customerName: "홍길동", dueDate: "2026-12-20T00:00:00" } : null, cancels: [] };
      return R(200, T.pays[body.orderId]);
    }
    let m = url.match(/\/payments\/orders\/(.+)$/);
    if (m) { const p = T.pays[decodeURIComponent(m[1])]; return p ? R(200, p) : R(404, { code: "NOT_FOUND_PAYMENT" }); }
    m = url.match(/\/payments\/(.+)\/cancel$/);
    if (m) { await new Promise((r) => setTimeout(r, 20)); T.cancels.push({ key: decodeURIComponent(m[1]), body, idem: h["Idempotency-Key"] }); return R(200, { status: "CANCELED" }); }
  }
  if (url.startsWith("https://api.portone.io/payments/")) {
    assert.equal(h.Authorization, "PortOne v2secret");
    const m = url.match(/payments\/([^/?]+)(\/cancel)?/); const id = decodeURIComponent(m[1]);
    if (m[2]) { P2.cancels.push({ id, body }); return R(200, { cancellation: { status: "SUCCEEDED" } }); }
    return P2.pays[id] ? R(200, P2.pays[id]) : R(404, { type: "PAYMENT_NOT_FOUND" });
  }
  if (url.startsWith("https://api.iamport.kr/")) {
    if (url.endsWith("/users/getToken")) { P1.tokens++; assert.equal(body.imp_secret, "v1secret"); return R(200, { code: 0, response: { access_token: "tok1", expired_at: Math.floor(Date.now() / 1000) + 1800 } }); }
    assert.equal(h.Authorization, "tok1");
    if (url.endsWith("/payments/cancel")) { P1.cancels.push(body); return R(200, { code: 0, response: { status: "cancelled" } }); }
    const m = url.match(/payments\/find\/(.+)$/); const p = P1.pays[decodeURIComponent(m[1])];
    return p ? R(200, { code: 0, response: p }) : R(200, { code: 1, message: "not found", response: null });
  }
  throw new Error("unexpected fetch " + url);
};
await import("data:text/javascript;base64," + Buffer.from(out.outputFiles[0].text).toString("base64"));
const DB = globalThis.__DB;
DB.shops = [{ code: "h1", name: "가상호텔", admin_code: "adminpw1" }, { code: "h2", name: "포트원호텔", admin_code: "adminpw2" }, { code: "h3", name: "아임포트모텔", admin_code: "adminpw3" }];
const call = async (b, { internal = false, url = "http://x/functions/v1/pg", headers = {}, raw } = {}) => {
  const r = await globalThis.__h(new Request(url, { method: "POST", headers: { ...(internal ? { authorization: "Bearer " + SRK } : {}), ...headers }, body: raw ?? JSON.stringify(b) }));
  return { s: r.status, d: await r.json() };
};
const pay = (id) => DB.pg_payments.find((x) => x.id === id);

// ===== 1. 키 저장: 관리자 비밀번호 필요, 비밀키는 암호문으로만 저장, 조회 시 가려서 보여줌
let r = await call({ action: "set", code: "h1", admin: "wrong", provider: "toss", client_key: "test_ck_shop", secret: "test_sk_shop" });
assert.equal(r.s, 403, "관리자 비밀번호 틀리면 저장 안 됨");
r = await call({ action: "set", code: "h1", admin: "adminpw1", provider: "toss", mode: "live", client_key: "test_ck_shop", secret: "test_sk_shop" });
assert.equal(r.d.error, "mode_key_mismatch", "실서비스 모드에 테스트 키를 넣으면 거절");
r = await call({ action: "set", code: "h1", admin: "adminpw1", provider: "toss", client_key: "test_ck_shop", secret: "test_sk_shop" });
assert.equal(r.d.ok, true); assert.ok(r.d.hook.endsWith("/functions/v1/pg?hook=h1"));
const acct = DB.pg_accounts.find((x) => x.shop_code === "h1");
assert.ok(acct.secret_enc.startsWith("v1:") && !acct.secret_enc.includes("test_sk_shop"), "비밀키는 암호문으로 저장");
r = await call({ action: "get", code: "h1", admin: "adminpw1" });
assert.equal(r.d.provider, "toss"); assert.ok(!JSON.stringify(r.d).includes("test_sk_shop"), "조회해도 비밀키 원문은 안 나옴");

// ===== 2. 결제 링크: 서버끼리만 만들 수 있음, 손님 화면은 링크의 토큰으로만 열림
r = await call({ action: "create", code: "h1", booking_id: "b1", amount: 220000 });
assert.equal(r.s, 403, "서버 열쇠 없이 링크 생성 불가");
r = await call({ action: "create", code: "h1", booking_id: "b1", amount: 220000, phone: "01012345678", order_name: "가상호텔 201호" }, { internal: true });
assert.equal(r.d.ok, true); const p1 = r.d.id; const t1 = pay(p1).token;
assert.ok(r.d.url.includes(`p=${p1}&t=${t1}`));
const again = await call({ action: "create", code: "h1", booking_id: "b1", amount: 220000 }, { internal: true });
assert.equal(again.d.id, p1, "같은 예약에 열린 링크가 있으면 다시 씀");
r = await call({ action: "info", p: p1, t: "wrongtoken" }); assert.equal(r.s, 403);
r = await call({ action: "info", p: p1, t: t1 });
assert.equal(r.d.amount, 220000); assert.equal(r.d.client.client_key, "test_ck_shop"); assert.equal(r.d.phone, "010****5678");
assert.ok(!JSON.stringify(r.d).includes("test_sk_shop"), "손님 화면엔 공개 키만");

// ===== 3. 카드 결제 승인 → 예약 확정 알림 1번 / 같은 승인·웹훅이 또 와도 알림 없음
r = await call({ action: "confirm", p: p1, t: t1, paymentKey: "pk_card_1", amount: 1 });
assert.equal(r.d.status, "paid"); assert.equal(T.pays[p1].totalAmount, 220000, "승인 금액은 손님이 보낸 값이 아니라 우리 기록값");
assert.equal(PAID.length, 1); assert.deepEqual([PAID[0].action, PAID[0].code, PAID[0].booking_id, PAID[0].amount, PAID[0].method], ["pg_paid", "h1", "b1", 220000, "card"]);
r = await call({ action: "confirm", p: p1, t: t1, paymentKey: "pk_card_1" });
assert.equal(r.d.status, "paid");
r = await call({ orderId: p1, status: "DONE" }, { url: "http://x/functions/v1/pg?hook=h1" });
r = await call({ orderId: p1, status: "DONE" }, { url: "http://x/functions/v1/pg?hook=h1" });
assert.equal(PAID.length, 1, "같은 결제 완료가 여러 번 와도 확정은 1번");
r = await call({ orderId: "someone-else", status: "DONE" }, { url: "http://x/functions/v1/pg?hook=h1" });
assert.equal(r.d.ignored, "unknown_payment", "우리 링크가 아닌 결제(가게 홈페이지 결제 등)는 무시");

// ===== 4. 금액 위조·불일치 → 확정 안 함
r = await call({ action: "create", code: "h1", booking_id: "b2", amount: 150000 }, { internal: true });
const p2 = r.d.id; tossConfirmAmount = 1000;
r = await call({ action: "confirm", p: p2, t: pay(p2).token, paymentKey: "pk_card_2" });
tossConfirmAmount = null;
assert.equal(r.d.reason, "amount_mismatch"); assert.equal(pay(p2).status, "review"); assert.equal(PAID.length, 1, "금액이 다르면 확정 알림 없음");

// ===== 5. 가상계좌: 발급 → 입금 대기 → 입금 웹훅(여러 번) → 확정 1번
r = await call({ action: "create", code: "h1", booking_id: "b3", amount: 120000 }, { internal: true });
const p3 = r.d.id;
r = await call({ action: "confirm", p: p3, t: pay(p3).token, paymentKey: "va_3" });
assert.equal(r.d.status, "waiting_deposit"); assert.equal(r.d.vbank.account, "56211102345678"); assert.equal(PAID.length, 1, "발급만으로는 확정 안 함");
T.pays[p3].status = "DONE";   // 손님이 입금
for (let i = 0; i < 3; i++) await call({ secret: "x", status: "DONE", orderId: p3 }, { url: "http://x/functions/v1/pg?hook=h1" });
assert.equal(PAID.length, 2); assert.equal(PAID[1].method, "vbank"); assert.equal(pay(p3).status, "paid");

// ===== 6. 환불: 동시에 3번 와도 PG엔 1번, 초과 환불 거절, 가상계좌는 환불 계좌 필요
r = await call({ action: "refund", code: "h1", booking_id: "b1", amount: 300000 }, { internal: true });
assert.equal(r.d.reason, "over_refund");
const rs = await Promise.all([1, 2, 3].map(() => call({ action: "refund", code: "h1", booking_id: "b1", amount: 110000, reason: "예약 취소" }, { internal: true })));
assert.equal(T.cancels.length, 1, "같은 환불 요청 동시 3번 → PG 취소 1번");
assert.equal(T.cancels[0].body.cancelAmount, 110000); assert.equal(T.cancels[0].key, "pk_card_1"); assert.ok(T.cancels[0].idem, "토스에 중복 방지 키 전달");
assert.equal(rs.filter((x) => x.d.duplicate).length, 2);
assert.equal(pay(p1).refunded, 110000); assert.equal(pay(p1).status, "partial_canceled");
r = await call({ action: "refund", code: "h1", booking_id: "b1", amount: 110000 }, { internal: true });
assert.equal(r.d.duplicate, true); assert.equal(T.cancels.length, 1, "나중에 또 와도 다시 환불 안 함");
r = await call({ action: "refund", code: "h1", booking_id: "b3", amount: 120000 }, { internal: true });
assert.equal(r.d.reason, "need_refund_account", "가상계좌 환불은 손님 환불 계좌 필요");
r = await call({ action: "refund", code: "h1", booking_id: "b3", amount: 120000, refund_account: { bank: "신한", number: "110-123-456789", holder: "홍길동" } }, { internal: true });
assert.equal(r.d.status, "done"); assert.deepEqual(T.cancels[1].body.refundReceiveAccount, { bank: "88", accountNumber: "110123456789", holderName: "홍길동" });
assert.equal(pay(p3).status, "canceled");
r = await call({ action: "status", code: "h1", booking_id: "b1" }, { internal: true });
assert.equal(r.d.paid.refundable, 110000);

// ===== 7. 결제 전 취소 → 링크 닫힘 (그 뒤 손님이 열어도 결제 불가 상태 표시)
r = await call({ action: "create", code: "h1", booking_id: "b4", amount: 90000 }, { internal: true });
const p4 = r.d.id;
r = await call({ action: "refund", code: "h1", booking_id: "b4", amount: 0 }, { internal: true });
assert.equal(r.d.status, "no_payment"); assert.equal(pay(p4).status, "canceled");
r = await call({ action: "info", p: p4, t: pay(p4).token }); assert.equal(r.d.status, "canceled");
console.log("토스페이먼츠 시험 통과");

// ===== 8. 포트원 V2: 결제 확인·웹훅 서명·환불
r = await call({ action: "set", code: "h2", admin: "adminpw2", provider: "portone_v2", store_id: "store-1", channel_key: "channel-key-1", secret: "v2secret",
  webhook_secret: "whsec_" + Buffer.from("hooksecret").toString("base64") });
assert.equal(r.d.ok, true);
r = await call({ action: "create", code: "h2", booking_id: "c1", amount: 180000 }, { internal: true });
const q1 = r.d.id;
r = await call({ action: "info", p: q1, t: pay(q1).token }); assert.deepEqual(r.d.client, { store_id: "store-1", channel_key: "channel-key-1" });
P2.pays[q1] = { id: q1, status: "PAID", transactionId: "tx1", amount: { total: 180000, cancelled: 0 }, method: { type: "PaymentMethodCard" } };
const hookBody = JSON.stringify({ type: "Transaction.Paid", timestamp: new Date().toISOString(), data: { paymentId: q1, storeId: "store-1", transactionId: "tx1" } });
r = await call(null, { url: "http://x/functions/v1/pg?hook=h2", raw: hookBody, headers: { "webhook-id": "msg1", "webhook-timestamp": String(Math.floor(Date.now() / 1000)), "webhook-signature": "v1,AAAA" } });
assert.equal(r.s, 401, "서명이 틀린 웹훅은 거절"); assert.equal(PAID.length, 2);
const ts = String(Math.floor(Date.now() / 1000));
const sig = crypto.createHmac("sha256", Buffer.from("hooksecret")).update(`msg2.${ts}.${hookBody}`).digest("base64");
r = await call(null, { url: "http://x/functions/v1/pg?hook=h2", raw: hookBody, headers: { "webhook-id": "msg2", "webhook-timestamp": ts, "webhook-signature": "v1," + sig } });
assert.equal(r.d.ok, true); assert.equal(PAID.length, 3); assert.equal(PAID[2].booking_id, "c1");
r = await call({ action: "confirm", p: q1, t: pay(q1).token }); assert.equal(PAID.length, 3, "웹훅 뒤 손님 화면 확인이 와도 확정 1번");
r = await call({ action: "refund", code: "h2", booking_id: "c1", amount: 90000 }, { internal: true });
assert.equal(r.d.status, "done"); assert.deepEqual(P2.cancels[0], { id: q1, body: { amount: 90000, reason: "예약 취소", storeId: "store-1" } });
// 가상계좌 발급 상태
r = await call({ action: "create", code: "h2", booking_id: "c2", amount: 50000 }, { internal: true });
const q2 = r.d.id;
P2.pays[q2] = { id: q2, status: "VIRTUAL_ACCOUNT_ISSUED", amount: { total: 50000 }, method: { type: "PaymentMethodVirtualAccount", bank: "KOOKMIN", accountNumber: "1234", remitteeName: "포트원호텔", expiredAt: "2026-12-20T00:00:00Z" } };
r = await call({ action: "confirm", p: q2, t: pay(q2).token }); assert.equal(r.d.status, "waiting_deposit"); assert.equal(r.d.vbank.bank, "KOOKMIN");
console.log("포트원 V2 시험 통과");

// ===== 9. 포트원 V1(구 아임포트)
r = await call({ action: "set", code: "h3", admin: "adminpw3", provider: "portone_v1", imp_code: "imp12345", pg: "html5_inicis", client_key: "impkey", secret: "v1secret" });
assert.equal(r.d.ok, true);
r = await call({ action: "create", code: "h3", booking_id: "d1", amount: 70000 }, { internal: true });
const m1 = r.d.id;
P1.pays[m1] = { imp_uid: "imp_1", merchant_uid: m1, status: "paid", amount: 70000, cancel_amount: 0, pay_method: "card" };
r = await call({ imp_uid: "imp_1", merchant_uid: m1, status: "paid" }, { url: "http://x/functions/v1/pg?hook=h3" });
assert.equal(PAID.length, 4); assert.equal(PAID[3].booking_id, "d1");
r = await call({ action: "refund", code: "h3", booking_id: "d1", amount: 70000 }, { internal: true });
assert.equal(r.d.status, "done"); assert.equal(P1.cancels[0].merchant_uid, m1); assert.equal(P1.cancels[0].amount, 70000);
assert.equal(P1.tokens, 1, "토큰은 재사용");
console.log("포트원 V1 시험 통과");
console.log("PG 연결 서버 시험 모두 통과");
