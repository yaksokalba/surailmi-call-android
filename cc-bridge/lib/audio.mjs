// 전화 음성(8kHz) ↔ Gemini 음성(입력 16kHz, 출력 24kHz) 변환. 16비트 정수 PCM, 모노.

// Buffer → Int16Array (바이트 정렬 문제를 피하려고 복사)
export function bytesToI16(buf) {
  const u = Uint8Array.from(buf);
  return new Int16Array(u.buffer, 0, u.length >> 1);
}
export function i16ToBytes(i16) {
  return Buffer.from(i16.buffer, i16.byteOffset, i16.length * 2);
}

// 8kHz → 16kHz (직선 보간). 조각이 이어져도 끊김 없도록 마지막 값을 기억
export class Up2 {
  constructor() { this.last = 0; }
  process(i16) {
    const out = new Int16Array(i16.length * 2);
    let p = this.last;
    for (let i = 0; i < i16.length; i++) {
      const s = i16[i];
      out[2 * i] = (p + s) >> 1;
      out[2 * i + 1] = s;
      p = s;
    }
    this.last = p;
    return out;
  }
}

// 24kHz → 8kHz (3개 평균 = 간단한 저역 필터 겸용). 3의 배수가 아닌 조각은 남겨뒀다 이어서 처리
export class Down3 {
  constructor() { this.rest = []; }
  process(i16) {
    const src = this.rest.length ? Int16Array.from([...this.rest, ...i16]) : i16;
    const n = Math.floor(src.length / 3);
    const out = new Int16Array(n);
    for (let i = 0; i < n; i++) out[i] = Math.round((src[3 * i] + src[3 * i + 1] + src[3 * i + 2]) / 3);
    this.rest = Array.from(src.subarray(n * 3));
    return out;
  }
}

export const b64 = (bytes) => Buffer.from(bytes).toString("base64");
export const unb64 = (s) => Buffer.from(s, "base64");

// 발신번호 정리: 숫자만 남기고 +82 → 0. 휴대폰(01x)만 문자 발송 가능
export function normPhone(raw) {
  let d = String(raw ?? "").replace(/\D/g, "");
  if (d.startsWith("82") && d.length >= 11) d = "0" + d.slice(2);
  return d;
}
export const isMobile = (d) => /^01[016789]\d{7,8}$/.test(d);
