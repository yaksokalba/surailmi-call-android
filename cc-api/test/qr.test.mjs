// QR 손님 요청 시험: node cc-api/test/qr.test.mjs  (필요: esbuild — 시험 때만 설치)
import { createRequire } from "node:module";
import { fileURLToPath } from "node:url";
import path from "node:path";
import assert from "node:assert/strict";
const here = path.dirname(fileURLToPath(import.meta.url));
const require = createRequire(process.env.ESBUILD_FROM || here + "/");
const esbuild = require("esbuild");
const out = await esbuild.build({
  entryPoints: [path.join(here, "../index.ts")], bundle: true, write: false, format: "esm", platform: "node",
  plugins: [{ name: "fake", setup(b) {
    b.onResolve({ filter: /^npm:@supabase/ }, () => ({ path: path.join(here, "fake-supabase.js") }));
  } }],
});
globalThis.Deno = { env: { get: (k) => ({ SUPABASE_URL: "http://x", SUPABASE_SERVICE_ROLE_KEY: "k" }[k]) }, serve: (fn) => { globalThis.__h = fn; } };
globalThis.fetch = async () => ({ text: async () => "", ok: true });
await import("data:text/javascript;base64," + Buffer.from(out.outputFiles[0].text).toString("base64"));
const DB = globalThis.__DB;
DB.shops = [{ code: "p1", name: "프리메라", unit: "호", admin_code: "pw1234pw" }];
DB.cc_rooms = [
  { id: 1, shop_code: "p1", name: "A동", label: "302", active: true, qr_on: true, qr_token: null },
  { id: 2, shop_code: "p1", name: "풀빌라B", label: "", active: true, qr_on: true, qr_token: null },
];
const call = async (b) => { const r = await globalThis.__h(new Request("http://x", { method: "POST", body: JSON.stringify({ code: "p1", ...b }) })); return { s: r.status, d: await r.json() }; };

// 관리자: 항목 시드 + 객실 열쇠 생성
let r = await call({ action: "cc_qr_get", admin: "틀림" }); assert.equal(r.s, 403);
r = await call({ action: "cc_qr_get", admin: "pw1234pw" }); assert.equal(r.s, 200);
assert.equal(r.d.items.length, 7); assert.equal(r.d.rooms.length, 2);
const [t1, t2] = r.d.rooms.map((x) => x.token); assert.ok(t1.length >= 12 && t1 !== t2);
assert.equal(r.d.rooms[0].text, "302호"); assert.equal(r.d.rooms[1].text, "풀빌라B");
r = await call({ action: "cc_qr_get", admin: "pw1234pw" }); assert.equal(r.d.items.length, 7, "시드 중복 없음"); assert.equal(r.d.rooms[0].token, t1, "열쇠 유지");

// 손님: 정보
r = await call({ action: "qr_info", t: "엉터리엉터리엉터리엉터리" }); assert.equal(r.s, 403);
r = await call({ action: "qr_info", t: t1 }); assert.equal(r.s, 200);
assert.equal(r.d.room, "302호"); assert.equal(r.d.items.length, 7); assert.equal(r.d.items[0].n.en, "Towels"); assert.equal(r.d.last, null);

// 요청 (수량은 최대 6으로 제한, 모르는 항목 무시)
r = await call({ action: "qr_request", t: t1, lang: "en", memo: "Need it quickly", items: [{ key: "towel", qty: 99 }, { key: "cleaning" }, { key: "nope", qty: 1 }] });
assert.equal(r.s, 200); const id1 = r.d.id;
const m = DB.cc_msgs.find((x) => x.id === id1);
assert.equal(m.text, "[투숙객 요청] 302호 수건 6개, 청소 · 메모: Need it quickly [EN]"); assert.equal(m.kind, "req"); assert.equal(m.room_id, 1);
r = await call({ action: "qr_request", t: t1, lang: "ko", items: [] }); assert.equal(r.s, 400);

// 상태: 접수됨 → 직원 확인
r = await call({ action: "qr_status", t: t1, id: id1 }); assert.deepEqual([r.d.found, r.d.acked], [true, false]);
m.acked_by = "민수"; m.acked_at = new Date().toISOString();
r = await call({ action: "qr_status", t: t1, id: id1 }); assert.deepEqual([r.d.acked, r.d.by], [true, "민수"]);
r = await call({ action: "qr_status", t: t2, id: id1 }); assert.equal(r.d.found, false, "다른 객실은 못 봄");
r = await call({ action: "qr_info", t: t1 }); assert.equal(r.d.last.by, "민수");

// 횟수 제한 없음: 연속 10번도 모두 통과
for (let i = 0; i < 10; i++) { r = await call({ action: "qr_request", t: t1, lang: "ko", items: [{ key: "pillow", qty: 1 }] }); assert.equal(r.s, 200); }
r = await call({ action: "qr_request", t: t2, lang: "ko", items: [{ key: "towel", qty: 1 }] }); assert.equal(r.s, 200);
assert.ok(DB.cc_msgs.find((x) => x.text.startsWith("[투숙객 요청] 풀빌라B")));


