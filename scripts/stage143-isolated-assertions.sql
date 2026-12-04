-- Stage 143 assertions (after stage141 + 142 assertions and STAGE143, same throwaway database). Never production.
\set ADMIN '22222222-2222-4222-8222-222222222222'
\set USER1 '11111111-1111-4111-8111-111111111111'
DO $$
DECLARE ed uuid := gen_random_uuid(); ed2 uuid := gen_random_uuid(); vid uuid := gen_random_uuid(); vid2 uuid := gen_random_uuid(); vbad uuid := gen_random_uuid();
        perm record; r jsonb; n_ev int;
BEGIN
  INSERT INTO public.reading_editions (id, edition_key, kind, title) VALUES (ed, 'dg-c143a', 'digital', 'Confirm test'), (ed2, 'dg-c143b', 'digital', 'Already confirmed');
  INSERT INTO public.reading_versions (id, edition_id, seq, version, status, source_key, page_count, verified_at) VALUES
    (vid, ed, 1, 'v1', 'prepared', 'reading-source/c143a', 1, now()), (vid2, ed2, 1, 'v1', 'prepared', 'reading-source/c143b', 1, now()), (vbad, ed, 2, 'v2', 'uploaded', 'reading-source/c143c', NULL, NULL);
  INSERT INTO public.reading_pages (version_id, page_id, ord, number, fit_key, fit_width, fit_height, fingerprint) VALUES
    (vid, 'p1', 1, 1, 'reading-pages/c143a/p1.fit.webp', 10, 10, '0000000000000011'), (vid2, 'p1', 1, 1, 'reading-pages/c143b/p1.fit.webp', 10, 10, '0000000000000012');

  -- 1. Not allowed for anon, a signed-in non-admin, or an admin without AAL2.
  PERFORM public.t_as_user(NULL, NULL, 'anon');
  PERFORM public.t_expect_fail(format('SELECT public.reading_admin_publish_confirmed(%L,%L,true)', ed, vid), 'denied');
  PERFORM public.t_as_user('11111111-1111-4111-8111-111111111111', 'aal2');
  PERFORM public.t_expect_fail(format('SELECT public.reading_admin_publish_confirmed(%L,%L,true)', ed, vid), 'Admin');
  PERFORM public.t_as_user('22222222-2222-4222-8222-222222222222', 'aal1');
  PERFORM public.t_expect_fail(format('SELECT public.reading_admin_publish_confirmed(%L,%L,true)', ed, vid), 'AAL2');

  -- 2. Unchecked confirmation: refused, nothing recorded, nothing published.
  PERFORM public.t_as_user('22222222-2222-4222-8222-222222222222', 'aal2');
  PERFORM public.t_expect_fail(format('SELECT public.reading_admin_publish_confirmed(%L,%L,false)', ed, vid), 'confirmed');
  PERFORM public.t_expect_fail(format('SELECT public.reading_admin_publish_confirmed(%L,%L,NULL)', ed, vid), 'confirmed');
  RESET ROLE;
  IF EXISTS (SELECT 1 FROM public.reading_permissions WHERE edition_id = ed) THEN RAISE EXCEPTION 'a refused confirmation left a permission row'; END IF;

  -- 3. A version that cannot be published rolls the confirmation back with it (atomic).
  PERFORM public.t_as_user('22222222-2222-4222-8222-222222222222', 'aal2');
  PERFORM public.t_expect_fail(format('SELECT public.reading_admin_publish_confirmed(%L,%L,true)', ed, vbad), 'prepared');
  RESET ROLE;
  IF EXISTS (SELECT 1 FROM public.reading_permissions WHERE edition_id = ed) THEN RAISE EXCEPTION 'failed publish must not keep the confirmation'; END IF;

  -- 4. Confirm + publish with no holder/basis/note: succeeds; nothing invented; admin and time recorded.
  PERFORM public.t_as_user('22222222-2222-4222-8222-222222222222', 'aal2');
  r := public.reading_admin_publish_confirmed(ed, vid, true);
  RESET ROLE;
  IF (r->'edition'->>'status') <> 'published' THEN RAISE EXCEPTION 'not published: %', r; END IF;
  SELECT * INTO perm FROM public.reading_permissions WHERE edition_id = ed;
  IF perm.rights_holder IS NOT NULL OR perm.basis IS NOT NULL OR perm.evidence_note IS NOT NULL OR perm.evidence_key IS NOT NULL THEN RAISE EXCEPTION 'optional details were fabricated: %', perm; END IF;
  IF perm.confirmed_by IS DISTINCT FROM '22222222-2222-4222-8222-222222222222'::uuid OR perm.confirmed_at IS NULL OR perm.confirmed_at < now() - interval '1 minute' THEN RAISE EXCEPTION 'confirming admin/time not recorded: %', perm; END IF;
  IF (SELECT count(*) FROM public.reading_events WHERE edition_id = ed AND action = 'permission_confirmed') <> 1 THEN RAISE EXCEPTION 'confirmation event missing'; END IF;
  IF (SELECT audience FROM public.reading_editions WHERE id = ed) <> 'preview' THEN RAISE EXCEPTION 'publishing must not change the audience'; END IF;

  -- 5. A second call (already confirmed) keeps who/when and does not need the box; optional details typed now are kept.
  PERFORM public.t_as_user('22222222-2222-4222-8222-222222222222', 'aal2');
  PERFORM public.reading_admin_publish_confirmed(ed, vid, false, '  Holder X ', 'oral_permission', ' note ');
  RESET ROLE;
  SELECT * INTO perm FROM public.reading_permissions WHERE edition_id = ed;
  IF perm.rights_holder <> 'Holder X' OR perm.basis <> 'oral_permission' OR perm.evidence_note <> 'note' OR perm.confirmed_at IS NULL THEN RAISE EXCEPTION 'optional details not stored: %', perm; END IF;
  IF (SELECT count(*) FROM public.reading_events WHERE edition_id = ed AND action = 'permission_confirmed') <> 1 THEN RAISE EXCEPTION 'confirmation must be logged once'; END IF;

  -- 6. An invalid basis is refused by the table check, and the publish is rolled back.
  PERFORM public.t_as_user('22222222-2222-4222-8222-222222222222', 'aal2');
  PERFORM public.t_expect_fail(format('SELECT public.reading_admin_publish_confirmed(%L,%L,true,NULL,%L)', ed2, vid2, 'made_up'), 'check');
  RESET ROLE;
  IF (SELECT status FROM public.reading_editions WHERE id = ed2) = 'published' THEN RAISE EXCEPTION 'bad basis must not publish'; END IF;

  -- 7. Preserve an existing confirmed record exactly (a Stage 141 style record with holder + basis).
  RESET ROLE;
  INSERT INTO public.reading_permissions (edition_id, rights_holder, basis, evidence_note, confirmed_by, confirmed_at) VALUES (ed2, 'Old Holder', 'owned', 'old evidence', '11111111-1111-4111-8111-111111111111', now() - interval '3 days');
  PERFORM public.t_as_user('22222222-2222-4222-8222-222222222222', 'aal2');
  PERFORM public.reading_admin_publish_confirmed(ed2, vid2, false);
  RESET ROLE;
  SELECT * INTO perm FROM public.reading_permissions WHERE edition_id = ed2;
  IF perm.rights_holder <> 'Old Holder' OR perm.basis <> 'owned' OR perm.evidence_note <> 'old evidence' OR perm.confirmed_by <> '11111111-1111-4111-8111-111111111111'::uuid OR perm.confirmed_at > now() - interval '2 days' THEN RAISE EXCEPTION 'existing permission record was not preserved: %', perm; END IF;
  IF (SELECT status FROM public.reading_editions WHERE id = ed2) <> 'published' THEN RAISE EXCEPTION 'edition with preserved permission should publish'; END IF;

  -- 8. The old strict function is unchanged: still demands holder + basis.
  PERFORM public.t_as_user('22222222-2222-4222-8222-222222222222', 'aal2');
  PERFORM public.t_expect_fail(format('SELECT public.reading_admin_set_permission(%L,NULL,NULL,NULL,NULL,true)', ed), 'rights holder');
  RESET ROLE;
  RAISE NOTICE 'PASS stage143: confirm+publish atomic, unchecked refused, nothing fabricated, admin/time recorded, existing record preserved, AAL2 enforced';
END $$;
