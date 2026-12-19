-- 헤이콜 PG 연결: 가게별 PG 계정(비밀키 암호화), 결제 건, 처리 기록(중복 방지 키)
create table if not exists pg_accounts (
  shop_code text primary key,
  provider text not null check (provider in ('toss','portone_v2','portone_v1')),
  mode text not null default 'test' check (mode in ('test','live')),
  client_key text,                 -- 공개 키(토스 client key / 포트원 V1 imp_key)
  secret_enc text,                 -- 비밀키 (AES-GCM 암호문)
  webhook_secret_enc text,         -- 웹훅 서명 비밀값 (암호문, 선택)
  extra jsonb not null default '{}'::jsonb,   -- 포트원 V2 store_id·channel_key / V1 imp_code·pg
  active boolean not null default true,
  updated_at timestamptz not null default now()
);
create table if not exists pg_payments (
  id text primary key,             -- PG에 보내는 주문번호(orderId / paymentId / merchant_uid)
  token text not null,             -- 손님 결제 링크 확인용
  shop_code text not null,
  booking_id text not null,
  provider text not null,
  mode text not null default 'test',
  amount int not null check (amount > 0),
  order_name text,
  phone text,
  method text,                     -- card / vbank
  status text not null default 'ready' check (status in ('ready','waiting_deposit','paid','partial_canceled','canceled','failed','expired','review')),
  pg_tid text,
  vbank jsonb,
  canceled_amount int not null default 0,
  refunded int not null default 0,
  note text,
  expires_at timestamptz,
  paid_at timestamptz,
  created_at timestamptz not null default now()
);
create index if not exists pg_payments_booking on pg_payments(shop_code, booking_id);
create table if not exists pg_events (
  key text primary key,            -- 'refund:<결제ID>' 처럼 같은 일을 두 번 하지 않게 하는 고유 키
  shop_code text,
  payment_id text,
  kind text,
  detail jsonb,
  at timestamptz not null default now()
);
alter table pg_accounts enable row level security;
alter table pg_payments enable row level security;
alter table pg_events enable row level security;
