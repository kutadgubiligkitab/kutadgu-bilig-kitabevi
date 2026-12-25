-- Stage 179. Needs Stages 176 and 178. Safe to run again.
-- 1) A reading member changes the name shown with comments and posts at most once in 30 days. The first name does not
--    count; the shop's admin accounts are not limited. The photo and the line about yourself can always be changed.
-- 2) The admin's list of reading books learns when each book was uploaded, to show the newest first.
BEGIN;

-- ---------------------------------------------------------------- the name, once in 30 days

ALTER TABLE public.reading_member_profiles ADD COLUMN IF NOT EXISTS name_changed_at timestamptz;

-- One rule for every way the name is written: a change that comes too soon keeps the old name; whatever else is being
-- saved in the same step is saved.
CREATE OR REPLACE FUNCTION private.reading_name_limit()
RETURNS trigger LANGUAGE plpgsql SECURITY DEFINER SET search_path = pg_catalog, public AS $$
BEGIN
  IF NEW.display_name IS NOT DISTINCT FROM OLD.display_name OR btrim(coalesce(OLD.display_name, '')) = '' THEN RETURN NEW; END IF;
  IF EXISTS (SELECT 1 FROM public.admin_users a WHERE a.user_id = NEW.user_id) THEN RETURN NEW; END IF;
  IF OLD.name_changed_at > now() - interval '30 days' THEN
    NEW.display_name := OLD.display_name;
  ELSE
    NEW.name_changed_at := now();
  END IF;
  RETURN NEW;
END
$$;
REVOKE ALL ON FUNCTION private.reading_name_limit() FROM PUBLIC, anon, authenticated;

DROP TRIGGER IF EXISTS reading_name_limit ON public.reading_member_profiles;
CREATE TRIGGER reading_name_limit BEFORE UPDATE OF display_name ON public.reading_member_profiles
  FOR EACH ROW EXECUTE FUNCTION private.reading_name_limit();

-- when this member may next change the name; null when they may now
CREATE OR REPLACE FUNCTION private.reading_name_change_at(p_user uuid)
RETURNS timestamptz LANGUAGE sql STABLE SET search_path = pg_catalog, public AS $$
  SELECT m.name_changed_at + interval '30 days' FROM public.reading_member_profiles m
   WHERE m.user_id = p_user AND m.name_changed_at > now() - interval '30 days'
     AND NOT EXISTS (SELECT 1 FROM public.admin_users a WHERE a.user_id = p_user)
$$;
-- added to a save's answer when the name asked for was not taken
CREATE OR REPLACE FUNCTION private.reading_name_refused(p_user uuid, p_name text)
RETURNS jsonb LANGUAGE sql STABLE SET search_path = pg_catalog, public AS $$
  SELECT CASE WHEN EXISTS (SELECT 1 FROM public.reading_member_profiles m WHERE m.user_id = p_user AND m.display_name IS DISTINCT FROM p_name)
    THEN '{"nameRefused": true}'::jsonb ELSE '{}'::jsonb END
$$;
REVOKE ALL ON FUNCTION private.reading_name_change_at(uuid), private.reading_name_refused(uuid, text) FROM PUBLIC, anon, authenticated;

-- ---------------------------------------------------------------- changes to existing functions

CREATE OR REPLACE FUNCTION pg_temp.patch(p_fn text, p_old text, p_new text)
RETURNS void LANGUAGE plpgsql AS $$
DECLARE v_def text := pg_get_functiondef(p_fn::regprocedure);
BEGIN
  IF position(p_new IN v_def) > 0 THEN RETURN; END IF;
  IF position(p_old IN v_def) = 0 THEN RAISE EXCEPTION 'Stage 179: % is not as expected', p_fn; END IF;
  EXECUTE replace(v_def, p_old, p_new);
END
$$;

SELECT pg_temp.patch('private.reading_profile_json(uuid)',
  '''visibility'', private.reading_visibility(p_user))',
  '''visibility'', private.reading_visibility(p_user), ''nameChangeAt'', private.reading_name_change_at(p_user))');
SELECT pg_temp.patch('public.reading_profile_save(text,text)',
  'RETURN private.reading_profile_json(v_uid);',
  'RETURN private.reading_profile_json(v_uid) || private.reading_name_refused(v_uid, v_name);');
SELECT pg_temp.patch('public.reading_rules_accept(text,integer)',
  'RETURN private.reading_profile_json(v_uid);',
  'RETURN private.reading_profile_json(v_uid) || private.reading_name_refused(v_uid, v_name);');
SELECT pg_temp.patch('public._reading_progress_json(uuid)',
  '''editionId'', e.id, ''editionKey''',
  '''editionId'', e.id, ''createdAt'', e.created_at, ''editionKey''');

COMMIT;
