-- 채팅 읽음 표시
alter table cc_chat add column if not exists read_at timestamptz;
