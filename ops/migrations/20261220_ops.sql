-- 헤이콜 운영자 통계: 운영자 목록, 날짜·가게별 일일 집계(원본이 지워져도 남도록 저장)
create table if not exists ops_admins (shop_code text primary key);
insert into ops_admins(shop_code) values ('stayprimera1') on conflict do nothing;

create table if not exists ops_daily (
  day date not null, shop_code text not null,
  calls int not null default 0, call_sec int not null default 0, call_cost int not null default 0,
  calls_reserve int not null default 0, calls_guest int not null default 0, calls_cb int not null default 0,
  msgs_req int not null default 0, msgs_info int not null default 0,
  sms_sent int not null default 0, sms_failed int not null default 0,
  bookings int not null default 0, bookings_paid int not null default 0, bookings_canceled int not null default 0,
  pg_paid int not null default 0, pg_amount bigint not null default 0,
  tr_rows int not null default 0,
  primary key (day, shop_code)
);
alter table ops_admins enable row level security;
alter table ops_daily enable row level security;

create or replace function ops_snapshot(p_days int default 35) returns void
language sql security definer set search_path = public as $$
  with lim as (select (now() at time zone 'Asia/Seoul')::date - p_days as d0),
  c as (select (started_at at time zone 'Asia/Seoul')::date day, shop_code,
          count(*) calls, coalesce(sum(seconds),0) sec, coalesce(sum(cost_won),0) cost,
          count(*) filter (where line='reserve') cr, count(*) filter (where line='guest') cg,
          count(*) filter (where needs_callback) cb
        from cc_calls, lim where (started_at at time zone 'Asia/Seoul')::date >= lim.d0 group by 1,2),
  m as (select (created_at at time zone 'Asia/Seoul')::date day, shop_code,
          count(*) filter (where kind='req') req, count(*) filter (where kind='info') info
        from cc_msgs, lim where (created_at at time zone 'Asia/Seoul')::date >= lim.d0 group by 1,2),
  s as (select (created_at at time zone 'Asia/Seoul')::date day, shop_code,
          count(*) filter (where status='sent') sent, count(*) filter (where status='failed') failed
        from cc_sms, lim where (created_at at time zone 'Asia/Seoul')::date >= lim.d0 group by 1,2),
  b as (select (created_at at time zone 'Asia/Seoul')::date day, shop_code,
          count(*) n, count(*) filter (where status in ('paid','confirmed')) paid, count(*) filter (where status='canceled') canc
        from cc_bookings, lim where (created_at at time zone 'Asia/Seoul')::date >= lim.d0 group by 1,2),
  p as (select (paid_at at time zone 'Asia/Seoul')::date day, shop_code, count(*) n, coalesce(sum(amount),0) amt
        from pg_payments, lim where paid_at is not null and status in ('paid','done','DONE') and (paid_at at time zone 'Asia/Seoul')::date >= lim.d0 group by 1,2),
  t as (select (created_at at time zone 'Asia/Seoul')::date day, shop_code, count(*) n
        from cc_tr_cache, lim where (created_at at time zone 'Asia/Seoul')::date >= lim.d0 group by 1,2),
  k as (select day, shop_code from c union select day, shop_code from m union select day, shop_code from s
        union select day, shop_code from b union select day, shop_code from p union select day, shop_code from t)
  insert into ops_daily as o (day, shop_code, calls, call_sec, call_cost, calls_reserve, calls_guest, calls_cb, msgs_req, msgs_info,
      sms_sent, sms_failed, bookings, bookings_paid, bookings_canceled, pg_paid, pg_amount, tr_rows)
  select k.day, k.shop_code, coalesce(c.calls,0), coalesce(c.sec,0), coalesce(c.cost,0), coalesce(c.cr,0), coalesce(c.cg,0), coalesce(c.cb,0),
         coalesce(m.req,0), coalesce(m.info,0), coalesce(s.sent,0), coalesce(s.failed,0),
         coalesce(b.n,0), coalesce(b.paid,0), coalesce(b.canc,0), coalesce(p.n,0), coalesce(p.amt,0), coalesce(t.n,0)
  from k left join c using (day, shop_code) left join m using (day, shop_code) left join s using (day, shop_code)
         left join b using (day, shop_code) left join p using (day, shop_code) left join t using (day, shop_code)
  on conflict (day, shop_code) do update set
    calls = greatest(o.calls, excluded.calls), call_sec = greatest(o.call_sec, excluded.call_sec), call_cost = greatest(o.call_cost, excluded.call_cost),
    calls_reserve = greatest(o.calls_reserve, excluded.calls_reserve), calls_guest = greatest(o.calls_guest, excluded.calls_guest), calls_cb = greatest(o.calls_cb, excluded.calls_cb),
    msgs_req = greatest(o.msgs_req, excluded.msgs_req), msgs_info = greatest(o.msgs_info, excluded.msgs_info),
    sms_sent = greatest(o.sms_sent, excluded.sms_sent), sms_failed = greatest(o.sms_failed, excluded.sms_failed),
    bookings = greatest(o.bookings, excluded.bookings), bookings_paid = greatest(o.bookings_paid, excluded.bookings_paid), bookings_canceled = greatest(o.bookings_canceled, excluded.bookings_canceled),
    pg_paid = greatest(o.pg_paid, excluded.pg_paid), pg_amount = greatest(o.pg_amount, excluded.pg_amount), tr_rows = greatest(o.tr_rows, excluded.tr_rows);
$$;
revoke all on function ops_snapshot(int) from public, anon, authenticated;
