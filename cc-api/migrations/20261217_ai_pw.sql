-- 손님 QR 화면 AI 비밀번호 (가게 공통, 해시로만 저장)
alter table cc_settings add column if not exists ai_pw_hash text;
alter table cc_settings add column if not exists ai_fails int not null default 0;
alter table cc_settings add column if not exists ai_locked_until timestamptz;
