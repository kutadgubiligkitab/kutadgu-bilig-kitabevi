-- Rollback for Stage 165: restores the dg-e52331f985 protection (Stage 148 and 149 definitions). Deleted editions, their pages and
-- their files are NOT restored; only an upload can bring a book back.

BEGIN;

CREATE OR REPLACE FUNCTION public._reading_protect_editions()
RETURNS trigger LANGUAGE plpgsql SET search_path = pg_catalog, public
AS $$
BEGIN
  IF TG_OP = 'DELETE' THEN
    IF OLD.edition_key = 'dg-e52331f985' THEN RAISE EXCEPTION 'Protected public edition cannot be deleted' USING errcode = '42501'; END IF;
    RETURN OLD;
  END IF;
  IF OLD.edition_key = 'dg-e52331f985' AND (
       NEW.audience IS DISTINCT FROM OLD.audience OR NEW.status IS DISTINCT FROM OLD.status
    OR NEW.published_version_id IS DISTINCT FROM OLD.published_version_id OR NEW.previous_version_id IS DISTINCT FROM OLD.previous_version_id
    OR NEW.kind IS DISTINCT FROM OLD.kind OR NEW.book_id IS DISTINCT FROM OLD.book_id OR NEW.title IS DISTINCT FROM OLD.title
    OR NEW.author IS DISTINCT FROM OLD.author OR NEW.cover_url IS DISTINCT FROM OLD.cover_url OR NEW.edition_key IS DISTINCT FROM OLD.edition_key
    OR NEW.locked IS DISTINCT FROM OLD.locked
  ) THEN
    RAISE EXCEPTION 'Protected public edition cannot be changed' USING errcode = '42501';
  END IF;
  IF NEW.audience = 'public' AND OLD.audience IS DISTINCT FROM 'public' THEN
    IF coalesce(current_setting('kutadgu.publish_job', true), '') = '' THEN
      RAISE EXCEPTION 'An edition can be made public only by a verified publish' USING errcode = '42501';
    END IF;
  END IF;
  RETURN NEW;
END
$$;
REVOKE ALL ON FUNCTION public._reading_protect_editions() FROM PUBLIC, anon, authenticated, service_role;

CREATE OR REPLACE FUNCTION public._reading_protect_versions()
RETURNS trigger LANGUAGE plpgsql SET search_path = pg_catalog, public
AS $$
DECLARE k_old text; k_new text;
BEGIN
  SELECT e.edition_key INTO k_old FROM public.reading_editions e WHERE e.id = OLD.edition_id;
  IF TG_OP = 'DELETE' THEN
    IF k_old = 'dg-e52331f985' THEN RAISE EXCEPTION 'Versions of the protected public edition cannot be deleted' USING errcode = '42501'; END IF;
    RETURN OLD;
  END IF;
  SELECT e.edition_key INTO k_new FROM public.reading_editions e WHERE e.id = NEW.edition_id;
  -- Checks both the old and the new parent: a version cannot be moved away from, or into, the protected edition.
  IF k_old IS DISTINCT FROM 'dg-e52331f985' AND k_new IS DISTINCT FROM 'dg-e52331f985' THEN RETURN NEW; END IF;
  IF NEW.status IS DISTINCT FROM OLD.status OR NEW.page_count IS DISTINCT FROM OLD.page_count OR NEW.version IS DISTINCT FROM OLD.version
     OR NEW.seq IS DISTINCT FROM OLD.seq OR NEW.edition_id IS DISTINCT FROM OLD.edition_id THEN
    RAISE EXCEPTION 'Versions of the protected public edition cannot be changed' USING errcode = '42501';
  END IF;
  RETURN NEW;
END
$$;
REVOKE ALL ON FUNCTION public._reading_protect_versions() FROM PUBLIC, anon, authenticated, service_role;
DROP TRIGGER IF EXISTS reading_versions_protect ON public.reading_versions;
CREATE TRIGGER reading_versions_protect BEFORE UPDATE OR DELETE ON public.reading_versions
  FOR EACH ROW EXECUTE FUNCTION public._reading_protect_versions();

CREATE OR REPLACE FUNCTION public._reading_protect_pages()
RETURNS trigger LANGUAGE plpgsql SET search_path = pg_catalog, public
AS $$
DECLARE vids uuid[]; hit boolean;
BEGIN
  -- Both the old and the new version are checked, so a page cannot be moved off the protected published version either.
  IF TG_OP = 'INSERT' THEN vids := ARRAY[NEW.version_id];
  ELSIF TG_OP = 'DELETE' THEN vids := ARRAY[OLD.version_id];
  ELSE vids := ARRAY[OLD.version_id, NEW.version_id];
  END IF;
  SELECT EXISTS (
    SELECT 1 FROM public.reading_editions e
    WHERE e.edition_key = 'dg-e52331f985' AND e.published_version_id = ANY (vids)
  ) INTO hit;
  IF hit THEN RAISE EXCEPTION 'Pages of the published protected public edition cannot be changed' USING errcode = '42501'; END IF;
  IF TG_OP = 'DELETE' THEN RETURN OLD; END IF;
  RETURN NEW;
END
$$;
REVOKE ALL ON FUNCTION public._reading_protect_pages() FROM PUBLIC, anon, authenticated, service_role;
DROP TRIGGER IF EXISTS reading_pages_protect ON public.reading_pages;
CREATE TRIGGER reading_pages_protect BEFORE INSERT OR UPDATE OR DELETE ON public.reading_pages
  FOR EACH ROW EXECUTE FUNCTION public._reading_protect_pages();

COMMIT;
