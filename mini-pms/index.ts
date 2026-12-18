// 미니 PMS 서버 (테스트 호텔 전용 · 가상 객실/가상 예약 · 실제 돈 이동 없음)
// - 재고·결제·환불 판단은 모두 DB 함수(mp_*) 안에서 한 번에 처리 → 동시 요청에도 결과가 하나
// - 운영 가게(cc_*, shops)는 읽지도 쓰지도 않음
// - 호출: POST { action, hotel?, ... }
//   손님 홈페이지: info / avail / book / pay / status
//   프런트 화면  : front / clock / refund_fail / quote / cancel / refund / seed / expire
//   어댑터(콜센터): avail / hold / pay / quote / cancel / status  (hold 는 방 잡기 여부·만료 시각을 호출 쪽 정책으로 받음)
import { createClient } from "npm:@supabase/supabase-js@2";

const HOTELS = new Set(["testhotel"]);   // 시험용 호텔만
const cors = {
  "Access-Control-Allow-Origin": "*",
  "Access-Control-Allow-Headers": "content-type, authorization, apikey, x-client-info",
  "Access-Control-Allow-Methods": "POST, OPTIONS",
};
const json = (o: unknown, s = 200) =>
  new Response(JSON.stringify(o), { status: s, headers: { ...cors, "Content-Type": "application/json" } });
const sb = createClient(Deno.env.get("SUPABASE_URL")!, Deno.env.get("SUPABASE_SERVICE_ROLE_KEY")!, { auth: { persistSession: false } });

const isDate = (s: unknown) => typeof s === "string" && /^\d{4}-\d{2}-\d{2}$/.test(s) && !isNaN(Date.parse(s));
const str = (v: unknown, n: number) => (typeof v === "string" ? v.trim().slice(0, n) : "");
const int = (v: unknown, lo: number, hi: number, d: number) => { const x = Number(v); return Number.isInteger(x) && x >= lo && x <= hi ? x : d; };
function addDays(d: string, n: number) { const t = new Date(d + "T00:00:00Z"); t.setUTCDate(t.getUTCDate() + n); return t.toISOString().slice(0, 10); }

async function rpc(fn: string, args: Record<string, unknown>) {
  const { data, error } = await sb.rpc(fn, args);
  if (error) throw new Error(fn + ": " + error.message);
  return data;
}
async function hotelRow(h: string) {
  const { data } = await sb.from("mp_hotels").select("*").eq("code", h).maybeSingle();
  return data;
}
async function testNow(h: string): Promise<number> {
  const row = await hotelRow(h);
  return Date.now() + (row?.clock_offset_sec ?? 0) * 1000;
}
const kst = (ms: number) => new Date(ms + 9 * 3600_000).toISOString().slice(0, 16).replace("T", " ");

