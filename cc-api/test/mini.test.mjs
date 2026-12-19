// 미니 PMS 어댑터 시험: node cc-api/test/mini.test.mjs  (필요: esbuild — 시험 때만 설치, ESBUILD_FROM 경로)
// 미니 PMS 서버는 가짜(fetch 흉내)로 두고, 콜센터 쪽 흐름(시험 시계 21시 경계·입금 확정은 PMS 확정 후에만)을 확인
import { createRequire } from "node:module";
import { fileURLToPath } from "node:url";
import path from "node:path";
import assert from "node:assert/strict";
const here = path.dirname(fileURLToPath(import.meta.url));
const require = createRequire(process.env.ESBUILD_FROM || here + "/");
const esbuild = require("esbuild");
const out = await esbuild.build({
  entryPoints: [path.join(here, "../index.ts")], bundle: true, write: false, format: "esm", platform: "node",
  plugins: [{ name: "fake", setup(b) { b.onResolve({ filter: /^npm:@supabase/ }, () => ({ path: path.join(here, "fake-supabase.js") })); } }],
});
globalThis.Deno = { env: { get: (k) => ({ SUPABASE_URL: "http://x", SUPABASE_SERVICE_ROLE_KEY: "k" }[k]) }, serve: (fn) => { globalThis.__h = fn; } };

// ---- 가짜 미니 PMS
const M = { now: 0, rooms: [{ id: 11, name: "201호", cap: 4, price: 220000 }], bookings: {}, events: new Set(), seq: 0, calls: [] };
const kstMs = (d, hm) => Date.parse(`${d}T${hm}:00+09:00`);
globalThis.fetch = async (url, init) => {
  if (!String(url).includes("/functions/v1/mini-pms")) return { text: async () => "", json: async () => ({}), ok: true };
  const b = JSON.parse(init.body); M.calls.push(b);
  let r;
  if (b.action === "info") r = { ok: true, rooms: M.rooms, now_ms: M.now };
  else if (b.action === "avail") r = { ok: true, rooms: M.rooms.map((x) => ({ ...x, total: x.price, free: !Object.values(M.bookings).some((k) => k.blocked && k.status !== "expired") })) };
  else if (b.action === "hold") { const no = "TH-" + ++M.seq; M.bookings[no] = { ...b, no, status: b.block ? "hold" : "request", total: 220000 }; r = { ok: true, no, total: 220000, blocked: b.block }; }
  else if (b.action === "pay") {
    if (M.events.has(b.event_id)) r = { ok: true, duplicate: true, result: "confirmed" };
    else { M.events.add(b.event_id); const k = M.bookings[b.no]; r = { ok: true, result: !k ? "review_unknown" : k.status === "expired" ? "review_expired" : b.amount !== k.total ? "review_amount" : (k.status = "confirmed") }; }
  }
  return { ok: true, json: async () => r, text: async () => JSON.stringify(r) };
};
await import("data:text/javascript;base64," + Buffer.from(out.outputFiles[0].text).toString("base64"));
const DB = globalThis.__DB;
DB.shops = [{ code: "t1", name: "테스트호텔", unit: "호", admin_code: "pw1234pw" }, { code: "p1", name: "프리메라", unit: "호", admin_code: "pw1234pw" }];
DB.cc_settings = [{ shop_code: "t1", pms: "mini" }, { shop_code: "p1", pms: "fake" }];
DB.cc_rooms = [{ id: 501, shop_code: "t1", name: "201호", active: true, cap_std: 2, cap_max: 4, price: 0, extra_person: 0 }];
DB.cc_bookings = []; DB.cc_nights = [];
const call = async (b, code = "t1") => { const r = await globalThis.__h(new Request("http://x", { method: "POST", body: JSON.stringify({ code, ...b }) })); return { s: r.status, d: await r.json() }; };

// 시험 창구는 mini 가게만
let r = await call({ action: "mini_probe", step: "avail", checkin: "2026-12-29" }, "p1"); assert.equal(r.s, 403, "운영 가게(fake)에서는 막힘");

// 빈 방: 미니 PMS 객실을 콜센터 객실 번호로 바꿔 돌려줌
r = await call({ action: "mini_probe", step: "avail", checkin: "2026-12-29", nights: 1, guests: 2 });
assert.equal(r.d.result.available[0].room_id, 501); assert.equal(r.d.result.available[0].total_text, "220,000원");

