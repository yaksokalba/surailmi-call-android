-- 카운터 기기 등록 (비밀번호를 한 번 넣으면 그 기기는 보기·채팅 답장을 비밀번호 없이 사용, 수정은 비밀번호)
create table if not exists cc_devices (
  id bigint generated always as identity primary key,
  shop_code text not null,
  token_hash text not null unique,
  created_at timestamptz not null default now()
);
create index if not exists cc_devices_shop_idx on cc_devices (shop_code, created_at);
alter table cc_devices enable row level security;
