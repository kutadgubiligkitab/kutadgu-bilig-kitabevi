-- Stage 163: permanent Latin web names for authors, translators and publishers.
-- MANUAL REVIEW/APPLY ONLY. Gives /author/<name>, /translator/<name> and /publisher/<name>.
-- A web name is chosen once and never changes, even if the display name is edited.
-- Adds one column, one trigger and two public read functions. No book, credit or
-- name is changed.
BEGIN;
SET LOCAL lock_timeout = '2s';
SET LOCAL statement_timeout = '30s';
LOCK TABLE public.catalog_identities IN SHARE ROW EXCLUSIVE MODE;

ALTER TABLE public.catalog_identities ADD COLUMN IF NOT EXISTS web_slug text;
CREATE UNIQUE INDEX IF NOT EXISTS catalog_identities_web_slug_uidx
  ON public.catalog_identities (web_slug);

CREATE OR REPLACE FUNCTION public.kutadgu_credit_slug_base(p_name text)
RETURNS text LANGUAGE plpgsql IMMUTABLE STRICT
SET search_path = pg_catalog, public
AS $fold$
DECLARE
  v_map constant jsonb := '{"ا": "a", "آ": "a", "ب": "b", "پ": "p", "ت": "t", "ث": "s", "ج": "j", "چ": "ch", "ح": "h", "خ": "x", "د": "d", "ذ": "z", "ر": "r", "ز": "z", "ژ": "zh", "س": "s", "ش": "sh", "ص": "s", "ض": "z", "ط": "t", "ظ": "z", "ع": "", "غ": "gh", "ف": "f", "ق": "q", "ك": "k", "ک": "k", "گ": "g", "ڭ": "ng", "ل": "l", "م": "m", "ن": "n", "ھ": "h", "ه": "h", "و": "o", "ۇ": "u", "ۆ": "o", "ۈ": "u", "ۋ": "w", "ې": "e", "ى": "i", "ي": "y", "ئ": "", "ە": "e", "ة": "e"}'::jsonb;
  v_name text := lower(normalize(p_name, NFKC));
  v_out text := '';
  v_char text;
  i integer;
BEGIN
  FOR i IN 1..char_length(v_name) LOOP
    v_char := substr(v_name, i, 1);
    IF v_char ~ '^[a-z0-9]$' THEN v_out := v_out || v_char;
    ELSIF v_map ? v_char THEN v_out := v_out || (v_map->>v_char);
    ELSIF v_char ~ '[[:space:]]' OR position(v_char IN '-_/\.,،؛;:()[]&+|·•«»"''') > 0 THEN v_out := v_out || '-';
    END IF;
  END LOOP;
  v_out := btrim(regexp_replace(v_out, '-+', '-', 'g'), '-');
  -- Long names are cut after a whole word.
  IF char_length(v_out) > 60 THEN
    v_out := left(v_out, 61);
    v_out := CASE WHEN position('-' IN v_out) > 0 THEN regexp_replace(v_out, '-[^-]*$', '') ELSE left(v_out, 60) END;
  END IF;
  RETURN coalesce(nullif(v_out, ''), 'name');
END;
$fold$;
REVOKE ALL ON FUNCTION public.kutadgu_credit_slug_base(text) FROM PUBLIC, anon, authenticated, service_role;

CREATE OR REPLACE FUNCTION public.kutadgu_assign_credit_slug()
RETURNS trigger LANGUAGE plpgsql SECURITY DEFINER
SET search_path = pg_catalog, public
AS $assign$
DECLARE
  v_base text;
  v_candidate text;
  v_number integer := 1;
BEGIN
  IF TG_OP = 'UPDATE' AND OLD.web_slug IS NOT NULL THEN
    NEW.web_slug := OLD.web_slug;
    RETURN NEW;
  END IF;
  -- One name at a time, so two new names cannot take the same spelling.
  PERFORM pg_advisory_xact_lock(163, 1);
  v_base := public.kutadgu_credit_slug_base(NEW.display_name);
  v_candidate := v_base;
  WHILE EXISTS (SELECT 1 FROM public.catalog_identities i WHERE i.web_slug = v_candidate AND i.id <> NEW.id) LOOP
    v_number := v_number + 1;
    v_candidate := v_base || '-' || v_number::text;
  END LOOP;
  NEW.web_slug := v_candidate;
  RETURN NEW;
