-- Takes Stage 179 away again. The times of the last name changes are lost; every name stays as it is, and may be
-- changed at any time again.
BEGIN;

CREATE OR REPLACE FUNCTION pg_temp.patch(p_fn text, p_old text, p_new text)
RETURNS void LANGUAGE plpgsql AS $$
DECLARE v_def text := pg_get_functiondef(p_fn::regprocedure);
BEGIN
  IF position(p_old IN v_def) = 0 THEN RETURN; END IF;
  EXECUTE replace(v_def, p_old, p_new);
END
$$;

SELECT pg_temp.patch('private.reading_profile_json(uuid)',
  '''visibility'', private.reading_visibility(p_user), ''nameChangeAt'', private.reading_name_change_at(p_user))',
  '''visibility'', private.reading_visibility(p_user))');
SELECT pg_temp.patch('public.reading_profile_save(text,text)',
  'RETURN private.reading_profile_json(v_uid) || private.reading_name_refused(v_uid, v_name);',
  'RETURN private.reading_profile_json(v_uid);');
SELECT pg_temp.patch('public.reading_rules_accept(text,integer)',
  'RETURN private.reading_profile_json(v_uid) || private.reading_name_refused(v_uid, v_name);',
  'RETURN private.reading_profile_json(v_uid);');
SELECT pg_temp.patch('public._reading_progress_json(uuid)',
  '''editionId'', e.id, ''createdAt'', e.created_at, ''editionKey''',
  '''editionId'', e.id, ''editionKey''');

DROP TRIGGER IF EXISTS reading_name_limit ON public.reading_member_profiles;
DROP FUNCTION IF EXISTS private.reading_name_limit();
DROP FUNCTION IF EXISTS private.reading_name_change_at(uuid);
DROP FUNCTION IF EXISTS private.reading_name_refused(uuid, text);
ALTER TABLE public.reading_member_profiles DROP COLUMN IF EXISTS name_changed_at;

COMMIT;
