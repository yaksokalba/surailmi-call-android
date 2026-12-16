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

// 남용 방지: 10분에 3번
r = await call({ action: "qr_request", t: t1, lang: "ko", items: [{ key: "pillow", qty: 1 }] }); assert.equal(r.s, 200);
r = await call({ action: "qr_request", t: t1, lang: "ko", items: [{ key: "pillow", qty: 1 }] }); assert.equal(r.s, 200);
r = await call({ action: "qr_request", t: t1, lang: "ko", items: [{ key: "pillow", qty: 1 }] }); assert.equal(r.s, 429);
r = await call({ action: "qr_request", t: t2, lang: "ko", items: [{ key: "towel", qty: 1 }] }); assert.equal(r.s, 200, "다른 객실은 영향 없음");
assert.ok(DB.cc_msgs.find((x) => x.text.startsWith("[투숙객 요청] 풀빌라B")));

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
