-- 테스트 호텔용 미니 PMS (가상 객실·가상 예약 전용, 실제 결제·운영 가게와 분리)
-- 표는 모두 mp_ 로 시작. RLS를 켜고 정책을 두지 않아 서버(service_role)만 읽고 씀.
-- 재고 잠금: mp_nights(room_id, night) 기본키 → 같은 방·같은 밤은 DB가 한 건만 허용(동시 요청 안전)

create table if not exists mp_hotels (
  code text primary key,
  name text not null,
  clock_offset_sec bigint not null default 0,      -- 시험 시계: 실제 시각 + 이 초
  refund_fail_next int not null default 0,         -- 다음 모의 환불 N번 일부러 실패
  web_hold_min int not null default 30,            -- 홈페이지 예약 선점 시간(분)
  last_room_date date, last_room_id bigint,        -- 마지막 객실 1개 시험 날짜
  created_at timestamptz not null default now()
);
create table if not exists mp_rooms (
  id bigserial primary key,
  hotel text not null references mp_hotels(code) on delete cascade,
  name text not null, type text not null, cap int not null default 2, price int not null default 0
);
create sequence if not exists mp_booking_seq;
create table if not exists mp_bookings (
  no text primary key,
  hotel text not null references mp_hotels(code) on delete cascade,
  room_id bigint not null references mp_rooms(id) on delete cascade,
  checkin date not null, checkout date not null, guests int not null default 2,
  guest_name text, phone text, total int not null default 0,
  source text not null default 'web',              -- web / phone / seed
  status text not null default 'hold',             -- hold(방 잡음) / request(방 안 잡음, 야간) / confirmed / expired / canceled
  blocked boolean not null default true,
  hold_until timestamptz,
  pay_status text not null default 'unpaid',       -- unpaid / paid
  refund_status text not null default 'none',      -- none / pending / done / failed
  quote_amount int, quote_at timestamptz,
  created_at timestamptz not null default now(), created_test timestamptz,
  confirmed_at timestamptz, canceled_at timestamptz,
  check (checkout > checkin)
);
create index if not exists mp_bookings_hotel on mp_bookings(hotel, status);
create table if not exists mp_nights (
  room_id bigint not null references mp_rooms(id) on delete cascade,
  night date not null,
  booking_no text not null references mp_bookings(no) on delete cascade,
  primary key (room_id, night)
);
create table if not exists mp_payments (
  event_id text primary key,                       -- 같은 입금 이벤트 재전송은 여기서 걸러짐
  hotel text not null references mp_hotels(code) on delete cascade,
  booking_no text, amount int not null, result text not null,
  created_at timestamptz not null default now(), test_at timestamptz
);
create table if not exists mp_refunds (
  id bigserial primary key,
  hotel text not null references mp_hotels(code) on delete cascade,
  booking_no text not null references mp_bookings(no) on delete cascade,
  idem_key text not null unique,                   -- 예약 하나당 환불 하나
  amount int not null, status text not null default 'pending',   -- pending / failed / done
  attempts int not null default 0,
  created_at timestamptz not null default now(), done_at timestamptz
);
create table if not exists mp_events (
  id bigserial primary key,
  hotel text not null references mp_hotels(code) on delete cascade,
  booking_no text, kind text not null, detail jsonb not null default '{}',
  at timestamptz not null default now(), test_at timestamptz
);
create index if not exists mp_events_hotel on mp_events(hotel, id desc);

alter table mp_hotels enable row level security;
alter table mp_rooms enable row level security;
alter table mp_bookings enable row level security;
alter table mp_nights enable row level security;
alter table mp_payments enable row level security;
alter table mp_refunds enable row level security;
alter table mp_events enable row level security;

-- ------------------------------------------------------------ 시계·기록
create or replace function mp_now(p_hotel text) returns timestamptz language sql stable set search_path = public as $$
  select now() + make_interval(secs => coalesce((select clock_offset_sec from mp_hotels where code = p_hotel), 0))
$$;
create or replace function mp_today(p_hotel text) returns date language sql stable set search_path = public as $$
  select (mp_now(p_hotel) at time zone 'Asia/Seoul')::date
$$;
create or replace function mp_log(p_hotel text, p_no text, p_kind text, p_detail jsonb default '{}') returns void
language sql set search_path = public as $$
  insert into mp_events(hotel, booking_no, kind, detail, test_at) values (p_hotel, p_no, p_kind, coalesce(p_detail, '{}'), mp_now(p_hotel))
