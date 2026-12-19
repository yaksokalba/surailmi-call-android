-- 헤이콜 본사 관리자: 회사 전용 로그인 (아이디 1개, 비밀번호는 해시로만 저장)
create table if not exists ops_company (
  id text primary key, pw_hash text not null, fails int not null default 0,
  locked_until timestamptz, updated_at timestamptz not null default now()
);
alter table ops_company enable row level security;
