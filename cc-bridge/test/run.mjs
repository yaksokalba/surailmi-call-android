// 로컬 모의 통화 시험: 가짜 Asterisk(전화) ↔ 중계 서버 ↔ 가짜 Gemini / 가짜 cc-api
import http from "node:http";
import net from "node:net";
import assert from "node:assert/strict";
import { WebSocketServer } from "ws";
import { createBridge, loadConfig } from "../server.mjs";
import { Up2, Down3, normPhone, isMobile } from "../lib/audio.mjs";

// ---------- 오디오 단위 시험
{
  const up = new Up2();
  const a = up.process(Int16Array.from([100, 100, 100])), b = up.process(Int16Array.from([100]));
  assert.equal(a.length, 6); assert.equal(b.length, 2);
  assert.deepEqual(Array.from(b), [100, 100]);
  const dn = new Down3(); let total = 0, last = [];
  for (const n of [5, 7, 1, 9]) { const o = dn.process(new Int16Array(n).fill(300)); total += o.length; last = last.concat(Array.from(o)); }
  assert.equal(total, Math.floor(22 / 3)); assert.ok(last.every((v) => v === 300));
  assert.equal(normPhone("+82 10-1234-5678"), "01012345678");
  assert.equal(normPhone("Anonymous"), "");
  assert.ok(isMobile("01012345678")); assert.ok(!isMobile("0212345678")); assert.ok(!isMobile(""));
  console.log("오디오 변환 시험 통과");
}

const wait = (ms) => new Promise((r) => setTimeout(r, ms));