$$;

-- 선점 만료: 시험 시계 기준으로 지난 hold/request → expired, 재고 해제
create or replace function mp_expire(p_hotel text) returns int language plpgsql set search_path = public as $$
declare r record; n int := 0;
begin
  for r in select no, blocked from mp_bookings where hotel = p_hotel and status in ('hold','request')
           and hold_until is not null and hold_until < mp_now(p_hotel) for update skip locked loop
    delete from mp_nights where booking_no = r.no;
    update mp_bookings set status = 'expired' where no = r.no;
    perform mp_log(p_hotel, r.no, 'expired', jsonb_build_object('released', r.blocked));
    n := n + 1;
  end loop;
  return n;
end $$;

-- ------------------------------------------------------------ 빈 방 조회 (checkout 날은 비어 있음: night < checkout)
create or replace function mp_avail(p_hotel text, p_checkin date, p_checkout date, p_guests int) returns jsonb
language plpgsql set search_path = public as $$
declare out jsonb;
begin
  perform mp_expire(p_hotel);
  select coalesce(jsonb_agg(jsonb_build_object(
      'room_id', r.id, 'name', r.name, 'type', r.type, 'cap', r.cap, 'price', r.price,
      'total', r.price * (p_checkout - p_checkin),
      'free', not exists (select 1 from mp_nights n where n.room_id = r.id and n.night >= p_checkin and n.night < p_checkout)
    ) order by r.id), '[]')
    into out from mp_rooms r where r.hotel = p_hotel and r.cap >= p_guests;
  return out;
end $$;

-- ------------------------------------------------------------ 선점(결제 전)
-- p_block=false 이면 재고를 잡지 않는 접수(야간 정책). 확정 시점에 재고를 다시 시도함
create or replace function mp_hold(p_hotel text, p_room bigint, p_checkin date, p_checkout date, p_guests int,
  p_name text, p_phone text, p_source text, p_block boolean, p_until timestamptz) returns jsonb
language plpgsql set search_path = public as $$
declare rm record; v_no text; v_total int;
begin
  if p_checkout <= p_checkin or p_checkout - p_checkin > 14 then return jsonb_build_object('ok', false, 'reason', 'bad_dates'); end if;
  if p_checkin < mp_today(p_hotel) then return jsonb_build_object('ok', false, 'reason', 'past_date'); end if;
  select * into rm from mp_rooms where id = p_room and hotel = p_hotel;
  if not found then return jsonb_build_object('ok', false, 'reason', 'no_room'); end if;
  if p_guests > rm.cap then return jsonb_build_object('ok', false, 'reason', 'too_many_guests', 'max', rm.cap); end if;
  if (select count(*) from mp_bookings where hotel = p_hotel) >= 2000 then return jsonb_build_object('ok', false, 'reason', 'full_reset_needed'); end if;
  perform mp_expire(p_hotel);
  v_total := rm.price * (p_checkout - p_checkin);
  v_no := 'TH' || to_char(mp_today(p_hotel), 'MMDD') || '-' || lpad(nextval('mp_booking_seq')::text, 4, '0');
  begin
    insert into mp_bookings(no, hotel, room_id, checkin, checkout, guests, guest_name, phone, total, source, status, blocked, hold_until, created_test)
      values (v_no, p_hotel, p_room, p_checkin, p_checkout, p_guests, left(p_name, 30), left(p_phone, 20), v_total,
              p_source, case when p_block then 'hold' else 'request' end, p_block, p_until, mp_now(p_hotel));
    if p_block then
      insert into mp_nights(room_id, night, booking_no)
        select p_room, d::date, v_no from generate_series(p_checkin, p_checkout - 1, interval '1 day') d;
    end if;
  exception when unique_violation then
    perform mp_log(p_hotel, null, 'hold_rejected', jsonb_build_object('room', rm.name, 'checkin', p_checkin, 'checkout', p_checkout, 'source', p_source));
    return jsonb_build_object('ok', false, 'reason', 'just_taken');
  end;
  perform mp_log(p_hotel, v_no, case when p_block then 'held' else 'requested' end,
    jsonb_build_object('room', rm.name, 'checkin', p_checkin, 'checkout', p_checkout, 'total', v_total, 'until', p_until, 'source', p_source));
  return jsonb_build_object('ok', true, 'no', v_no, 'room', rm.name, 'total', v_total, 'blocked', p_block, 'hold_until', p_until);
