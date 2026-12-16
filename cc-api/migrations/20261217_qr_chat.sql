-- 객실 QR 1:1 채팅 (1단계) — 헤이콜 Supabase(surailmi-call). 여러 번 실행해도 안전
create table if not exists cc_chat (
  id bigint generated always as identity primary key,
  shop_code text not null,
  room_id bigint not null,
  who text not null check (who in ('guest', 'staff')),
  text text not null,
  lang text,
  created_at timestamptz not null default now()
);
create index if not exists cc_chat_room_idx on cc_chat (room_id, id);
create index if not exists cc_chat_shop_idx on cc_chat (shop_code, created_at desc);
-- 다른 cc_ 표와 같이 서버(서비스 키)만 접근
alter table cc_chat enable row level security;