async function scenario(name, from, expectPhone, expectPromptHas) {
  const rec = { api: [], gemSetup: null, gemAudioSamples: 0, gemToolResp: [] };

  // 가짜 cc-api
  const apiSrv = http.createServer((req, res) => {
    let d = ""; req.on("data", (c) => (d += c)); req.on("end", () => {
      const b = JSON.parse(d); rec.api.push(b); res.setHeader("Content-Type", "application/json");
      if (b.action === "start") {
        if (b.bridge_key !== "secret") return res.end(JSON.stringify({ error: "admin" }));
        return res.end(JSON.stringify({ ok: true, token: "tok", ver: "v1beta", model: "gemini-test", callId: "c1", sess: "s1",
          name: "테스트펜션", unit: "동", info: "와이파이 1234", rooms: [{ name: "101", cap_std: 2, cap_max: 4 }], today: "2026-12-16" }));
      }
      res.end(JSON.stringify({ ok: true, result: { ok: true, echo: b.name } }));
    });
  });
  await new Promise((r) => apiSrv.listen(0, "127.0.0.1", r));

  // 가짜 Gemini
  const sine = (n) => { const a = new Int16Array(n); for (let i = 0; i < n; i++) a[i] = Math.round(8000 * Math.sin(i / 10)); return Buffer.from(a.buffer).toString("base64"); };
  const gem = new WebSocketServer({ port: 0, host: "127.0.0.1" });
  await new Promise((r) => gem.on("listening", r));
  gem.on("connection", (ws, req) => {
    rec.gemUrl = req.url;
    ws.on("message", (raw) => {
      const m = JSON.parse(raw.toString());
      if (m.setup) { rec.gemSetup = m.setup; ws.send(JSON.stringify({ setupComplete: {} })); }
      else if (m.clientContent) {
        // 인사: 24kHz 0.5초
        ws.send(JSON.stringify({ serverContent: { modelTurn: { parts: [{ inlineData: { data: sine(12000), mimeType: "audio/pcm;rate=24000" } }] } } }));
        ws.send(JSON.stringify({ serverContent: { turnComplete: true } }));
        setTimeout(() => ws.send(JSON.stringify({ toolCall: { functionCalls: [
          { id: "t1", name: "hold_room", args: { room_id: 1, checkin: "2026-12-20", nights: 1, guests: 2, guest_name: "홍길동", phone: "caller" } }] } })), 300);
      } else if (m.realtimeInput) {
        rec.gemAudioSamples += Buffer.from(m.realtimeInput.audio.data, "base64").length / 2;
      } else if (m.toolResponse) {
        const fr = m.toolResponse.functionResponses[0]; rec.gemToolResp.push(fr);
        if (fr.name === "hold_room") ws.send(JSON.stringify({ toolCall: { functionCalls: [{ id: "t2", name: "hang_up", args: {} }] } }));
        if (fr.name === "hang_up") {   // 작별 인사 짧게 + 턴 종료
          ws.send(JSON.stringify({ serverContent: { modelTurn: { parts: [{ inlineData: { data: sine(2400), mimeType: "audio/pcm;rate=24000" } }] } } }));
          ws.send(JSON.stringify({ serverContent: { turnComplete: true } }));
        }
      }
    });
  });

  const cfg = { ...loadConfig({}), api: `http://127.0.0.1:${apiSrv.address().port}`, key: "secret", audioPort: 0, metaPort: 0,
    lines: { "07011112222": { code: "stayprimera1", line: "reserve" } }, minReportSec: 0,
    geminiBase: `ws://127.0.0.1:${gem.address().port}` };
  const bridge = createBridge(cfg, () => {});
  const ports = await bridge.start();

  // 가짜 Asterisk: 메타 전달 → AudioSocket 접속 → 20ms마다 음성 전송
  const uuid = Buffer.from("0123456789abcdef0123456789abcdef", "hex");
  const uid = [0, 4, 6, 8, 10].map((o, i, a) => uuid.subarray(o, [4, 6, 8, 10, 16][i]).toString("hex")).join("-");
  await fetch(`http://127.0.0.1:${ports.metaPort}/meta?uid=${uid}&from=${encodeURIComponent(from)}&did=07011112222`);
  const sock = net.connect(ports.audioPort, "127.0.0.1");
  await new Promise((r) => sock.on("connect", r));
  const id = Buffer.concat([Buffer.from([0x01, 0, 16]), uuid]); sock.write(id);
  const got = { audio: [], hangup: false }; let rb = Buffer.alloc(0);
  sock.on("data", (d) => {
    rb = Buffer.concat([rb, d]);
    while (rb.length >= 3) {
      const k = rb[0], l = rb.readUInt16BE(1); if (rb.length < 3 + l) break;
      if (k === 0x10) got.audio.push({ t: Date.now(), n: l }); if (k === 0x00) got.hangup = true;
      rb = rb.subarray(3 + l);
    }
  });
  const tone = Buffer.alloc(320); for (let i = 0; i < 160; i++) tone.writeInt16LE(Math.round(3000 * Math.sin(i / 5)), i * 2);
  const hdr = Buffer.from([0x10, 320 >> 8, 320 & 255]);
  const tick = setInterval(() => { if (!sock.destroyed) sock.write(Buffer.concat([hdr, tone])); }, 20);
  const t0 = Date.now();
  while (!got.hangup && Date.now() - t0 < 8000) await wait(50);
  clearInterval(tick); await wait(300);

  // ---------- 검증
  const startReq = rec.api.find((x) => x.action === "start");
  assert.ok(startReq, name + ": start 호출 없음");
  assert.equal(startReq.code, "stayprimera1"); assert.equal(startReq.line, "reserve"); assert.equal(startReq.bridge_key, "secret");
  assert.ok(rec.gemUrl.includes("access_token=tok") && rec.gemUrl.includes("BidiGenerateContentConstrained"), name + ": Gemini 주소");
  const prompt = rec.gemSetup.systemInstruction.parts[0].text;
  for (const w of expectPromptHas) assert.ok(prompt.includes(w), name + ": 지침에 '" + w + "' 없음");
  assert.ok(!prompt.includes("01012345678"), name + ": 지침에 전화번호 전체가 들어감");
  const hold = rec.api.find((x) => x.action === "tool" && x.name === "hold_room");
  assert.ok(hold, name + ": hold_room 전달 안 됨");
  assert.equal(hold.args.phone, expectPhone, name + ": phone 치환");
  assert.equal(hold.callId, "c1"); assert.equal(hold.sess, "s1");
  assert.ok(got.hangup, name + ": 끊기 신호 없음");
  assert.ok(got.audio.length >= 25 + 5, name + ": 음성 조각 수 " + got.audio.length);
  assert.ok(got.audio.every((a) => a.n === 320));
  const span = got.audio[24].t - got.audio[0].t;   // 25조각 = 0.5초 분량이 실시간 속도로
  assert.ok(span > 380 && span < 650, name + ": 재생 속도 " + span + "ms");
  assert.ok(rec.gemAudioSamples >= 8000, name + ": 전화→AI 음성 " + rec.gemAudioSamples);
  const rep = rec.api.find((x) => x.action === "tool" && x.name === "report_call");
  assert.ok(rep && rep.args.result === "callback", name + ": 자동 보고 없음");
  if (expectPhone) assert.ok(rep.args.summary.includes("01012345678")); else assert.ok(rep.args.summary.includes("번호 표시 없음"));
  const endIdx = rec.api.findIndex((x) => x.action === "end"), repIdx = rec.api.indexOf(rep);
  assert.ok(endIdx > repIdx, name + ": end 는 보고 뒤여야 함");
  const hup = rec.gemToolResp.find((x) => x.name === "hang_up"); assert.ok(hup);
  console.log(name + ": 통과 (음성 조각", got.audio.length + ", 속도", span + "ms, 전화→AI", rec.gemAudioSamples + "샘플)");

  await bridge.stop(); sock.destroy(); gem.close(); apiSrv.close();
}