// 1:1 채팅
r = await call({ action: "qr_chat_send", t: "엉터리엉터리엉터리엉터리", text: "hi" }); assert.equal(r.s, 403);
r = await call({ action: "qr_chat_send", t: t1, text: "   " }); assert.equal(r.s, 400);
r = await call({ action: "qr_chat_send", t: t1, lang: "en", text: "How much is a beer?" }); assert.equal(r.s, 200); const c1 = r.d.id; assert.ok(c1);
r = await call({ action: "qr_chat_send", t: t1, lang: "ko", text: "그리고 얼음도요" }); assert.equal(r.s, 200);
r = await call({ action: "qr_chat_send", t: t2, lang: "ko", text: "수영장 몇시까지?" }); assert.equal(r.s, 200);
r = await call({ action: "cc_chat_list", admin: "틀림" }); assert.equal(r.s, 403);
r = await call({ action: "cc_chat_list", admin: "pw1234pw" });
assert.equal(r.d.waiting, 3); assert.equal(r.d.rooms.find((x) => x.room_id === 1).waiting, 2); assert.equal(r.d.rooms.find((x) => x.room_id === 1).room, "302호");
r = await call({ action: "cc_chat_get", admin: "pw1234pw", room_id: 1 }); assert.deepEqual(r.d.msgs.map((x) => x.who), ["guest", "guest"]);
r = await call({ action: "cc_chat_send", admin: "pw1234pw", room_id: 1, text: "맥주는 5,000원입니다" }); assert.equal(r.s, 200);
r = await call({ action: "cc_chat_send", admin: "pw1234pw", room_id: 99, text: "x" }); assert.equal(r.s, 400, "없는 객실");
r = await call({ action: "cc_chat_list", admin: "pw1234pw" });
assert.equal(r.d.rooms.find((x) => x.room_id === 1).waiting, 0, "직원이 답하면 대기 0"); assert.equal(r.d.waiting, 1);
r = await call({ action: "qr_chat_poll", t: t1, after: 0 }); assert.deepEqual(r.d.msgs.map((x) => x.who), ["guest", "guest", "staff"]);
const lastId = r.d.msgs[2].id;
r = await call({ action: "qr_chat_poll", t: t1, after: lastId }); assert.equal(r.d.msgs.length, 0);
r = await call({ action: "qr_chat_poll", t: t2, after: 0 }); assert.equal(r.d.msgs.length, 1, "다른 객실 대화는 안 보임");
for (let i = 0; i < 10; i++) { r = await call({ action: "qr_chat_send", t: t1, lang: "ko", text: "m" + i }); assert.equal(r.s, 200); }
DB.cc_chat.find((x) => x.id === c1).created_at = new Date(Date.now() - 13 * 3600e3).toISOString();
r = await call({ action: "qr_chat_poll", t: t1, after: 0 }); assert.ok(!r.d.msgs.find((x) => x.id === c1), "12시간 지난 대화는 손님에게 안 보임");
DB.cc_chat.find((x) => x.id === c1).created_at = new Date(Date.now() - 8 * 86400e3).toISOString();
await call({ action: "cc_chat_list", admin: "pw1234pw" }); assert.ok(!DB.cc_chat.find((x) => x.id === c1), "7일 지난 대화 삭제");
{
  const rr = await call({ action: "qr_chat_send", t: t2, lang: "ko", text: "읽음시험" }); assert.equal(rr.s, 200);
  const gid = rr.d.id;
  let p = await call({ action: "qr_chat_poll", t: t2, after: 0 }); assert.ok(!p.d.read_ids.includes(gid), "카운터가 보기 전엔 읽음 아님");
  let g = await call({ action: "cc_chat_get", admin: "pw1234pw", room_id: 2 }); assert.ok(g.d.msgs.find((x) => x.id === gid));
  p = await call({ action: "qr_chat_poll", t: t2, after: 0 }); assert.ok(p.d.read_ids.includes(gid), "카운터가 읽으면 손님 화면에 읽음");
  await call({ action: "cc_chat_send", admin: "pw1234pw", room_id: 2, text: "답장" });
  g = await call({ action: "cc_chat_get", admin: "pw1234pw", room_id: 2 });
  const sid = g.d.msgs.find((x) => x.who === "staff").id; assert.ok(!g.d.read_ids.includes(sid), "손님이 보기 전엔 안 읽음");
  await call({ action: "qr_chat_poll", t: t2, after: 0 });
  g = await call({ action: "cc_chat_get", admin: "pw1234pw", room_id: 2, after: 9999 }); assert.ok(g.d.read_ids.includes(sid), "손님이 읽으면 카운터에 읽음");
}