end $$;

-- ------------------------------------------------------------ 모의 입금 (같은 event_id 재전송은 처리·통지 1회)
create or replace function mp_pay(p_hotel text, p_event text, p_no text, p_amount int) returns jsonb
language plpgsql set search_path = public as $$
declare b record; v_res text; prev record; v_ok boolean;
begin
  perform mp_expire(p_hotel);
  insert into mp_payments(event_id, hotel, booking_no, amount, result, test_at)
    values (p_event, p_hotel, p_no, p_amount, 'processing', mp_now(p_hotel)) on conflict (event_id) do nothing;
  if not found then
    select * into prev from mp_payments where event_id = p_event;
    perform mp_log(p_hotel, prev.booking_no, 'payment_duplicate', jsonb_build_object('event', p_event, 'first_result', prev.result));
    return jsonb_build_object('ok', true, 'duplicate', true, 'result', prev.result, 'no', prev.booking_no);
  end if;
  select * into b from mp_bookings where no = p_no and hotel = p_hotel for update;
  if not found then v_res := 'review_unknown';
  elsif b.status = 'confirmed' then v_res := 'review_double';
  elsif b.status = 'expired' then v_res := 'review_expired';
  elsif b.status = 'canceled' then v_res := 'review_canceled';
  elsif p_amount <> b.total then v_res := 'review_amount';
  else
    v_ok := true;
    if b.status = 'request' then     -- 야간 접수: 확정 시점에 재고를 잡아 봄
      begin
        insert into mp_nights(room_id, night, booking_no)
          select b.room_id, d::date, b.no from generate_series(b.checkin, b.checkout - 1, interval '1 day') d;
      exception when unique_violation then v_ok := false;
      end;
    end if;
    if v_ok then
      update mp_bookings set status = 'confirmed', blocked = true, pay_status = 'paid', hold_until = null, confirmed_at = mp_now(p_hotel) where no = b.no;
      v_res := 'confirmed';
      perform mp_log(p_hotel, b.no, 'confirmed', jsonb_build_object('event', p_event, 'amount', p_amount));
      perform mp_log(p_hotel, b.no, 'notify_guest', jsonb_build_object('text', '예약 확정 안내(모의)'));
    else v_res := 'review_conflict';
    end if;
  end if;
  update mp_payments set result = v_res where event_id = p_event;
  if v_res like 'review%' then perform mp_log(p_hotel, p_no, 'payment_review', jsonb_build_object('event', p_event, 'amount', p_amount, 'result', v_res)); end if;
  return jsonb_build_object('ok', true, 'duplicate', false, 'result', v_res, 'no', p_no);
end $$;

-- ------------------------------------------------------------ 취소: 환불 예정액 먼저 → 동의 후 취소
create or replace function mp_refund_policy(p_hotel text, p_no text) returns jsonb language plpgsql set search_path = public as $$
declare b record; d int; pct int;
begin
  select * into b from mp_bookings where no = p_no and hotel = p_hotel;
  if not found then return jsonb_build_object('ok', false, 'reason', 'not_found'); end if;
  d := b.checkin - mp_today(p_hotel);
  pct := case when b.pay_status <> 'paid' then 0 when d >= 3 then 100 when d >= 1 then 50 else 0 end;
  return jsonb_build_object('ok', true, 'days_before', d, 'pct', pct, 'amount', (b.total * pct / 100), 'status', b.status, 'pay_status', b.pay_status);
end $$;

create or replace function mp_cancel_quote(p_hotel text, p_no text) returns jsonb language plpgsql set search_path = public as $$
declare q jsonb; b record;
begin
  select * into b from mp_bookings where no = p_no and hotel = p_hotel for update;
  if not found then return jsonb_build_object('ok', false, 'reason', 'not_found'); end if;
  if b.status not in ('hold','request','confirmed') then return jsonb_build_object('ok', false, 'reason', 'not_cancelable', 'status', b.status); end if;
  q := mp_refund_policy(p_hotel, p_no);
  update mp_bookings set quote_amount = (q->>'amount')::int, quote_at = now() where no = p_no;
  perform mp_log(p_hotel, p_no, 'refund_quoted', q);
  return q || jsonb_build_object('valid_min', 10);
end $$;