// 14:00 → 방 잡음, 3시간(17:00)까지
M.now = kstMs("2026-12-19", "14:00");
r = await call({ action: "mini_probe", step: "hold", room_id: 501, checkin: "2026-12-29", guest_name: "낮손님" });
let h = r.d.result; assert.equal(h.ok, true); assert.equal(h.room_blocked, true); assert.equal(h.hold_until_text, "17:00"); assert.match(h.note, /17:00까지 방을 잡아둔다/);
assert.equal(M.calls.at(-1).block, true); assert.equal(Date.parse(M.calls.at(-1).until), kstMs("2026-12-19", "17:00"));
const bDay = DB.cc_bookings.find((x) => x.id === h.booking_id); assert.equal(bDay.pms_ref, h.pms_no); assert.equal(bDay.pms_blocked, true);
assert.equal(DB.cc_nights.length, 0, "콜센터 자체 재고표(cc_nights)는 쓰지 않음");
bDay.id = "bday";   // 실제 DB는 uuid(문자열)

// 20:59 → 방 잡되 21:00까지만
M.now = kstMs("2026-12-19", "20:59");
r = await call({ action: "mini_probe", step: "hold", room_id: 501, checkin: "2026-12-30", guest_name: "경계손님" });
h = r.d.result; assert.equal(h.room_blocked, true); assert.equal(h.hold_until_text, "21:00");

// 21:01 → 방 안 잡음(접수만), 밤 안내
M.now = kstMs("2026-12-19", "21:01");
r = await call({ action: "mini_probe", step: "hold", room_id: 501, checkin: "2026-12-31", guest_name: "밤손님" });
h = r.d.result; assert.equal(h.room_blocked, false); assert.equal(h.hold_until_text, ""); assert.match(h.note, /밤\(21~09시\)이라 방을 잡아두지 않는다/);
assert.equal(M.calls.at(-1).block, false);
const bNight = DB.cc_bookings.find((x) => x.id === h.booking_id); assert.equal(bNight.pms_blocked, false);
bNight.id = "bnight";

// 입금 확정: PMS가 확정해야 콜센터도 확정, 같은 이벤트 재전송은 1회
r = await call({ action: "mini_probe", step: "pay", booking_id: bDay.id, event_id: "e1" });
assert.equal(r.d.pms.ok, true); assert.equal(r.d.cc_status, "paid");
r = await call({ action: "mini_probe", step: "pay", booking_id: bDay.id, event_id: "e1" }); assert.equal(r.d.pms.ok, true);
M.bookings[bNight.pms_ref].status = "expired";
r = await call({ action: "mini_probe", step: "pay", booking_id: bNight.id, event_id: "e2" });
assert.equal(r.d.pms.result, "review_expired"); assert.equal(r.d.cc_status, "hold", "PMS가 거절하면 콜센터도 확정 안 함");

