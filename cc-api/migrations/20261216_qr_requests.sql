-- 객실 QR 손님 요청 (1단계) — 헤이콜 Supabase 프로젝트(surailmi-call)의 SQL Editor 또는 apply_migration 으로 실행
-- 순서: 이 SQL 먼저 실행 → 그 다음 cc-api(index.ts) 새 버전 배포
-- 여러 번 실행해도 안전하게 작성됨 (if not exists)

alter table cc_rooms add column if not exists qr_token text;
alter table cc_rooms add column if not exists qr_on boolean not null default true;
create unique index if not exists cc_rooms_qr_token_key on cc_rooms (qr_token) where qr_token is not null;

alter table cc_msgs add column if not exists room_id bigint;
create index if not exists cc_msgs_room_idx on cc_msgs (room_id, created_at desc);

create table if not exists cc_qr_items (
  id bigint generated always as identity primary key,
  shop_code text not null,
  key text not null,
  kind text not null default 'qty' check (kind in ('qty', 'one')),
  max_qty int not null default 4 check (max_qty between 1 and 20),
  name_ko text not null,
  name_en text,
  name_ja text,
  name_zh text,
  active boolean not null default true,
  sort int not null default 0,
  unique (shop_code, key)
);
-- 다른 cc_ 표와 같이: 서버(서비스 키)만 접근. 브라우저에서 직접 읽지 못하게 막아 둠
alter table cc_qr_items enable row level security;