create or replace function mp_cancel(p_hotel text, p_no text, p_agree int) returns jsonb language plpgsql set search_path = public as $$
declare b record; v_rid bigint; v_ramt int;
begin
  select * into b from mp_bookings where no = p_no and hotel = p_hotel for update;
  if not found then return jsonb_build_object('ok', false, 'reason', 'not_found'); end if;
  if b.status = 'canceled' then     -- 이미 취소: 같은 결과를 돌려줌(중복 요청)
    select id, amount into v_rid, v_ramt from mp_refunds where idem_key = 'cancel:' || p_no;
    return jsonb_build_object('ok', true, 'already', true, 'refund_id', v_rid, 'refund_amount', coalesce(v_ramt, 0), 'refund_status', b.refund_status);
  end if;
  if b.status not in ('hold','request','confirmed') then return jsonb_build_object('ok', false, 'reason', 'not_cancelable', 'status', b.status); end if;
  if b.quote_at is null or b.quote_at < now() - interval '10 minutes' then return jsonb_build_object('ok', false, 'reason', 'quote_required'); end if;
  if p_agree is distinct from b.quote_amount then return jsonb_build_object('ok', false, 'reason', 'quote_mismatch', 'quote', b.quote_amount); end if;
  delete from mp_nights where booking_no = p_no;
  update mp_bookings set status = 'canceled', canceled_at = mp_now(p_hotel),
    refund_status = case when b.quote_amount > 0 then 'pending' else 'none' end where no = p_no;
  perform mp_log(p_hotel, p_no, 'canceled', jsonb_build_object('agreed_refund', b.quote_amount));
  perform mp_log(p_hotel, p_no, 'inventory_released', jsonb_build_object('checkin', b.checkin, 'checkout', b.checkout));
  if b.quote_amount > 0 then
    insert into mp_refunds(hotel, booking_no, idem_key, amount) values (p_hotel, p_no, 'cancel:' || p_no, b.quote_amount)
      on conflict (idem_key) do nothing;
    select id into v_rid from mp_refunds where idem_key = 'cancel:' || p_no;
  end if;
  return jsonb_build_object('ok', true, 'already', false, 'refund_id', v_rid, 'refund_amount', b.quote_amount,
    'refund_status', case when b.quote_amount > 0 then 'pending' else 'none' end);
end $$;

-- 모의 환불 실행/재시도. 이미 완료면 아무것도 안 함(중복 요청에도 환불 완료는 1건)
create or replace function mp_refund_try(p_hotel text, p_refund bigint) returns jsonb language plpgsql set search_path = public as $$
declare rf record; fail boolean;
begin
  select * into rf from mp_refunds where id = p_refund and hotel = p_hotel for update;
  if not found then return jsonb_build_object('ok', false, 'reason', 'not_found'); end if;
  if rf.status = 'done' then
    perform mp_log(p_hotel, rf.booking_no, 'refund_duplicate_ignored', jsonb_build_object('refund_id', rf.id));
    return jsonb_build_object('ok', true, 'status', 'done', 'already', true, 'attempts', rf.attempts);
  end if;
  update mp_hotels set refund_fail_next = refund_fail_next - 1 where code = p_hotel and refund_fail_next > 0;
  fail := found;
  if fail then
    update mp_refunds set status = 'failed', attempts = attempts + 1 where id = rf.id;
    update mp_bookings set refund_status = 'failed' where no = rf.booking_no;
    perform mp_log(p_hotel, rf.booking_no, 'refund_failed', jsonb_build_object('refund_id', rf.id, 'amount', rf.amount, 'attempt', rf.attempts + 1));
    return jsonb_build_object('ok', true, 'status', 'failed', 'already', false, 'attempts', rf.attempts + 1);
  end if;
  update mp_refunds set status = 'done', attempts = attempts + 1, done_at = now() where id = rf.id;
  update mp_bookings set refund_status = 'done' where no = rf.booking_no;
  perform mp_log(p_hotel, rf.booking_no, 'refund_done', jsonb_build_object('refund_id', rf.id, 'amount', rf.amount, 'attempt', rf.attempts + 1, 'mock', true));
  return jsonb_build_object('ok', true, 'status', 'done', 'already', false, 'attempts', rf.attempts + 1);
end $$;