// 예약폰 입금 문자 자동 확인 경로도 PMS 확정을 거침
DB.fcm_tokens = [{ shop_code: "t1", token: "tk", name: "예약" }]; DB.cc_roles = [{ shop_code: "t1", name: "예약", role: "reserve" }];
DB.cc_deposits = []; DB.cc_sms = []; DB.cc_msgs = [];
const bD = { id: "bd1", shop_code: "t1", room_id: 501, checkin: "2027-01-05", nights: 1, guests: 2, guest_name: "홍길동", total: 220000, status: "hold", lang: "ko", phone: "01000000000", created_at: new Date().toISOString(), cc_rooms: { name: "201호" }, pms_ref: "TH-X" };
M.bookings["TH-X"] = { no: "TH-X", status: "expired", total: 220000 };
DB.cc_bookings.push(bD);
r = await call({ action: "staff_deposit", token: "tk", id: "sms1", amount: 220000, names: ["홍길동"] });
assert.equal(r.d.pms, "review_expired"); assert.equal(bD.status, "hold", "PMS 만료 → 자동 확정 안 함");
assert.ok(DB.cc_msgs.find((x) => x.text.startsWith("[입금 확인 필요·PMS 확정 안 됨]")));
assert.equal(DB.cc_nights.length, 0);
M.bookings["TH-X"].status = "hold";
r = await call({ action: "staff_deposit", token: "tk", id: "sms2", amount: 220000, names: ["홍길동"] });
assert.equal(r.d.matched, true); assert.equal(bD.status, "paid"); assert.ok(M.events.has("dep-sms2"));
// 취소: PMS가 환불 예정액을 주고 그 금액으로 취소 → 콜센터는 '직접 취소'로 표시
M.bookings["TH-C"] = { no: "TH-C", status: "confirmed", total: 220000 };
const origFetch = globalThis.fetch;
globalThis.fetch = async (url, init) => {
  const b = JSON.parse(init.body);
  if (String(url).includes("mini-pms") && b.action === "quote") return { ok: true, json: async () => ({ ok: true, pct: 100, amount: 220000 }) };
  if (String(url).includes("mini-pms") && b.action === "cancel") { M.calls.push(b); return { ok: true, json: async () => ({ ok: true, refund_amount: b.agree, refund: { status: "done" } }) }; }
  return origFetch(url, init);
};
DB.cc_bookings.push({ id: "bc1", shop_code: "t1", room_id: 501, checkin: "2027-01-10", nights: 1, guests: 2, guest_name: "취소손님", total: 220000, status: "paid", pms_ref: "TH-C", created_at: new Date().toISOString() });
r = await call({ action: "mini_probe", step: "cancel", booking_id: "bc1" });
assert.equal(r.d.pms.ok, true); assert.equal(r.d.pms.refund_amount, 220000); assert.equal(r.d.cc_status, "canceled"); assert.equal(r.d.canceled_by, "staff");
assert.equal(M.calls.at(-1).agree, 220000, "환불 예정액에 동의한 금액으로 취소 요청");
r = await call({ action: "mini_probe", step: "cancel", booking_id: "bc1", agree: 1000 });
assert.equal(r.d.pms.result, "quote_changed", "예정액과 다른 동의 금액이면 취소 안 함");
// 카운터 취소 확인 창: 먼저 환불 예정액 조회 → 그 금액으로 취소 / 금액이 바뀌면 거절
DB.cc_bookings.push({ id: "bc2", shop_code: "t1", room_id: 501, checkin: "2027-01-11", nights: 1, guests: 2, guest_name: "카운터손님", total: 220000, status: "paid", pms_ref: "TH-C", created_at: new Date().toISOString() });
r = await call({ action: "cancel_quote", bookingId: "bc2", admin: "pw1234pw" });
assert.equal(r.d.ok, true); assert.equal(r.d.pms, true); assert.equal(r.d.amount, 220000); assert.equal(r.d.pct, 100);
r = await call({ action: "cancel", bookingId: "bc2", agree: 1000, admin: "pw1234pw" });
assert.equal(r.s, 409); assert.equal(r.d.result, "quote_changed"); assert.equal(r.d.quote.amount, 220000, "바뀐 예정액을 돌려줌");
assert.equal(DB.cc_bookings.find((x) => x.id === "bc2").status, "paid", "금액이 다르면 취소 안 함");
r = await call({ action: "cancel", bookingId: "bc2", agree: 220000, admin: "pw1234pw" });
assert.equal(r.d.ok, true); assert.equal(r.d.pms.refund_amount, 220000); assert.equal(DB.cc_bookings.find((x) => x.id === "bc2").status, "canceled");
r = await call({ action: "cancel_quote", bookingId: "bc2", admin: "pw1234pw" });
assert.equal(r.s, 409, "이미 취소된 예약은 예정액 조회 안 함");
r = await call({ action: "cancel_quote", bookingId: "bc2" });
assert.equal(r.s, 403, "관리자 비밀번호 없으면 거절");
globalThis.fetch = origFetch;
console.log("미니 PMS 어댑터 시험 모두 통과");