Deno.serve(async (req) => {
  if (req.method === "OPTIONS") return new Response("ok", { headers: cors });
  if (req.method !== "POST") return json({ error: "method" }, 405);
  let b: any; try { b = await req.json(); } catch { return json({ error: "bad_json" }, 400); }
  const h = typeof b.hotel === "string" ? b.hotel : "testhotel";
  if (!HOTELS.has(h)) return json({ error: "unknown_hotel" }, 404);
  const a = String(b.action ?? "");
  try {
    if (a === "info") {
      let row = await hotelRow(h);
      if (!row) { await rpc("mp_seed", { p_hotel: h, p_seed: 7 }); row = await hotelRow(h); }
      const { data: rooms } = await sb.from("mp_rooms").select("id,name,type,cap,price").eq("hotel", h).order("id");
      const now = Date.now() + row.clock_offset_sec * 1000;
      return json({ ok: true, hotel: h, name: row.name, rooms, now_ms: now, test_now: kst(now), test_clock: row.clock_offset_sec !== 0,
        web_hold_min: row.web_hold_min, last_room_date: row.last_room_date,
        last_room: (rooms ?? []).find((r: any) => r.id === row.last_room_id)?.name ?? null });
    }
    if (a === "avail") {
      if (!isDate(b.checkin) || !isDate(b.checkout)) return json({ error: "bad_dates" }, 400);
      const rooms = await rpc("mp_avail", { p_hotel: h, p_checkin: b.checkin, p_checkout: b.checkout, p_guests: int(b.guests, 1, 8, 2) });
      return json({ ok: true, checkin: b.checkin, checkout: b.checkout, rooms });
    }
    if (a === "book" || a === "hold") {
      if (!isDate(b.checkin) || !isDate(b.checkout)) return json({ error: "bad_dates" }, 400);
      let block = true, until: number;
      const now = await testNow(h);
      if (a === "book") {                    // 홈페이지: 호텔 설정 시간만큼 방을 잡음
        until = now + (await hotelRow(h)).web_hold_min * 60000;
      } else {                               // 어댑터: 콜센터 정책(낮 잡기/밤 안 잡기)을 그대로 받음
        block = b.block !== false;
        until = typeof b.until === "string" && !isNaN(Date.parse(b.until)) ? Date.parse(b.until) : now + 30 * 60000;
      }
      const r = await rpc("mp_hold", { p_hotel: h, p_room: int(b.room_id, 1, 1e12, 0), p_checkin: b.checkin, p_checkout: b.checkout,
        p_guests: int(b.guests, 1, 8, 2), p_name: str(b.name, 30), p_phone: str(b.phone, 20),
        p_source: a === "book" ? "web" : str(b.source, 10) || "phone", p_block: block, p_until: new Date(until).toISOString() });
      return json({ ...r, hold_until_kst: r.ok ? kst(until) : undefined });
    }
    if (a === "pay") {                       // 모의 입금 이벤트 (event_id가 같으면 재전송으로 봄)
      const ev = str(b.event_id, 64), no = str(b.no, 20);
      if (!ev || !no) return json({ error: "need_event_and_no" }, 400);
      return json(await rpc("mp_pay", { p_hotel: h, p_event: ev, p_no: no, p_amount: int(b.amount, 0, 1e9, -1) }));
    }
    if (a === "status") {
      await rpc("mp_expire", { p_hotel: h });
      const { data } = await sb.from("mp_bookings").select("no,status,blocked,checkin,checkout,guests,total,hold_until,pay_status,refund_status,mp_rooms(name)")
        .eq("hotel", h).eq("no", str(b.no, 20)).maybeSingle();
      return json(data ? { ok: true, booking: data } : { ok: false, reason: "not_found" });
    }
    if (a === "quote") return json(await rpc("mp_cancel_quote", { p_hotel: h, p_no: str(b.no, 20) }));
    if (a === "cancel") {
      const r = await rpc("mp_cancel", { p_hotel: h, p_no: str(b.no, 20), p_agree: int(b.agree, 0, 1e9, -1) });
      if (r.ok && !r.already && r.refund_id) r.refund = await rpc("mp_refund_try", { p_hotel: h, p_refund: r.refund_id });   // 바로 1차 환불 시도
      return json(r);
    }
    if (a === "refund") return json(await rpc("mp_refund_try", { p_hotel: h, p_refund: int(b.refund_id, 1, 1e12, 0) }));

    // ---------------- 프런트(시험 운영) 전용
    if (a === "front") {
      await rpc("mp_expire", { p_hotel: h });
      const row = await hotelRow(h);
      const now = Date.now() + row.clock_offset_sec * 1000;
      const start = isDate(b.start) ? b.start : new Date(now + 9 * 3600_000).toISOString().slice(0, 10);
      const days = int(b.days, 1, 31, 14), end = addDays(start, days);
      const [rooms, nights, bookings, pays, refunds, events] = await Promise.all([
        sb.from("mp_rooms").select("id,name,type,cap,price").eq("hotel", h).order("id"),
        sb.from("mp_nights").select("room_id,night,booking_no,mp_bookings!inner(hotel,status)").eq("mp_bookings.hotel", h).gte("night", start).lt("night", end),
        sb.from("mp_bookings").select("no,room_id,checkin,checkout,guests,guest_name,total,source,status,blocked,hold_until,pay_status,refund_status,quote_amount,created_test,confirmed_at,canceled_at")
          .eq("hotel", h).neq("source", "seed").order("created_at", { ascending: false }).limit(60),
        sb.from("mp_payments").select("event_id,booking_no,amount,result,test_at").eq("hotel", h).order("created_at", { ascending: false }).limit(40),
        sb.from("mp_refunds").select("id,booking_no,amount,status,attempts,done_at").eq("hotel", h).order("id", { ascending: false }).limit(40),
        sb.from("mp_events").select("id,booking_no,kind,detail,at,test_at").eq("hotel", h).order("id", { ascending: false }).limit(120),
      ]);
      return json({ ok: true, test_now: kst(now), clock_offset_sec: row.clock_offset_sec, refund_fail_next: row.refund_fail_next,
        last_room_date: row.last_room_date, last_room_id: row.last_room_id, start, days,
        rooms: rooms.data, nights: (nights.data ?? []).map((n: any) => ({ room_id: n.room_id, night: n.night, no: n.booking_no, status: n.mp_bookings.status })),
        bookings: bookings.data, payments: pays.data, refunds: refunds.data, events: events.data });
    }
    if (a === "clock") {                     // { kst: "2026-12-19T14:00" } 또는 { reset: true }
      let off = 0;
      if (!b.reset) {
        const m = typeof b.kst === "string" && b.kst.match(/^(\d{4}-\d{2}-\d{2})[T ](\d{2}):(\d{2})$/);
        if (!m) return json({ error: "bad_time" }, 400);
        const target = Date.parse(`${m[1]}T${m[2]}:${m[3]}:00+09:00`);
        off = Math.round((target - Date.now()) / 1000);
        if (Math.abs(off) > 400 * 86400) return json({ error: "too_far" }, 400);
      }
      await sb.from("mp_hotels").update({ clock_offset_sec: off }).eq("code", h);
      await rpc("mp_log", { p_hotel: h, p_no: null, p_kind: "clock_set", p_detail: { offset_sec: off } });
      await rpc("mp_expire", { p_hotel: h });
      return json({ ok: true, test_now: kst(Date.now() + off * 1000), clock_offset_sec: off });
    }
    if (a === "refund_fail") {
      const n = int(b.n, 0, 5, 0);
      await sb.from("mp_hotels").update({ refund_fail_next: n }).eq("code", h);
      await rpc("mp_log", { p_hotel: h, p_no: null, p_kind: "refund_fail_set", p_detail: { n } });
      return json({ ok: true, refund_fail_next: n });
    }
    if (a === "expire") return json({ ok: true, expired: await rpc("mp_expire", { p_hotel: h }) });
    if (a === "seed") return json(await rpc("mp_seed", { p_hotel: h, p_seed: int(b.seed, 1, 999, 7) }));
    return json({ error: "unknown_action" }, 400);
  } catch (e) {
    console.error(e);
    return json({ error: "server", detail: String((e as Error).message).slice(0, 200) }, 500);
  }
});
