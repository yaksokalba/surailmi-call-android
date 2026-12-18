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


// 음성 전달 · 통역 · 손님 AI (Gemini는 가짜 응답)
{
  globalThis.fetch = async (u, o) => {
    if (String(u).includes("generativelanguage")) {
      const b = JSON.parse(o.body); const sys = b.systemInstruction.parts[0].text;
      const t = sys.includes("translator") ? "[번역]" + b.contents[0].parts[0].text : "AI답:" + b.contents[0].parts[0].text;
      return { ok: true, status: 200, json: async () => ({ candidates: [{ content: { parts: [{ text: t }] } }] }), text: async () => "" };
    }
    return { text: async () => "", ok: true };
  };
  Deno.env.get = ((g) => (k) => (k === "GEMINI_API_KEY" ? "gk" : g(k)))(Deno.env.get);
  r = await call({ action: "qr_voice", t: t1, lang: "ko", text: "수건 두 개 주세요" }); assert.equal(r.s, 200);
  assert.ok(DB.cc_msgs.find((x) => x.text === "[투숙객 음성] 302호 수건 두 개 주세요" && x.kind === "req"), "한국어 음성은 그대로 푸시");
  r = await call({ action: "qr_voice", t: t1, lang: "en", text: "How much is a beer?" }); assert.equal(r.s, 200);
  assert.ok(DB.cc_msgs.find((x) => x.text.includes("[번역]How much is a beer?") && x.text.includes("원문(en): How much is a beer?")), "외국어는 한국어 번역과 원문을 함께");
  r = await call({ action: "qr_voice", t: t1, lang: "en", text: "" }); assert.equal(r.s, 400);
  r = await call({ action: "qr_ai", t: t1, pw: "1234", q: "wifi?", lang: "en" }); assert.equal(r.s, 403, "비밀번호 설정 전엔 AI 꺼짐");
  assert.equal(r.d.error, "ai_off");
  r = await call({ action: "cc_aipw_set", admin: "틀림", pw: "1234" }); assert.equal(r.s, 403);
  r = await call({ action: "cc_aipw_set", admin: "pw1234pw", pw: "12" }); assert.equal(r.s, 400);
  r = await call({ action: "cc_aipw_set", admin: "pw1234pw", pw: "7788" }); assert.equal(r.s, 200);
  assert.ok(!JSON.stringify(DB.cc_settings).includes("7788"), "비밀번호 원문은 저장하지 않음");
  r = await call({ action: "qr_info", t: t1 }); assert.equal(r.d.ai_on, true);
  r = await call({ action: "qr_ai", t: t1, pw: "0000", q: "wifi?", lang: "en" }); assert.equal(r.s, 403); assert.equal(r.d.error, "pw");
  r = await call({ action: "qr_ai", t: t1, pw: "7788", q: "wifi?", lang: "en" }); assert.equal(r.s, 200); assert.equal(r.d.a, "AI답:wifi?");
  r = await call({ action: "qr_ai", t: t1, pw: "7788", q: "", lang: "en" }); assert.equal(r.s, 200, "비밀번호만 확인");
  for (let i = 0; i < 5; i++) await call({ action: "qr_ai", t: t1, pw: "9999", q: "x", lang: "en" });
  r = await call({ action: "qr_ai", t: t1, pw: "7788", q: "wifi?", lang: "en" }); assert.equal(r.s, 429, "5번 틀리면 잠김");
  DB.cc_settings.forEach((x) => { x.ai_locked_until = null; });
  // 폰별 받는 언어: 베트남어 폰에는 번역 + 한국어 원문, 언어 미지정 폰에는 원문만
  r = await call({ action: "cc_setlang", name: "응우옌", lang: "vi" }); assert.equal(r.s, 403, "언어 지정은 비밀번호 필요");
  r = await call({ action: "cc_setlang", admin: "pw1234pw", name: "응우옌", lang: "xx" }); assert.equal(r.s, 400);
  r = await call({ action: "cc_setlang", admin: "pw1234pw", name: "응우옌", lang: "vi" }); assert.equal(r.s, 200);
  r = await call({ action: "cc_say", admin: "pw1234pw", to: "응우옌", text: "청소 부탁해요" }); assert.equal(r.s, 200);
  { const m = DB.cc_msgs.filter((x) => x.text.startsWith("[카운터→응우옌]")).pop(); assert.ok(m.text.includes("[번역]청소 부탁해요") && m.text.includes("(한국어: 청소 부탁해요)"), "번역+원문 병기: " + m.text); }
  r = await call({ action: "cc_say", admin: "pw1234pw", to: "김씨", text: "청소 부탁해요" }); assert.equal(r.s, 200);
  { const m = DB.cc_msgs.filter((x) => x.text.startsWith("[카운터→김씨]")).pop(); assert.equal(m.text, "[카운터→김씨] 청소 부탁해요", "언어 없으면 원문만"); }
  // 빠르게: 같은 문장은 저장된 번역을 바로 씀(AI 호출 0회), 2.5초 넘게 걸리면 원문만 먼저 보내고 늦게 온 번역은 저장
  { const f1 = globalThis.fetch; let calls = 0; globalThis.fetch = async (u, o) => { if (String(u).includes("generativelanguage")) calls++; return f1(u, o); };
    r = await call({ action: "cc_say", admin: "pw1234pw", to: "응우옌", text: "청소 부탁해요" }); assert.equal(r.s, 200);
    assert.equal(calls, 0, "저장된 번역은 AI를 부르지 않음");
    assert.ok(DB.cc_tr_cache.length >= 1);
    globalThis.fetch = async (u, o) => { if (String(u).includes("generativelanguage")) { await new Promise((x) => setTimeout(x, 3200)); } return f1(u, o); };
    const t0 = Date.now();
    r = await call({ action: "cc_say", admin: "pw1234pw", to: "응우옌", text: "느린 문장" }); assert.equal(r.s, 200);
    assert.ok(Date.now() - t0 < 3000, "2.5초 안에 응답: " + (Date.now() - t0));
    { const m = DB.cc_msgs.filter((x) => x.text.startsWith("[카운터→응우옌]")).pop(); assert.equal(m.text, "[카운터→응우옌] 느린 문장", "늦으면 원문만"); }
    await new Promise((x) => setTimeout(x, 1500));
    assert.ok(DB.cc_tr_cache.some((x) => x.src === "느린 문장"), "늦게 온 번역은 저장");
    globalThis.fetch = f1; }
  r = await call({ action: "cc_setlang", admin: "pw1234pw", name: "응우옌", lang: "" }); assert.equal(r.s, 200);
  assert.equal((DB.cc_phone_lang ?? []).length, 0, "한국어로 되돌리면 삭제");
  r = await call({ action: "cc_translate", admin: "pw1234pw", text: "안녕하세요", to: "en" }); assert.equal(r.d.out, "[번역]안녕하세요");
  r = await call({ action: "cc_translate", admin: "pw1234pw", text: "hi", to: "xx" }); assert.equal(r.s, 400);
  r = await call({ action: "cc_translate", text: "hi", to: "ko" }); assert.equal(r.s, 403, "통역은 등록 기기·비밀번호 필요");
  r = await call({ action: "cc_setrole", admin: "pw1234pw", name: "카운터", role: "counter" }); assert.equal(r.s, 400, "카운터폰 역할은 없어짐");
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

// 손님 AI 실시간 음성: 비밀번호 필요, 투숙객 통화로 시작, 예약·결제 도구 차단, 직원 호출은 QR 객실로 고정
{
  const f0 = globalThis.fetch;
  globalThis.fetch = async (u, o) => String(u).includes("auth_tokens")
    ? { ok: true, status: 200, text: async () => JSON.stringify({ name: "auth_tokens/tok1" }) } : f0(u, o);
  let g = await call({ action: "qr_ai_start", t: t1, pw: "0000" }); assert.equal(g.s, 403); assert.equal(g.d.error, "pw");
  g = await call({ action: "qr_ai_start", t: "엉터리엉터리엉터리엉터리", pw: "7788" }); assert.equal(g.s, 403);
  DB.cc_settings.forEach((x) => { x.ai_fails = 0; x.ai_locked_until = null; });
  g = await call({ action: "qr_ai_start", t: t1, pw: "7788" }); assert.equal(g.s, 200, JSON.stringify(g.d));
  assert.equal(g.d.token, "auth_tokens/tok1"); assert.equal(g.d.room, "302호");
  let cid = String(g.d.callId); const sess = g.d.sess;
  const row = DB.cc_calls.find((x) => String(x.id) === cid); row.id = cid = "call" + cid;   // 실서버 id는 문자열
  assert.equal(row.line, "guest"); assert.equal(row.room_id, 1);
  let tl = await call({ action: "tool", callId: cid, sess, name: "hold_room", args: { room_id: 1, checkin: "2099-01-01" } });
  assert.equal(tl.d.result.reason, "not_allowed", "예약 도구 차단");
  tl = await call({ action: "tool", callId: cid, sess, name: "send_payment_info", args: {} }); assert.equal(tl.d.result.reason, "not_allowed");
  tl = await call({ action: "tool", callId: cid, sess, name: "guest_request", args: { room_label: "999", request: "수건 2개, 지금 바로" } });
  assert.equal(tl.d.result.ok, true);
  const gm = DB.cc_msgs.find((x) => x.text.startsWith("[투숙객 AI]"));
  assert.equal(gm.text, "[투숙객 AI] 302호 수건 2개, 지금 바로"); assert.equal(gm.room_id, 1); assert.equal(gm.kind, "req");
  globalThis.fetch = f0;
}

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

// 입금 문자 자동 확인: 예약폰이 보낸 금액·이름 ↔ 입금 대기 예약
{
  DB.fcm_tokens = [{ shop_code: "p1", token: "tk-res", name: "조영화" }, { shop_code: "p1", token: "tk-guest", name: "투숙" }];
  DB.cc_roles = [{ shop_code: "p1", name: "조영화", role: "reserve" }, { shop_code: "p1", name: "투숙", role: "guest" }];
  DB.cc_bookings = []; DB.cc_nights = []; DB.cc_sms = []; DB.cc_deposits = [];
  const room = { id: 6, name: "108동" };
  const mk = (o) => ({ id: "b" + Math.random().toString(36).slice(2, 8), shop_code: "p1", room_id: 6, checkin: "2026-12-24", nights: 1, guests: 4, total: 210000, status: "hold", lang: "ko", phone: "01012345678", created_at: new Date().toISOString(), cc_rooms: room, ...o });
  const b1 = mk({ guest_name: "조영화" }); DB.cc_bookings.push(b1);
  const dep = (o) => call({ action: "staff_deposit", token: "tk-res", id: "d" + Math.random().toString(36).slice(2, 8), amount: 210000, names: ["조영화"], ...o });
  let d = await call({ action: "staff_deposit", token: "엉터리", id: "x1", amount: 210000, names: ["조영화"] }); assert.equal(d.s, 403, "등록 안 된 폰");
  d = await call({ action: "staff_deposit", token: "tk-guest", id: "x2", amount: 210000, names: ["조영화"] }); assert.equal(d.d.ignored, "not_reserve", "예약폰만");
  assert.equal(b1.status, "hold");
  d = await dep({ amount: 99999 }); assert.equal(d.d.matched, false); assert.equal(b1.status, "hold", "금액이 다르면 확정 안 함");
  assert.ok(DB.cc_msgs.find((x) => x.text.startsWith("[입금 확인 필요")), "대기 예약이 있는데 안 맞으면 알림");
  d = await dep({ names: ["김철수"] }); assert.equal(d.d.matched, false); assert.equal(b1.status, "hold", "이름이 다르면 확정 안 함");
  const sameId = "dup1";
  d = await dep({ id: sameId }); assert.equal(d.d.matched, true); assert.equal(b1.status, "paid", "금액·이름 일치 → 자동 확정");
  assert.equal(DB.cc_nights.filter((n) => n.booking_id === b1.id).length, 1, "방 막힘 기록(야간 접수 등으로 비어 있었으면 새로)");
  assert.ok(DB.cc_msgs.find((x) => x.text.startsWith("[예약 확정] 입금 자동 확인")), "사장님께 알림");
  assert.ok(DB.cc_sms.find((x) => x.booking_id === b1.id && x.text.includes("예약이 확정되었습니다")), "손님께 확정 문자");
  const smsN = DB.cc_sms.length;
  d = await dep({ id: sameId }); assert.equal(d.d.dup, true); assert.equal(DB.cc_sms.length, smsN, "같은 문자 두 번 와도 한 번만 처리");
  // 이름 일부(은행이 이름을 잘라 보냄) 일치 + 야간 접수(방 안 막힘, 만료로 취소된 건)
  const b2 = mk({ guest_name: "주식회사대한상사", total: 150000, status: "canceled", checkin: "2026-12-30" }); DB.cc_bookings.push(b2);
  d = await dep({ amount: 150000, names: ["주식회사대한"] }); assert.equal(d.d.matched, true); assert.equal(b2.status, "paid", "취소됐어도 36시간 안 입금이면 방이 비면 확정");
  // 방이 이미 찼으면 확정하지 않고 알림
  DB.cc_nights.push({ room_id: 6, night: "2026-12-31", booking_id: "other" });
  const b3 = mk({ guest_name: "박민수", total: 180000, checkin: "2026-12-31" }); DB.cc_bookings.push(b3);
  d = await dep({ amount: 180000, names: ["박민수"] }); assert.equal(d.d.conflict, true); assert.equal(b3.status, "hold");
  assert.ok(DB.cc_msgs.find((x) => x.text.startsWith("[입금 확인·방 없음]")));
  // 같은 이름·같은 금액 예약이 둘이면 자동 확정 안 함
  const b4 = mk({ guest_name: "이영희", total: 100000, checkin: "2027-01-05" }), b5 = mk({ guest_name: "이영희", total: 100000, checkin: "2027-01-06" }); DB.cc_bookings.push(b4, b5);
  d = await dep({ amount: 100000, names: ["이영희"] }); assert.equal(d.d.matched, false); assert.equal(b4.status, "hold"); assert.equal(b5.status, "hold");
  // 동명이인: 이미 확정된 홍길동 예약이 있는데 같은 이름으로 다른 금액 입금 → 확정 없이 확인 알림(기존 예약 정보 포함)
  const bp = mk({ guest_name: "홍길동", total: 180000, status: "paid", checkin: "2026-12-26" }); DB.cc_bookings.push(bp);
  let nm0 = DB.cc_msgs.length;
  d = await dep({ amount: 250000, names: ["홍길동"] }); assert.equal(d.d.matched, false);
  let al = DB.cc_msgs.slice(nm0).find((x) => x.text.startsWith("[입금 확인 필요·동명이인?]")); assert.ok(al && al.text.includes("홍길동") && al.text.includes("확정") && al.text.includes("2026-12-26"), "기존 예약 정보가 알림에 들어감");
  // 같은 금액이어도 이미 확정된 예약뿐이면 자동 확정할 대상 없음 → 확인 알림
  nm0 = DB.cc_msgs.length; d = await dep({ amount: 180000, names: ["홍길동"] }); assert.equal(d.d.matched, false); assert.ok(DB.cc_msgs.slice(nm0).find((x) => x.text.includes("동명이인")));
  // 입금 대기 홍길동(18만원)이 새로 생겼는데 같은 이름·같은 금액의 확정 예약도 있으면 → 확정하지 않고 확인 알림
  const bh = mk({ guest_name: "홍길동", total: 180000, checkin: "2027-02-01" }); DB.cc_bookings.push(bh);
  nm0 = DB.cc_msgs.length; d = await dep({ amount: 180000, names: ["홍길동"] }); assert.equal(d.d.matched, false); assert.equal(bh.status, "hold", "동명이인 가능성 → 자동 확정 안 함");
  assert.ok(DB.cc_msgs.slice(nm0).find((x) => x.text.startsWith("[입금 확인 필요·동명이인?]") && x.text.includes("같은 이름·같은 금액")));
  // 금액이 다르면 이름이 같아도 대기 예약은 확정 안 됨
  nm0 = DB.cc_msgs.length; d = await dep({ amount: 181000, names: ["홍길동"] }); assert.equal(bh.status, "hold");
  bh.status = "canceled"; bp.status = "canceled";
  // 상관없는 입금(대기 예약이 없을 때)은 조용히 무시
  DB.cc_bookings.forEach((b) => { if (b.status === "hold") b.status = "canceled"; b.created_at = new Date(Date.now() - 40 * 3600e3).toISOString(); });
  const nmsg = DB.cc_msgs.length; d = await dep({ amount: 777000, names: ["누군가"] }); assert.equal(d.d.matched, false); assert.equal(DB.cc_msgs.length, nmsg, "대기 예약이 없으면 알림 없음");
}
console.log("QR 시험 모두 통과");
