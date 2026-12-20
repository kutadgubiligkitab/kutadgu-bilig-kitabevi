-- Stage 151 assertions. Run on a THROWAWAY Supabase branch only (never production):
-- it needs minimal books / book_price_history / admin_users tables, the stage 65 trigger,
-- is_kutadgu_admin(), and STAGE151_BOOK_PRICE_BATCHES.sql applied. Fixture books:
--   1:143.45 (original 200)  2:220.00  3:331.75  4:0.05  5:100.00, admin user 1111...1111.
-- Covers: whole-kuruş maths, all-or-nothing apply, duplicate request id, stale price,
-- rule mismatch, zero price, unknown book, aal1 / non-admin refusal, undo with skipped
-- books, double undo, nothing restorable, per-book history kinds, original_price untouched.
do $$
declare r jsonb; msg text; bid uuid;
  rid1 uuid := gen_random_uuid(); rid2 uuid := gen_random_uuid(); rid3 uuid := gen_random_uuid();
begin
  perform set_config('request.jwt.claims', '{"sub":"11111111-1111-1111-1111-111111111111","aal":"aal2","role":"authenticated"}', false);
  assert public.book_price_batch_new_cents(14345,'up',1000,0)=15780, 'math 157.80';
  assert public.book_price_batch_new_cents(33175,'up',1000,0)=36493, 'math 364.93';
  assert public.book_price_batch_new_cents(22000,'down',1500,2000)=16700, 'math down 15% and 20';
  r := public.apply_book_price_batch(rid1, '{"direction":"up","percent":10,"fixed":0,"text":"+10%"}',
    '[{"book_id":1,"old_price":143.45,"new_price":157.80},{"book_id":2,"old_price":220.00,"new_price":242.00},{"book_id":3,"old_price":331.75,"new_price":364.93}]');
  assert (r->>'duplicate')='false' and (r->>'book_count')='3', 'apply result';
  bid := (r->>'batch_id')::uuid;
  assert (select price from books where id=1)=157.80, 'book1 new';
  assert (select count(*) from book_price_history where change_kind='price_change')=3, 'history rows';
  assert (select original_price from books where id=1)=200, 'original untouched';
  assert (select price from books where id=5)=100.00, 'other book untouched';
  r := public.apply_book_price_batch(rid1, '{"direction":"up","percent":10,"fixed":0}', '[{"book_id":5,"old_price":100,"new_price":110}]');
  assert (r->>'duplicate')='true', 'duplicate flag';
  assert (select price from books where id=5)=100.00, 'dup no change';
  update books set price=221.00 where id=2;
  begin
    perform public.apply_book_price_batch(rid2, '{"direction":"up","percent":10,"fixed":0}',
      '[{"book_id":5,"old_price":100.00,"new_price":110.00},{"book_id":2,"old_price":220.00,"new_price":242.00}]');
    raise exception 'expected failure';
  exception when others then get stacked diagnostics msg = message_text; assert msg like 'PRICE_CHANGED:2', 'stale: '||msg; end;
  assert (select price from books where id=5)=100.00, 'atomic: book5 untouched';
  begin
    perform public.apply_book_price_batch(rid2, '{"direction":"up","percent":10,"fixed":0}', '[{"book_id":5,"old_price":100.00,"new_price":111.00}]');
    raise exception 'expected failure';
  exception when others then get stacked diagnostics msg = message_text; assert msg like 'RULE_MISMATCH:5', 'mismatch: '||msg; end;
  begin
    perform public.apply_book_price_batch(rid2, '{"direction":"down","percent":99,"fixed":0}', '[{"book_id":4,"old_price":0.05,"new_price":0.00}]');
    raise exception 'expected failure';
  exception when others then get stacked diagnostics msg = message_text; assert msg like 'NON_POSITIVE_PRICE:4', 'zero: '||msg; end;
  begin
    perform public.apply_book_price_batch(rid2, '{"direction":"up","percent":10,"fixed":0}', '[{"book_id":999,"old_price":100.00,"new_price":110.00}]');
    raise exception 'expected failure';
  exception when others then get stacked diagnostics msg = message_text; assert msg like 'PRICE_CHANGED:999', 'unknown: '||msg; end;
  perform set_config('request.jwt.claims', '{"sub":"11111111-1111-1111-1111-111111111111","aal":"aal1"}', false);
  begin perform public.apply_book_price_batch(rid3, '{"direction":"up","percent":10,"fixed":0}', '[{"book_id":5,"old_price":100.00,"new_price":110.00}]'); raise exception 'expected failure';
  exception when others then get stacked diagnostics msg = message_text; assert msg='Admin permission required', 'aal1: '||msg; end;
  perform set_config('request.jwt.claims', '{"sub":"22222222-2222-2222-2222-222222222222","aal":"aal2"}', false);
  begin perform public.undo_book_price_batch(bid); raise exception 'expected failure';
  exception when others then get stacked diagnostics msg = message_text; assert msg='Admin permission required', 'nonadmin: '||msg; end;
  perform set_config('request.jwt.claims', '{"sub":"11111111-1111-1111-1111-111111111111","aal":"aal2"}', false);
  r := public.undo_book_price_batch(bid);
  assert (r->>'restored')='2', 'restored 2: '||r::text;
  assert r->'skipped' = '[2]'::jsonb, 'skipped list '||r::text;
  assert (select price from books where id=1)=143.45 and (select price from books where id=3)=331.75, 'restored values';
  assert (select price from books where id=2)=221.00, 'changed book left alone';
  assert (select count(*) from book_price_history where change_kind='rollback')=2, 'rollback history';
  assert (select status from book_price_batches where id=bid)='undone', 'status';
  begin perform public.undo_book_price_batch(bid); raise exception 'expected failure';
  exception when others then get stacked diagnostics msg = message_text; assert msg='ALREADY_UNDONE', 'twice: '||msg; end;
  r := public.apply_book_price_batch(rid3, '{"direction":"down","percent":0,"fixed":10}', '[{"book_id":5,"old_price":100.00,"new_price":90.00}]');
  update books set price=95 where id=5;
  begin perform public.undo_book_price_batch((r->>'batch_id')::uuid); raise exception 'expected failure';
  exception when others then get stacked diagnostics msg = message_text; assert msg='NOTHING_RESTORABLE', 'nothing: '||msg; end;
end $$;