END;
$assign$;
REVOKE ALL ON FUNCTION public.kutadgu_assign_credit_slug() FROM PUBLIC, anon, authenticated, service_role;

DROP TRIGGER IF EXISTS catalog_identities_web_slug ON public.catalog_identities;
CREATE TRIGGER catalog_identities_web_slug
  BEFORE INSERT OR UPDATE OF web_slug ON public.catalog_identities
  FOR EACH ROW EXECUTE FUNCTION public.kutadgu_assign_credit_slug();

-- Existing names, oldest first, so the oldest keeps the plain spelling.
DO $backfill$
DECLARE v_id uuid;
BEGIN
  FOR v_id IN SELECT id FROM public.catalog_identities WHERE web_slug IS NULL ORDER BY created_at, id LOOP
    UPDATE public.catalog_identities SET web_slug = NULL WHERE id = v_id;
  END LOOP;
  IF NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conrelid = 'public.catalog_identities'::regclass AND conname = 'catalog_identities_web_slug_format') THEN
    ALTER TABLE public.catalog_identities ADD CONSTRAINT catalog_identities_web_slug_format
      CHECK (web_slug ~ '^[a-z0-9]+(-[a-z0-9]+)*$' AND char_length(web_slug) <= 80);
  END IF;
END;
$backfill$;
ALTER TABLE public.catalog_identities ALTER COLUMN web_slug SET NOT NULL;
COMMENT ON COLUMN public.catalog_identities.web_slug IS
  'Permanent Latin spelling used in /author/, /translator/ and /publisher/ addresses.';

-- One name, found by its web name or (for old /author/<id> links) by its id.
-- Only names that appear on a book customers can see.
CREATE OR REPLACE FUNCTION public.find_public_credit(p_slug text DEFAULT NULL, p_id uuid DEFAULT NULL)
RETURNS jsonb LANGUAGE sql STABLE SECURITY DEFINER
SET search_path = pg_catalog, public
AS $find$
  SELECT jsonb_build_object('name', i.display_name, 'slug', i.web_slug)
  FROM public.catalog_identities i
  WHERE (i.web_slug = p_slug OR i.id = p_id)
    AND EXISTS (
      SELECT 1 FROM public.book_credits c JOIN public.books b ON b.id = c.book_id
      WHERE c.identity_id = i.id AND b.is_active
    )
  LIMIT 1;
$find$;
REVOKE ALL ON FUNCTION public.find_public_credit(text, uuid) FROM PUBLIC, anon, authenticated, service_role;
GRANT EXECUTE ON FUNCTION public.find_public_credit(text, uuid) TO anon, authenticated;

-- Web names for up to 24 display names at once (the links on a book page and old ?author= links).
CREATE OR REPLACE FUNCTION public.find_public_credit_slugs(p_names text[])
RETURNS jsonb LANGUAGE sql STABLE SECURITY DEFINER
SET search_path = pg_catalog, public
AS $slugs$
  SELECT coalesce(jsonb_object_agg(wanted.name, i.web_slug), '{}'::jsonb)
  FROM (SELECT DISTINCT n AS name FROM unnest(p_names[1:24]) AS n WHERE n IS NOT NULL AND char_length(n) <= 500) AS wanted
  JOIN public.catalog_identities i ON i.name_key = public.catalog_identity_key(wanted.name)
  WHERE EXISTS (
    SELECT 1 FROM public.book_credits c JOIN public.books b ON b.id = c.book_id
    WHERE c.identity_id = i.id AND b.is_active
  );
$slugs$;
REVOKE ALL ON FUNCTION public.find_public_credit_slugs(text[]) FROM PUBLIC, anon, authenticated, service_role;
GRANT EXECUTE ON FUNCTION public.find_public_credit_slugs(text[]) TO anon, authenticated;

NOTIFY pgrst, 'reload schema';
COMMIT;
