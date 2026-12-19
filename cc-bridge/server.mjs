// 콜센터 전화 중계 서버
// 전화(Asterisk, AudioSocket 8kHz) ↔ Gemini Live ↔ cc-api(예약·알림 도구)
// 손님 번호는 DB에 저장하지 않고 통화 중 메모리에서만 쓴다. (예약 번호는 cc-api가 7일 뒤 삭제)
import net from "node:net";
import http from "node:http";
import { pathToFileURL } from "node:url";
import { WebSocket } from "ws";
import { Up2, Down3, bytesToI16, i16ToBytes, b64, unb64, normPhone, isMobile } from "./lib/audio.mjs";
import { TOOLS, buildPrompt } from "./lib/prompt.mjs";

const FRAME = 320; // 8kHz·16bit·20ms
const VOICE_RMS = 800;        // 전화 음성 세기 기준(16bit). 이보다 크면 손님이 말하는 중으로 봄 (선로 잡음은 보통 100~300)
const VOICE_HOLD_MS = 1200;   // 마지막 말소리 후 이 시간 안이면 '말하는 중'
const MORE_MAX_DEFER_MS = 10000;   // 말소리 때문에 무응답 마무리를 미루는 최대 시간

export function loadConfig(env = process.env) {
  return {
    api: env.CC_API_URL || "https://gddlzjcoavndcrjfbpcb.supabase.co/functions/v1/cc-api",
    key: env.CC_BRIDGE_KEY || "",
    host: env.BIND || "127.0.0.1",
    audioPort: +(env.AUDIOSOCKET_PORT || 8090),
    metaPort: +(env.META_PORT || 8099),
    maxConc: +(env.MAX_CONCURRENT || 4),
    maxSec: +(env.MAX_CALL_SEC || 900),
    minReportSec: +(env.MIN_REPORT_SEC ?? 5),   // 이보다 짧게 끊긴 통화는 사장님께 따로 알리지 않음
    // 걸려온 070 번호(숫자만) → { code: 매장코드, line: reserve|guest }
    lines: JSON.parse(env.LINES || "{}"),
    defCode: env.DEFAULT_CODE || "",
    defLine: env.DEFAULT_LINE === "guest" ? "guest" : "reserve",
    geminiBase: env.GEMINI_WS_BASE || "wss://generativelanguage.googleapis.com",
  };
}

const ts = () => new Date().toISOString().slice(11, 19);