// 채팅은 카운터만 알림: 헤이콜 폰 알람(cc_msgs)은 만들지 않음
{
  const cm = DB.cc_msgs.find((x) => x.text.startsWith("[채팅] 302호 · How much is a beer?"));
  assert.ok(cm && cm.kind === "req" && cm.room_id === undefined, "카운터폰 알람 기록(방 번호 없이)");
  r = await call({ action: "cc_setrole", admin: "pw1234pw", name: "카운터", role: "counter" }); assert.equal(r.s, 200);
  assert.equal(DB.cc_roles.find((x) => x.name === "카운터").role, "counter");
  r = await call({ action: "cc_chat_get", admin: "pw1234pw", room_id: 1 });
  assert.ok(DB.cc_msgs.filter((x) => x.text.startsWith("[채팅] 302호")).every((x) => x.acked_by === "카운터"), "대화를 열면 카운터폰 알람 해제");
  assert.ok(!DB.cc_msgs.find((x) => x.text.startsWith("[채팅] 객실2") && x.acked_by), "다른 객실 알람은 그대로");
}
r = await call({ action: "qr_info", t: t1 }); assert.ok(!r.d.last || !r.d.last.text.startsWith("[채팅]"), "채팅이 이전 요청에 섞이지 않음");

// 기기 등록: 비밀번호 1번 → 보기·답장은 비밀번호 없이, 수정은 비밀번호
r = await call({ action: "cc_devlogin", admin: "틀림" }); assert.equal(r.s, 403);
r = await call({ action: "cc_devlogin", admin: "pw1234pw" }); assert.equal(r.s, 200); const dev = r.d.dev; assert.ok(dev.length >= 64);
r = await call({ action: "cc_log", dev }); assert.equal(r.s, 200);
r = await call({ action: "cc_chat_list", dev }); assert.equal(r.s, 200);
r = await call({ action: "cc_chat_send", dev, room_id: 1, text: "기기 답장" }); assert.equal(r.s, 200);
r = await call({ action: "cc_setrole", dev, name: "x", role: "guest" }); assert.equal(r.s, 403, "수정은 비밀번호 필요");
r = await call({ action: "cc_qr_get", dev }); assert.equal(r.s, 403, "QR 관리는 비밀번호 필요");
r = await call({ action: "pay", dev, bookingId: "x" }); assert.equal(r.s, 403, "입금 확인은 비밀번호 필요");
r = await call({ action: "cc_log", dev: "x".repeat(64) }); assert.equal(r.s, 403); assert.equal(r.d.error, "device");
for (let i = 0; i < 8; i++) await call({ action: "cc_log", dev: "y".repeat(64) });
assert.ok(!DB.shops[0].admin_locked_until, "틀린 기기 열쇠는 비밀번호 잠금에 안 셈");
r = await call({ action: "cc_log" }); assert.equal(r.s, 403); assert.ok(!DB.shops[0].admin_locked_until && !DB.shops[0].admin_fails, "비밀번호 안 보낸 요청은 횟수에 안 셈");
r = await call({ action: "cc_log", dev, admin: undefined }); assert.equal(r.s, 200);
r = await call({ action: "cc_devout", dev }); assert.equal(r.s, 200);
r = await call({ action: "cc_log", dev }); assert.equal(r.s, 403, "해제된 기기");
r = await call({ action: "cc_devlogin", admin: "pw1234pw" }); const dev2 = r.d.dev;
r = await call({ action: "cc_devrevokeall", dev: dev2 }); assert.equal(r.s, 403, "전체 해제는 비밀번호");
r = await call({ action: "cc_devrevokeall", admin: "pw1234pw" }); assert.equal(r.s, 200);
r = await call({ action: "cc_log", dev: dev2 }); assert.equal(r.s, 403);

// 관리자: 항목 추가/삭제, 객실 끄기·열쇠 교체
r = await call({ action: "cc_qr_items_save", admin: "pw1234pw", items: [{ key: "towel", kind: "qty", max_qty: 3, name_ko: "수건" }, { name_ko: "생수", kind: "qty", max_qty: 5, name_en: "Water" }] }); assert.equal(r.s, 200);
r = await call({ action: "cc_qr_get", admin: "pw1234pw" }); const custom = r.d.items.find((x) => x.name_ko === "생수"); assert.ok(/^c[a-z0-9]+$/.test(custom.key));
assert.equal(r.d.items.find((x) => x.key === "towel").max_qty, 3);
r = await call({ action: "cc_qr_items_save", admin: "pw1234pw", items: [], remove: [custom.key] });
r = await call({ action: "cc_qr_get", admin: "pw1234pw" }); assert.ok(!r.d.items.find((x) => x.name_ko === "생수"));
r = await call({ action: "cc_qr_room", admin: "pw1234pw", room_id: 1, op: "rotate" });
r = await call({ action: "qr_info", t: t1 }); assert.equal(r.s, 403, "옛 열쇠는 막힘");
r = await call({ action: "cc_qr_room", admin: "pw1234pw", room_id: 2, op: "off" });
r = await call({ action: "qr_info", t: t2 }); assert.equal(r.s, 403, "끈 객실은 막힘");
r = await call({ action: "cc_qr_room", admin: "x", room_id: 2, op: "on" }); assert.equal(r.s, 403);
console.log("QR 시험 모두 통과");