-- ------------------------------------------------------------ 초기화 + 가상 객실·무작위 예약 (같은 seed면 같은 결과)
create or replace function mp_seed(p_hotel text, p_seed int default 7) returns jsonb language plpgsql set search_path = public as $$
declare t0 date; i int; rid bigint; ci date; n int; v_no text; last_d date; last_r bigint; r record; made int := 0;
begin
  insert into mp_hotels(code, name) values (p_hotel, '테스트 호텔 (가상)') on conflict (code) do nothing;
  delete from mp_events where hotel = p_hotel; delete from mp_payments where hotel = p_hotel;
  delete from mp_refunds where hotel = p_hotel; delete from mp_bookings where hotel = p_hotel; delete from mp_rooms where hotel = p_hotel;
  update mp_hotels set refund_fail_next = 0 where code = p_hotel;
  insert into mp_rooms(hotel, name, type, cap, price) values
    (p_hotel, '101호', '디럭스', 2, 120000), (p_hotel, '102호', '디럭스', 2, 120000), (p_hotel, '103호', '디럭스', 2, 120000),
    (p_hotel, '201호', '스위트', 4, 220000), (p_hotel, '202호', '스위트', 4, 220000),
    (p_hotel, '301호', '패밀리', 6, 280000), (p_hotel, '302호', '패밀리', 6, 280000),
    (p_hotel, '401호', '펜트하우스', 8, 450000);
  t0 := mp_today(p_hotel);
  last_d := t0 + 7;
  select id into last_r from mp_rooms where hotel = p_hotel and name = '202호';
  perform setseed((p_seed % 1000) / 1000.0);
  for i in 1..40 loop
    select id into rid from mp_rooms where hotel = p_hotel order by id offset floor(random() * 8)::int limit 1;
    ci := t0 + floor(random() * 30)::int; n := 1 + floor(random() * 3)::int;
    continue when ci <= last_d and ci + n > last_d;          -- 시험 날짜는 아래에서 따로 채움
    v_no := 'TH' || to_char(t0, 'MMDD') || '-S' || lpad(i::text, 3, '0');
    begin
      insert into mp_bookings(no, hotel, room_id, checkin, checkout, guests, guest_name, total, source, status, pay_status, confirmed_at, created_test)
        select v_no, p_hotel, rid, ci, ci + n, 2, '가상손님' || i, price * n, 'seed', 'confirmed', 'paid', mp_now(p_hotel), mp_now(p_hotel) from mp_rooms where id = rid;
      insert into mp_nights(room_id, night, booking_no) select rid, d::date, v_no from generate_series(ci, ci + n - 1, interval '1 day') d;
      made := made + 1;
    exception when unique_violation then null;
    end;
  end loop;
  for r in select id, price from mp_rooms where hotel = p_hotel and id <> last_r order by id loop   -- 마지막 객실 1개 남기기
    v_no := 'TH' || to_char(t0, 'MMDD') || '-L' || r.id;
    insert into mp_bookings(no, hotel, room_id, checkin, checkout, guests, guest_name, total, source, status, pay_status, confirmed_at, created_test)
      values (v_no, p_hotel, r.id, last_d, last_d + 1, 2, '가상손님L', r.price, 'seed', 'confirmed', 'paid', mp_now(p_hotel), mp_now(p_hotel));
    insert into mp_nights(room_id, night, booking_no) values (r.id, last_d, v_no);
  end loop;
  update mp_hotels set last_room_date = last_d, last_room_id = last_r where code = p_hotel;
  perform mp_log(p_hotel, null, 'seeded', jsonb_build_object('seed', p_seed, 'random_bookings', made, 'last_room_date', last_d));
  return jsonb_build_object('ok', true, 'random_bookings', made, 'last_room_date', last_d);
end $$;

-- 서버(service_role)만 실행
do $$ declare f text; begin
  foreach f in array array['mp_now(text)','mp_today(text)','mp_log(text,text,text,jsonb)','mp_expire(text)','mp_avail(text,date,date,int)',
    'mp_hold(text,bigint,date,date,int,text,text,text,boolean,timestamptz)','mp_pay(text,text,text,int)','mp_refund_policy(text,text)',
    'mp_cancel_quote(text,text)','mp_cancel(text,text,int)','mp_refund_try(text,bigint)','mp_seed(text,int)'] loop
    execute format('revoke all on function %s from public, anon, authenticated', f);
    execute format('grant execute on function %s to service_role', f);
  end loop;
end $$;
