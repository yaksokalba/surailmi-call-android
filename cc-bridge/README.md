# cc-bridge — 콜센터 전화 중계 서버

070 번호로 들어온 전화의 음성을 AI(Gemini Live)에 이어 주고, AI의 도구 호출(빈방 조회·방 잡기·결제 문자·직원 호출·사장님 보고)을 `cc-api`로 넘기는 서버입니다.

```
손님 → 휴대폰 착신전환 → 070(중계 SBC) → Asterisk → [AudioSocket] → cc-bridge → Gemini Live
                                                              └→ cc-api(Supabase) → 헤이콜 알림 / 문자
```

- 전화 쪽: Asterisk의 AudioSocket(8kHz 16비트). 발신번호·걸려온 번호는 다이얼플랜이 `/meta`로 먼저 알려줌
- AI 쪽: Supabase `cc-api`가 통화마다 발급하는 1회용 토큰으로 접속 (Gemini 키는 서버에 두지 않음)
- 손님 번호: 메모리에서만 사용. AI에는 끝 4자리만 알려주고, 문자 발송 때 `phone: caller`를 서버가 실제 번호로 바꿔 전달
- AI가 보고 없이 끊기면(손님이 먼저 끊음 등) 발신번호를 담아 사장님께 "회신 필요"로 자동 보고

## 시험 (이 컴퓨터에서 가능한 것)

```
npm install
npm test
```

가짜 전화·가짜 Gemini·가짜 cc-api로 한 통화를 통째로 돌려 확인합니다 (음성 변환, 20ms 간격 재생, 발신번호 치환, 자동 보고, 끊기 순서).
실제 Gemini·Supabase·Asterisk·070 회선과의 연결은 **아직 시험하지 않았습니다.**

## 설치 순서 (개통 때)

1. Supabase 비밀값 `CC_BRIDGE_KEY` 에 16자 이상 임의 문자열 저장 → `cc-api` 새로 배포 (`/cc-api/index.ts`)
2. 고정 공인 IP가 있는 작은 서버(무료 한도 클라우드 VM 등)에 Asterisk 20 + Node 20 설치
3. 이 폴더를 `/opt/cc-bridge` 에 두고 `npm install --omit=dev`, `.env.example` → `.env` 작성(키 포함)
4. `cc-bridge.service` 를 systemd에 등록해 24시간 실행, `/health` (127.0.0.1:8099)로 확인
5. `asterisk/extensions_cc.conf` 포함, 중계(SBC) 쪽 pjsip 설정은 중계 업체가 알려주는 값(주소·포트·코덱)대로
6. 070 번호 개통 → 시험 통화로 **발신번호가 표시되는지** 확인 → 휴대폰에 착신전환(항상 전환) 설정

## 개통 전 확인할 것

- 발신번호 전달: 착신전환된 전화에 원래 손님 번호가 오는지 통신사마다 다름 (안 오면 AI가 번호를 물어봄)
- 예약폰/투숙객폰 구분: 070 번호를 두 개 개통해 `LINES`로 나누는 것이 가장 확실
- 동시 통화 수 = 중계 채널 수 (2채널 계약이면 3번째 전화는 연결 안 됨)
- 서버는 8090(AudioSocket)·8099(메타)를 내부(127.0.0.1)로만 열어둘 것