// ---------- 자비스 v23 지적 시험 (운영 흐름: fake PMS 가게 p1)
{
  DB.fcm_tokens.push({ shop_code: "p1", token: "tp", name: "예약폰" }); DB.cc_roles.push({ shop_code: "p1", name: "예약폰", role: "reserve" });
  const room = { name: "108동" };
  const mk = (o) => ({ id: "j" + Math.random().toString(36).slice(2, 8), shop_code: "p1", room_id: 6, checkin: "2027-01-20", nights: 1, guests: 2, total: 150000, status: "hold", lang: "ko", phone: "01011112222", created_at: new Date().toISOString(), cc_rooms: room, ...o });
  const dep = (o) => call({ action: "staff_deposit", token: "tp", id: "jd" + Math.random().toString(36).slice(2, 8), amount: 150000, ...o }, "p1");
  const smsFor = (b) => DB.cc_sms.filter((x) => x.booking_id === b.id && String(x.text).includes("확정되었습니다")).length;

  // (1) 직접 취소 후 늦게 온 입금 → 되살리지 않음 / 만료 취소는 방이 비면 확정(기존 정책)
  const c1 = mk({ guest_name: "김직접", status: "canceled", canceled_by: "staff" }); DB.cc_bookings.push(c1);
  let d = await dep({ names: ["김직접"] });
  assert.equal(d.d.matched, false); assert.equal(c1.status, "canceled", "직접 취소한 예약은 입금이 와도 자동 확정 안 함"); assert.equal(smsFor(c1), 0);
  assert.ok(DB.cc_msgs.find((x) => x.text.includes("김직접") && x.text.startsWith("[입금 확인 필요·직접 취소된 예약]")), "사장님께 확인 요청");
  assert.equal(DB.cc_deposits.find((x) => x.name === "김직접").status, "staff_canceled");
  const c2 = mk({ guest_name: "이만료", status: "canceled", canceled_by: "expire", checkin: "2027-01-21" }); DB.cc_bookings.push(c2);
  d = await dep({ names: ["이만료"] }); assert.equal(d.d.matched, true); assert.equal(c2.status, "paid", "만료로 취소된 건은 방이 비면 확정(기존 정책 유지)");

  // (2) 이름 일부 일치: '가나' 입금 ↔ '가나다' 예약 → 현재 정책은 자동 확정 (은행이 이름을 잘라 보내는 경우 대비). 결과만 기록
  const p2 = mk({ guest_name: "가나다", checkin: "2027-01-22", total: 151000 }); DB.cc_bookings.push(p2);
  d = await dep({ names: ["가나"], amount: 151000 });
  assert.equal(d.d.matched, true); assert.equal(p2.status, "paid", "이름 일부 일치는 확정(사장님 결정)");
  const pm = DB.cc_msgs.find((x) => x.text.startsWith("[예약 확정·이름 확인 필요]") && x.text.includes("'가나'") && x.text.includes("'가나다'"));
  assert.ok(pm, "이름 일부 일치면 확정 알림에 확인 요청을 함께 보냄");
  const before = DB.cc_msgs.length;
  const p3 = mk({ guest_name: "정확해", checkin: "2027-01-25", total: 154000 }); DB.cc_bookings.push(p3);
  d = await dep({ names: ["정확해"], amount: 154000 });
  const okMsg = DB.cc_msgs.slice(before).find((x) => x.text.includes("정확해") && x.text.startsWith("[예약 확정]"));
  assert.ok(okMsg && !okMsg.text.includes("이름 일부만"), "이름이 정확히 같으면 일반 확정 알림");

  // (3) 저장 실패 → 확정 문자 0건, 사장님께 알림
  const s3 = mk({ guest_name: "박저장", checkin: "2027-01-23", total: 152000 }); DB.cc_bookings.push(s3);
  globalThis.__failUpdate = "cc_bookings";
  d = await dep({ names: ["박저장"], amount: 152000 });
  globalThis.__failUpdate = null;
  assert.equal(d.d.saved, false); assert.equal(smsFor(s3), 0, "저장 실패면 확정 문자 0건");
  assert.ok(DB.cc_msgs.find((x) => x.text.startsWith("[입금 확인 필요·저장 실패]") && x.text.includes("박저장")));
  assert.equal(DB.cc_deposits.find((x) => x.booking_id === s3.id).status, "db_error");

  // (4) 정상 입금 중복 수신: 같은 문자 2번 + 다른 폰이 보낸 같은 입금(다른 id) 동시 → 확정 1건, 확정 문자 1건
  const n4 = mk({ guest_name: "최중복", checkin: "2027-01-24", total: 153000 }); DB.cc_bookings.push(n4);
  const same = "jdup" + Date.now();
  const rs = await Promise.all([dep({ id: same, names: ["최중복"], amount: 153000 }), dep({ id: same, names: ["최중복"], amount: 153000 }), dep({ names: ["최중복"], amount: 153000 })]);
  assert.equal(n4.status, "paid"); assert.equal(smsFor(n4), 1, "확정 문자 1건");
  assert.equal(rs.filter((x) => x.d.matched === true && x.d.saved !== false).length, 1, "확정 처리 1건");
  console.log("자비스 v23 지적 시험 통과 (직접 취소 후 지연 입금·저장 실패·중복 입금)");
}

// ---------- 테스트 호텔 처음 비밀번호 정하기 (testhotel 전용, 한 번만)
{
  DB.shops.push({ code: "testhotel", name: "테스트 호텔(가상)", unit: "호" });
  let r = await call({ action: "cc_firstpw", check: true }, "t1");
  assert.equal(r.d.available, false, "다른 가게는 사용 불가");
  r = await call({ action: "cc_firstpw", pw: "newpass99" }, "p1");
  assert.equal(r.d.available, false, "실제 가게는 비밀번호를 새로 못 정함");
  r = await call({ action: "cc_firstpw", check: true }, "testhotel");
  assert.equal(r.d.available, true);
  r = await call({ action: "cc_firstpw", pw: "123" }, "testhotel");
  assert.equal(r.s, 400, "너무 짧은 비밀번호 거절");
  r = await call({ action: "cc_firstpw", pw: "newpass99" }, "testhotel");
  assert.equal(r.d.ok, true);
  const sh = DB.shops.find((x) => x.code === "testhotel");
  assert.ok(String(sh.admin_hash).startsWith("pbkdf2$150000$"), "평문 아닌 해시로 저장");
  r = await call({ action: "cc_firstpw", pw: "other999" }, "testhotel");
  assert.equal(r.d.available, false, "한 번 정하면 다시 못 정함");
  r = await call({ action: "config", admin: "newpass99" }, "testhotel");
  assert.equal(r.d.ok, true, "정한 비밀번호로 로그인");
  r = await call({ action: "config", admin: "wrong999" }, "testhotel");
  assert.equal(r.s, 403);
  console.log("테스트 호텔 처음 비밀번호 시험 통과");
}
