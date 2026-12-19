// 콜센터 ↔ PG 흐름 시험: ESBUILD_FROM=/tmp/eb/ node cc-api/test/pgflow.test.mjs
// pg 함수는 가짜(fetch 흉내). 확인: 결제 안내가 PG 링크로 감 · 결제 완료 알림으로 예약 확정(1번만) · 이상한 결제는 사장님 확인
//       · 취소 시 PG 환불(카드 / 가상계좌는 환불 계좌 필요, 그 전엔 PMS·예약 모두 그대로) · 결제 전 취소는 링크만 닫음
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
  plugins: [{ name: "fake", setup(b) { b.onResolve({ filter: /^npm:@supabase/ }, () => ({ path: path.join(here, "fake-supabase.js") })); } }],
});
const SRK = "srk-test";
globalThis.Deno = { env: { get: (k) => ({ SUPABASE_URL: "http://x", SUPABASE_SERVICE_ROLE_KEY: SRK }[k]) }, serve: (fn) => { globalThis.__h = fn; } };
const PG = { has: { p1: "toss" }, calls: [], paid: {}, refunds: [] };
const M = { cancels: [] };
globalThis.fetch = async (url, init = {}) => {
  url = String(url); const b = init.body ? JSON.parse(init.body) : {};
  const R = (o) => ({ ok: true, status: 200, json: async () => o, text: async () => JSON.stringify(o) });
  if (url.endsWith("/functions/v1/pg")) {
    assert.equal(init.headers.Authorization, "Bearer " + SRK, "pg 는 서버 열쇠로만 부름");
    PG.calls.push(b);
    if (b.action === "has") return R({ ok: true, has: !!PG.has[b.code], provider: PG.has[b.code] ?? "" });
    if (b.action === "create") return R({ ok: true, id: "pay-" + b.booking_id, url: `https://pay.example/?p=pay-${b.booking_id}&t=tok` });
    if (b.action === "status") return R({ ok: true, paid: PG.paid[b.booking_id] ?? null });
    if (b.action === "refund") { PG.refunds.push(b); return R({ ok: true, refunded: b.amount, status: b.amount ? "done" : "no_payment" }); }
  }
  if (url.endsWith("/functions/v1/mini-pms")) {
    if (b.action === "quote") return R({ ok: true, amount: 110000, pct: 50, days_before: 2 });
    if (b.action === "cancel") { M.cancels.push(b); return R({ ok: true, refund_amount: b.agree, refund: { status: "done" } }); }
    if (b.action === "pay") return R({ ok: true, result: "confirmed" });
  }
  return R({});
};
await import("data:text/javascript;base64," + Buffer.from(out.outputFiles[0].text).toString("base64"));
const DB = globalThis.__DB; globalThis.__nightsUnique = true;
DB.shops = [{ code: "p1", name: "가상펜션", unit: "호", admin_code: "pw1234pw" }, { code: "t1", name: "테스트호텔", unit: "호", admin_code: "pw1234pw" }];
DB.cc_settings = [{ shop_code: "p1", pms: "fake", pay_bank: "국민", pay_account: "123", pay_holder: "가상" }, { shop_code: "t1", pms: "mini" }];
DB.cc_rooms = [{ id: 7, shop_code: "p1", name: "101호", active: true, cap_std: 2, cap_max: 4, price: 150000, extra_person: 0 }, { id: 8, shop_code: "t1", name: "201호", active: true, cap_std: 2, cap_max: 4, price: 0, extra_person: 0 }];
DB.cc_bookings = []; DB.cc_nights = []; DB.cc_sms = []; DB.cc_msgs = []; DB.cc_deposits = [];
const call = async (b, code = "p1", headers = {}) => { const r = await globalThis.__h(new Request("http://x", { method: "POST", headers, body: JSON.stringify({ code, ...b }) })); return { s: r.status, d: await r.json() }; };
const sess = "sess-" + "x".repeat(40);
DB.cc_calls = [{ id: "c1", shop_code: "p1", line: "reserve", started_at: new Date().toISOString(), sess_hash: crypto.createHash("sha256").update(sess).digest("hex") }];
const bk = (o) => { const b = { id: "bk" + Math.random().toString(36).slice(2, 7), shop_code: "p1", room_id: 7, checkin: "2027-02-01", nights: 1, guests: 2, guest_name: "홍길동", total: 150000, status: "hold", lang: "ko", phone: "01011112222", hold_until: new Date(Date.now() + 3600_000).toISOString(), created_at: new Date().toISOString(), cc_rooms: { name: "101호" }, ...o }; DB.cc_bookings.push(b); return b; };
const msg = (pre) => DB.cc_msgs.filter((m) => m.text.startsWith(pre));

// 1. PG 연결된 가게: 결제 안내가 계좌 대신 PG 결제 링크로, 입금자명 없어도 됨
const b1 = bk({ guest_name: null });
let r = await call({ action: "tool", callId: "c1", sess, name: "send_payment_info", args: { booking_id: b1.id, phone: "010-1111-2222" } });
assert.notEqual(r.d.result.reason, "no_name", "PG 결제는 입금자명 안 물어봄");
const link = PG.calls.find((c) => c.action === "create");
assert.equal(link.amount, 150000); assert.equal(link.booking_id, b1.id); assert.equal(link.phone, "01011112222");
const sms = DB.cc_sms.find((s) => s.booking_id === b1.id);
assert.ok(sms.text.includes("https://pay.example/?p=pay-" + b1.id) && sms.text.includes("카드 또는 가상계좌") && !sms.text.includes("123"), "문자에 결제 링크, 계좌번호는 없음");
assert.ok(msg("[결제 링크 발송]").length === 1);
// PG 없는 가게(t1)는 card 요청 시 기존처럼 '준비 중'
DB.cc_calls.push({ id: "c2", shop_code: "t1", line: "reserve", started_at: new Date().toISOString(), sess_hash: DB.cc_calls[0].sess_hash });
const bt = bk({ shop_code: "t1", room_id: 8, pms_ref: "TH-1" });
r = await call({ action: "tool", callId: "c2", sess, name: "send_payment_info", args: { booking_id: bt.id, method: "card" } }, "t1");
assert.equal(r.d.result.reason, "card_not_ready");