export function createBridge(cfg, log = (...a) => console.log(ts(), ...a)) {
  const metas = new Map();     // uid → { from, did, at }
  let active = 0;
  const calls = new Set();

  async function api(body) {
    const r = await fetch(cfg.api, {
      method: "POST", headers: { "Content-Type": "application/json" },
      body: JSON.stringify(body), signal: AbortSignal.timeout(20000),
    });
    return r.json();
  }

  // ------------------------------------------------ 한 통화
  class Call {
    constructor(sock, uid, meta) {
      this.sock = sock; this.uid = uid; this.meta = meta || {};
      this.up = new Up2(); this.down = new Down3();
      this.inAcc = []; this.inN = 0;
      this.outBuf = Buffer.alloc(0); this.t0 = 0; this.sent = 0;
      this.ws = null; this.ready = false; this.done = false;
      this.reported = false; this.hangAfterTurn = false; this.askMore = false; this.moreTimer = null; this.lang = "";
      this.startedAt = Date.now();
      const d = normPhone(this.meta.from);
      this.callerNum = isMobile(d) ? d : "";
      this.callerRaw = d;
    }
    tag() { return (this.uid || "").slice(0, 8); }

    writeFrame(kind, payload) {
      if (this.sock.destroyed) return;
      const h = Buffer.from([kind, payload.length >> 8, payload.length & 255]);
      this.sock.write(Buffer.concat([h, payload]));
    }

    async run() {
      const did = normPhone(this.meta.did);
      const route = cfg.lines[did] || (cfg.defCode ? { code: cfg.defCode, line: cfg.defLine } : null);
      if (!route) { log("call", this.tag(), "경로 없음 did=", did || "?"); return this.finish("no_route"); }
      this.route = route;
      let start;
      try { start = await api({ action: "start", code: route.code, line: route.line, bridge_key: cfg.key }); }
      catch (e) { log("call", this.tag(), "start 실패", String(e).slice(0, 100)); return this.finish("start_fail"); }
      if (!start.ok) { log("call", this.tag(), "start 거절", start.error); return this.finish("start_denied"); }
      if (this.done) { // 시작 중 손님이 끊음 — 통화 기록만 닫음
        api({ action: "end", code: route.code, callId: start.callId, sess: start.sess }).catch(() => {});
        return;
      }
      this.start = start;
      this.openGemini();
      this.maxTimer = setTimeout(() => this.finish("max_time"), cfg.maxSec * 1000);
      this.pacer = setInterval(() => this.pump(), 10);
    }

    openGemini() {
      const s = this.start;
      const ep = s.ver === "v1alpha" ? "v1alpha" : "v1beta";
      const url = `${cfg.geminiBase}/ws/google.ai.generativelanguage.${ep}.GenerativeService.BidiGenerateContentConstrained?access_token=${encodeURIComponent(s.token)}`;
      const ws = new WebSocket(url); this.ws = ws;
      const callerInfo = { known: !!this.callerNum, last4: this.callerNum.slice(-4) };
      ws.on("open", () => {
        ws.send(JSON.stringify({ setup: {
          model: "models/" + s.model,
          generationConfig: { responseModalities: ["AUDIO"], speechConfig: { voiceConfig: { prebuiltVoiceConfig: { voiceName: "Kore" } } } },
          systemInstruction: { parts: [{ text: buildPrompt(s, this.route.line, callerInfo) }] },
          tools: TOOLS,
          inputAudioTranscription: {}, outputAudioTranscription: {},
          realtimeInputConfig: { automaticActivityDetection: { startOfSpeechSensitivity: "START_SENSITIVITY_LOW", silenceDurationMs: 700 } },
        } }));
      });
      ws.on("message", (data) => {
        let m; try { m = JSON.parse(data.toString()); } catch { return; }
        this.onGemini(m);
      });
      ws.on("close", (code) => { if (!this.done) { log("call", this.tag(), "AI 연결 끊김", code); this.finish("ai_closed"); } });
      ws.on("error", (e) => log("call", this.tag(), "AI 오류", String(e.message || e).slice(0, 100)));
    }

    onGemini(m) {
      if (m.setupComplete) {
        this.ready = true;
        this.ws.send(JSON.stringify({ clientContent: { turns: [{ role: "user", parts: [{ text: "(전화가 연결되었습니다. 첫 인사를 하세요.)" }] }], turnComplete: true } }));
        return;
      }
      const sc = m.serverContent;
      if (sc) {
        if (sc.interrupted) { this.outBuf = Buffer.alloc(0); this.clearMoreTimer(); }
        if (sc.inputTranscription && sc.inputTranscription.text && String(sc.inputTranscription.text).trim()) { this.clearMoreTimer(); this.askMore = false; }   // 손님이 말함 → 무응답 종료 취소
        if (sc.modelTurn && sc.modelTurn.parts) for (const p of sc.modelTurn.parts) {
          if (p.inlineData && p.inlineData.data) {
            const pcm24 = bytesToI16(unb64(p.inlineData.data));
            this.outBuf = Buffer.concat([this.outBuf, i16ToBytes(this.down.process(pcm24))]);
          }
        }
        if (sc.turnComplete) {
          if (this.outBuf.length % FRAME) this.outBuf = Buffer.concat([this.outBuf, Buffer.alloc(FRAME - (this.outBuf.length % FRAME))]);
          if (this.hangAfterTurn) this.hangWhenDrained();
          else if (this.askMore) this.armMoreTimer();
        }
      }
      if (m.toolCall && m.toolCall.functionCalls) for (const fc of m.toolCall.functionCalls) this.runTool(fc);
    }

    // "더 문의하실 게 없으신가요?" 뒤 3초 무응답이면 AI에게 마무리를 시킴 (AI 말이 다 나간 뒤부터 3초)
    clearMoreTimer() { if (this.moreTimer) { clearTimeout(this.moreTimer); this.moreTimer = null; } }
    armMoreTimer(deferredMs = 0) {
      this.clearMoreTimer();
      const wait = deferredMs ? 1500 : Math.ceil(this.outBuf.length / FRAME) * 20 + 3000;
      this.moreTimer = setTimeout(() => {
        this.moreTimer = null;
        if (this.done || !this.askMore || this.hangAfterTurn || !this.ws || this.ws.readyState !== 1) return;
        // 3초가 다 되기 직전에 손님이 말을 시작했는데 글자 변환이 아직 안 왔으면 끊지 않고 조금 더 기다림
        if (Date.now() - (this.lastVoiceAt || 0) < VOICE_HOLD_MS && deferredMs < MORE_MAX_DEFER_MS) {
          log("call", this.tag(), "무응답 마무리 보류: 손님 말소리 감지");
          return this.armMoreTimer(deferredMs + 1500);
        }
        this.askMore = false;
        log("call", this.tag(), "손님 3초 무응답 → 마무리");
        this.ws.send(JSON.stringify({ clientContent: { turns: [{ role: "user", parts: [{ text: "(손님이 3초 동안 답이 없습니다. 더 문의가 없는 것으로 보고 report_call을 호출한 뒤 짧게 작별 인사를 하고 hang_up을 호출하세요.)" }] }], turnComplete: true } }));
      }, wait);
    }

    // 말을 20ms 간격으로 한 조각씩 전화로 내보냄
    pump() {
      if (this.done || this.outBuf.length < FRAME) { this.t0 = 0; return; }
      const now = Date.now();
      if (!this.t0) { this.t0 = now - 20; this.sent = 0; }
      let allowed = Math.floor((now - this.t0) / 20) - this.sent;
      while (allowed-- > 0 && this.outBuf.length >= FRAME) {
        this.writeFrame(0x10, this.outBuf.subarray(0, FRAME));
        this.outBuf = this.outBuf.subarray(FRAME); this.sent++;
      }
    }

    // 전화 → AI (40ms 모아서 전송)
    onPhoneAudio(buf) {
      if (!this.ready || this.done || !this.ws || this.ws.readyState !== 1) return;
      const up = this.up.process(bytesToI16(buf));
      let sq = 0; for (let i = 0; i < up.length; i++) sq += up[i] * up[i];
      if (up.length && Math.sqrt(sq / up.length) > VOICE_RMS) this.lastVoiceAt = Date.now();   // 글자 변환(STT)보다 먼저 말소리를 알아챔
      this.inAcc.push(up); this.inN += up.length;
      if (this.inN >= 640) {
        const all = new Int16Array(this.inN); let o = 0;
        for (const c of this.inAcc) { all.set(c, o); o += c.length; }
        this.inAcc = []; this.inN = 0;
        this.ws.send(JSON.stringify({ realtimeInput: { audio: { data: b64(i16ToBytes(all)), mimeType: "audio/pcm;rate=16000" } } }));
      }
    }

    async runTool(fc) {
      const args = fc.args && typeof fc.args === "object" ? { ...fc.args } : {};
      // 손님 번호는 AI에게 글자로 주지 않고 여기서 채움
      if ("phone" in args && String(args.phone).toLowerCase() === "caller") {
        if (this.callerNum) args.phone = this.callerNum; else { args.phone = ""; }
      }
      if (fc.name === "report_call") { this.reported = true; if (args.language) this.lang = String(args.language); }
      let res;
      if (fc.name === "ask_more") {
        res = { ok: true }; this.askMore = true;
      } else if (fc.name === "hang_up") {
        res = { ok: true }; this.hangAfterTurn = true; this.askMore = false; this.clearMoreTimer();
        this.hangTimer = setTimeout(() => this.finish("hang_up_timeout"), 8000);
      } else {
        try {
          const j = await api({ action: "tool", code: this.route.code, name: fc.name, args, callId: this.start.callId, sess: this.start.sess });
          res = j.ok ? j.result : { ok: false, reason: j.error };
        } catch { res = { ok: false, reason: "network" }; }
      }
      if (!this.done && this.ws && this.ws.readyState === 1)
        this.ws.send(JSON.stringify({ toolResponse: { functionResponses: [{ id: fc.id, name: fc.name, response: { result: res } }] } }));
    }

    hangWhenDrained() {
      const t = setInterval(() => {
        if (this.done) return clearInterval(t);
        if (this.outBuf.length < FRAME) { clearInterval(t); setTimeout(() => this.finish("hang_up"), 500); }
      }, 100);
    }

    async finish(reason) {
      if (this.done) return;
      this.done = true;
      clearTimeout(this.maxTimer); clearTimeout(this.hangTimer); clearTimeout(this.moreTimer); clearInterval(this.pacer);
      try { this.ws && this.ws.close(); } catch { /* */ }
      const sec = Math.round((Date.now() - this.startedAt) / 1000);
      const st = this.start;
      if (st && st.callId) {
        try {
          // AI가 보고 없이 끊겼으면 사장님이 놓치지 않게 직접 보고 (발신번호 포함, 7일 뒤 알림 기록과 함께 삭제)
          if (!this.reported && sec >= cfg.minReportSec) {
            const who = this.callerRaw ? this.callerRaw : "번호 표시 없음";
            await api({ action: "tool", code: this.route.code, name: "report_call", callId: st.callId, sess: st.sess,
              args: { result: "callback", needs_callback: true, language: this.lang || "ko",
                summary: `통화가 정리 없이 끝남(${reason}, ${sec}초). 발신번호 ${who}` } });
          }
          await api({ action: "end", code: this.route.code, callId: st.callId, sess: st.sess, lang: this.lang });
        } catch (e) { log("call", this.tag(), "종료 기록 실패", String(e).slice(0, 80)); }
      }
      try { this.writeFrame(0x00, Buffer.alloc(0)); } catch { /* */ }
      setTimeout(() => this.sock.destroy(), 200);
      active--; calls.delete(this);
      log("call", this.tag(), "종료", reason, sec + "초", "line=" + (this.route ? this.route.line : "-"), "caller=" + (this.callerNum ? "***" + this.callerNum.slice(-4) : this.callerRaw ? "비휴대폰" : "없음"));
    }
  }

  // ------------------------------------------------ AudioSocket 서버 (Asterisk 연결)
  const audioServer = net.createServer((sock) => {
    let buf = Buffer.alloc(0); let call = null; let closed = false;
    sock.on("data", (d) => {
      buf = Buffer.concat([buf, d]);
      while (buf.length >= 3) {
        const kind = buf[0], len = buf.readUInt16BE(1);
        if (buf.length < 3 + len) break;
        const payload = buf.subarray(3, 3 + len); buf = buf.subarray(3 + len);
        if (kind === 0x01 && !call) {
          const uid = payload.length === 16
            ? [payload.subarray(0, 4), payload.subarray(4, 6), payload.subarray(6, 8), payload.subarray(8, 10), payload.subarray(10, 16)].map((x) => x.toString("hex")).join("-")
            : payload.toString("utf8");
          if (active >= cfg.maxConc) { log("동시 통화 한도", cfg.maxConc); sock.destroy(); return; }
          active++;
          const meta = metas.get(uid); metas.delete(uid);
          call = new Call(sock, uid, meta); calls.add(call);
          log("call", call.tag(), "시작", "did=" + (normPhone(meta && meta.did) || "?"));
          call.run().catch((e) => { log("call", call.tag(), "오류", String(e).slice(0, 100)); call.finish("error"); });
        } else if (kind === 0x10 && call) call.onPhoneAudio(payload);
        else if (kind === 0x00 && call) call.finish("caller_hangup");
      }
    });
    const gone = () => { if (closed) return; closed = true; if (call && !call.done) call.finish("socket_closed"); };
    sock.on("close", gone); sock.on("error", gone);
  });

  // ------------------------------------------------ 메타 서버 (Asterisk 다이얼플랜이 발신/착신 번호를 알려줌, 내부 전용)
  const metaServer = http.createServer((req, res) => {
    const u = new URL(req.url, "http://x");
    if (u.pathname === "/meta") {
      const uid = u.searchParams.get("uid") || "";
      if (uid) metas.set(uid, { from: u.searchParams.get("from") || "", did: u.searchParams.get("did") || "", at: Date.now() });
      res.end("ok"); return;
    }
    if (u.pathname === "/health") { res.setHeader("Content-Type", "application/json"); res.end(JSON.stringify({ ok: true, active })); return; }
    res.statusCode = 404; res.end("no");
  });
  const sweep = setInterval(() => { const t = Date.now() - 60000; for (const [k, v] of metas) if (v.at < t) metas.delete(k); }, 30000);
  sweep.unref();

  return {
    start: () => new Promise((ok) => {
      audioServer.listen(cfg.audioPort, cfg.host, () => metaServer.listen(cfg.metaPort, cfg.host, () => {
        log("중계 서버 시작", `audiosocket ${cfg.host}:${audioServer.address().port}`, `meta ${metaServer.address().port}`);
        ok({ audioPort: audioServer.address().port, metaPort: metaServer.address().port });
      }));
    }),
    stop: async () => { clearInterval(sweep); for (const c of calls) await c.finish("shutdown"); audioServer.close(); metaServer.close(); },
    stats: () => ({ active }),
  };
}

if (import.meta.url === pathToFileURL(process.argv[1] || "").href) {
  const cfg = loadConfig();
  if (!cfg.key) console.warn("경고: CC_BRIDGE_KEY 가 비어 있음 — cc-api 가 통화 시작을 거절함");
  const b = createBridge(cfg);
  b.start();
  const bye = () => b.stop().then(() => process.exit(0));
  process.on("SIGTERM", bye); process.on("SIGINT", bye);
}
