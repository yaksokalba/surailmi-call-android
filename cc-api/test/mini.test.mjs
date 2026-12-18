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
console.log("미니 PMS 어댑터 시험 모두 통과");