// 2. 결제 완료 알림 → 예약 확정 + 손님 확정 문자, 같은 결제가 또 와도 1번만 / 서버 열쇠 없으면 거절
r = await call({ action: "pg_paid", booking_id: b1.id, payment_id: "pay-" + b1.id, amount: 150000, method: "card" });
assert.equal(r.s, 403, "pg 함수 말고는 결제 완료를 못 알림");
const auth = { authorization: "Bearer " + SRK };
r = await call({ action: "pg_paid", booking_id: b1.id, payment_id: "pay-" + b1.id, amount: 150000, method: "card" }, "p1", auth);
assert.equal(r.d.matched, true); assert.equal(b1.status, "paid");
assert.equal(DB.cc_nights.filter((n) => n.booking_id === b1.id).length, 1, "방 잡음");
assert.ok(DB.cc_sms.some((s) => s.booking_id === b1.id && s.text.includes("확정되었습니다") && s.text.includes("카드 결제")));
assert.ok(msg("[예약 확정] 카드 결제 자동 확인").length === 1);
r = await call({ action: "pg_paid", booking_id: b1.id, payment_id: "pay-" + b1.id, amount: 150000, method: "card" }, "p1", auth);
assert.equal(r.d.dup, true); assert.equal(DB.cc_sms.filter((s) => s.booking_id === b1.id && s.text.includes("확정되었습니다")).length, 1, "확정 문자 1번");

// 3. 이상한 결제는 확정하지 않고 사장님 확인: 금액 다름 / 이미 취소된 예약 / 방 충돌
const b2 = bk({ checkin: "2027-02-05" });
r = await call({ action: "pg_paid", booking_id: b2.id, payment_id: "pay-x2", amount: 1000, method: "card" }, "p1", auth);
assert.equal(r.d.review, "amount"); assert.equal(b2.status, "hold");
const b3 = bk({ checkin: "2027-02-06", status: "canceled" });
r = await call({ action: "pg_paid", booking_id: b3.id, payment_id: "pay-x3", amount: 150000, method: "vbank" }, "p1", auth);
assert.equal(r.d.review, "not_hold"); assert.ok(msg("[결제 확인 필요] 가상계좌").some((m) => m.text.includes("이미 취소·만료된 예약")));
const b4 = bk({ checkin: "2027-02-01" });   // b1 과 같은 방·같은 날
r = await call({ action: "pg_paid", booking_id: b4.id, payment_id: "pay-x4", amount: 150000, method: "card" }, "p1", auth);
assert.equal(r.d.review, "conflict"); assert.equal(b4.status, "hold");

// 4. 취소: PG로 결제된 예약
PG.paid[b1.id] = { id: "pay-" + b1.id, amount: 150000, method: "card", refunded: 0, refundable: 150000 };
r = await call({ action: "cancel_quote", bookingId: b1.id, admin: "pw1234pw" });
assert.deepEqual(r.d.pg, { method: "card", refundable: 150000, banks: [] }, "취소 창에 PG 환불 가능액 표시");
r = await call({ action: "cancel", bookingId: b1.id, admin: "pw1234pw" });
assert.equal(r.d.error, "refund_amount_required"); assert.equal(b1.status, "paid", "PMS 없는 가게는 환불액을 정해야 취소");
r = await call({ action: "cancel", bookingId: b1.id, admin: "pw1234pw", refund: 150000 });
assert.equal(r.d.ok, true); assert.equal(b1.status, "canceled"); assert.equal(PG.refunds.at(-1).amount, 150000); assert.equal(PG.refunds.at(-1).booking_id, b1.id);
// 가상계좌 + PMS(mini): 환불 계좌 없으면 PMS도 예약도 그대로
const bv = bk({ shop_code: "t1", room_id: 8, pms_ref: "TH-9", status: "paid", total: 220000 });
PG.paid[bv.id] = { id: "pay-v", amount: 220000, method: "vbank", refunded: 0, refundable: 220000 };
r = await call({ action: "cancel", bookingId: bv.id, admin: "pw1234pw", agree: 110000 }, "t1");
assert.equal(r.d.error, "need_refund_account"); assert.equal(M.cancels.length, 0, "PMS 취소 안 함"); assert.equal(bv.status, "paid");
r = await call({ action: "cancel", bookingId: bv.id, admin: "pw1234pw", agree: 110000, refund_account: { bank: "88", number: "110123456789", holder: "홍길동" } }, "t1");
assert.equal(r.d.ok, true); assert.equal(M.cancels.length, 1); assert.equal(bv.status, "canceled");
assert.equal(PG.refunds.at(-1).amount, 110000, "PMS가 정한 예정액만큼 PG 환불"); assert.equal(PG.refunds.at(-1).refund_account.holder, "홍길동");
// 결제 전 취소 → 링크만 닫음
const b5 = bk({ checkin: "2027-02-10" });
r = await call({ action: "cancel", bookingId: b5.id, admin: "pw1234pw" });
assert.equal(r.d.ok, true); assert.equal(PG.refunds.at(-1).amount, 0); assert.equal(PG.refunds.at(-1).booking_id, b5.id);
console.log("콜센터 ↔ PG 흐름 시험 모두 통과");
