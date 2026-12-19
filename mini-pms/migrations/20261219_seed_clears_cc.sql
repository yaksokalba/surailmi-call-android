-- mp_seed: 시험 데이터를 다시 만들 때 콜센터 cc_bookings(testhotel)도 함께 비움
create or replace function mp_seed(p_hotel text, p_seed int default 7) returns jsonb language plpgsql set search_path = public as $$
declare t0 date; i int; rid bigint; ci date; n int; v_no text; last_d date; last_r bigint; r record; made int := 0;
begin
  insert into mp_hotels(code, name) values (p_hotel, '테스트 호텔 (가상)') on conflict (code) do nothing;
  delete from mp_events where hotel = p_hotel; delete from mp_payments where hotel = p_hotel;
  delete from mp_refunds where hotel = p_hotel; delete from mp_bookings where hotel = p_hotel; delete from mp_rooms where hotel = p_hotel;
  update mp_hotels set refund_fail_next = 0 where code = p_hotel;
  -- 콜센터 쪽 시험 예약도 같이 비움 (PMS 예약이 지워졌는데 콜센터에 남아 '취소·결제 안 됨'이 되는 일 방지)
  delete from cc_bookings where shop_code = p_hotel;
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