// ---------- "더 문의하실 게 없으신가요?" 뒤 3초 무응답 마무리 (자비스 요청: 3초 직전 발화 시 종료 취소)
async function moreScenario(name, speakFromMs, speakForMs) {
  const rec = { tTurn: 0, tNudge: 0 };
  const apiSrv = http.createServer((req, res) => {
    let d = ""; req.on("data", (c) => (d += c)); req.on("end", () => {
      const b = JSON.parse(d); res.setHeader("Content-Type", "application/json");
      if (b.action === "start") return res.end(JSON.stringify({ ok: true, token: "tok", ver: "v1beta", model: "m", callId: "c1", sess: "s1", name: "테스트", unit: "호", info: "", rooms: [], today: "2026-12-19" }));
      res.end(JSON.stringify({ ok: true, result: { ok: true } }));
    });
  });
  await new Promise((r) => apiSrv.listen(0, "127.0.0.1", r));
  const sine = (n) => { const a = new Int16Array(n); for (let i = 0; i < n; i++) a[i] = Math.round(8000 * Math.sin(i / 10)); return Buffer.from(a.buffer).toString("base64"); };
  const gem = new WebSocketServer({ port: 0, host: "127.0.0.1" });
  await new Promise((r) => gem.on("listening", r));
  gem.on("connection", (ws) => {
    ws.on("message", (raw) => {
      const m = JSON.parse(raw.toString());
      if (m.setup) ws.send(JSON.stringify({ setupComplete: {} }));
      else if (m.clientContent) {
        const t = m.clientContent.turns[0].parts[0].text;
        if (t.includes("3초 동안 답이 없습니다")) { rec.tNudge = Date.now(); return; }
        ws.send(JSON.stringify({ toolCall: { functionCalls: [{ id: "m1", name: "ask_more", args: {} }] } }));
      } else if (m.toolResponse && m.toolResponse.functionResponses[0].name === "ask_more") {
        ws.send(JSON.stringify({ serverContent: { modelTurn: { parts: [{ inlineData: { data: sine(4800), mimeType: "audio/pcm;rate=24000" } }] } } }));   // 0.2초 "더 문의하실 게 없으신가요?"
        ws.send(JSON.stringify({ serverContent: { turnComplete: true } }));
        rec.tTurn = Date.now();
      }
    });
  });
  const cfg = { ...loadConfig({}), api: `http://127.0.0.1:${apiSrv.address().port}`, key: "secret", audioPort: 0, metaPort: 0,
    lines: { "07011112222": { code: "t", line: "reserve" } }, minReportSec: 0, geminiBase: `ws://127.0.0.1:${gem.address().port}` };
  const bridge = createBridge(cfg, () => {});
  const ports = await bridge.start();
  const uuid = Buffer.from("fedcba9876543210fedcba9876543210", "hex");
  const uid = [0, 4, 6, 8, 10].map((o, i) => uuid.subarray(o, [4, 6, 8, 10, 16][i]).toString("hex")).join("-");
  await fetch(`http://127.0.0.1:${ports.metaPort}/meta?uid=${uid}&from=01012345678&did=07011112222`);
  const sock = net.connect(ports.audioPort, "127.0.0.1");
  await new Promise((r) => sock.on("connect", r));
  sock.write(Buffer.concat([Buffer.from([0x01, 0, 16]), uuid])); sock.on("data", () => {});
  const tone = Buffer.alloc(320); for (let i = 0; i < 160; i++) tone.writeInt16LE(Math.round(3000 * Math.sin(i / 5)), i * 2);
  const quiet = Buffer.alloc(320); for (let i = 0; i < 160; i++) quiet.writeInt16LE(Math.round(150 * Math.sin(i / 3)), i * 2);   // 선로 잡음 수준
  const hdr = Buffer.from([0x10, 320 >> 8, 320 & 255]);
  const tick = setInterval(() => {
    if (sock.destroyed) return;
    const since = rec.tTurn ? Date.now() - rec.tTurn : -1;
    const talking = speakFromMs != null && since >= speakFromMs && since < speakFromMs + speakForMs;
    sock.write(Buffer.concat([hdr, talking ? tone : quiet]));
  }, 20);
  const t0 = Date.now();
  while (!rec.tNudge && Date.now() - t0 < 15000) await wait(50);
  clearInterval(tick);
  const after = rec.tNudge - rec.tTurn;
  await bridge.stop(); sock.destroy(); gem.close(); apiSrv.close();
  return after;
}
{
  const a = await moreScenario("무응답", null, 0);
  assert.ok(a >= 3000 && a < 3800, "무응답이면 약 3초 뒤 마무리: " + a);
  console.log("무응답 3초 마무리: 통과 (" + a + "ms)");
  const b = await moreScenario("2.7초에 말 시작", 2700, 2000);
  assert.ok(b >= 2700 + 2000, "말하는 중에는 마무리하지 않음: " + b);
  console.log("3초 직전 발화 → 말하는 동안 마무리 보류: 통과 (말 끝난 뒤 " + (b - 4700) + "ms에 마무리)");
}

await scenario("휴대폰 발신번호", "+821012345678", "01012345678", ["끝 네 자리 5678", "caller"]);
await scenario("번호 숨김", "anonymous", "", ["알 수 없거나 문자를 받을 수 없는"]);
console.log("모든 시험 통과");
process.exit(0);
