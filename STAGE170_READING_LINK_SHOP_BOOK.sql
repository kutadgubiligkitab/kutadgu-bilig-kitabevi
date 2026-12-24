-- Stage 170: link a free-reading book that was added on its own to the printed book that is in the shop now.
-- Before this stage such a reading book (kind 'digital') could never have a shop book. Now it can have one, set only by an
-- admin through reading_admin_link_book. Linking changes reading_editions.book_id and nothing else. No rows are changed here.
-- Rollback: STAGE170_READING_LINK_SHOP_BOOK_ROLLBACK.sql
BEGIN;

ALTER TABLE public.reading_editions DROP CONSTRAINT IF EXISTS reading_editions_kind_chk;
ALTER TABLE public.reading_editions ADD CONSTRAINT reading_editions_kind_chk CHECK (
  (kind = 'book' AND book_id IS NOT NULL AND title IS NULL AND author IS NULL AND cover_url IS NULL)
  OR (kind = 'digital' AND nullif(btrim(title), '') IS NOT NULL AND char_length(title) <= 300)
);

CREATE OR REPLACE FUNCTION public._reading_meta(p_edition public.reading_editions)
RETURNS jsonb LANGUAGE sql STABLE SECURITY DEFINER SET search_path = pg_catalog, public
AS $$
  SELECT CASE
    WHEN p_edition.kind = 'book' THEN (
      SELECT jsonb_build_object('title', btrim(b.title), 'author', btrim(coalesce(b.author, '')),
        -- the shop image wins; then the generated cover; then (as for digital editions) the first page of the PUBLISHED version
        'cover', coalesce(CASE WHEN EXISTS (SELECT 1 FROM public.reading_versions ov WHERE ov.id = p_edition.published_version_id AND ov.prep_params->>'useOwnCover' = 'true') THEN public._reading_generated_cover(p_edition) END,
                          nullif(btrim(coalesce(b.image_url, '')), ''), public._reading_generated_cover(p_edition),
                          (SELECT '/api/reading/asset/' || p_edition.edition_key || '/' || v.version || '/' || pg.page_id || '/fit.webp'
                           FROM public.reading_versions v JOIN public.reading_pages pg ON pg.version_id = v.id AND pg.ord = 1
                           WHERE v.id = p_edition.published_version_id)), 'bookId', b.id)
      FROM public.books b
      WHERE b.id = p_edition.book_id AND b.submission_status = 'approved' AND nullif(btrim(b.title), '') IS NOT NULL
    )
    ELSE jsonb_build_object('title', btrim(p_edition.title), 'author', btrim(coalesce(p_edition.author, '')),
      -- an explicit cover wins; then the generated cover; then (as before) the first page of the PUBLISHED version
      'cover', coalesce(CASE WHEN EXISTS (SELECT 1 FROM public.reading_versions ov WHERE ov.id = p_edition.published_version_id AND ov.prep_params->>'useOwnCover' = 'true') THEN public._reading_generated_cover(p_edition) END,
                        p_edition.cover_url, public._reading_generated_cover(p_edition),
                        (SELECT '/api/reading/asset/' || p_edition.edition_key || '/' || v.version || '/' || pg.page_id || '/fit.webp'
                         FROM public.reading_versions v JOIN public.reading_pages pg ON pg.version_id = v.id AND pg.ord = 1
                         WHERE v.id = p_edition.published_version_id)), 'bookId',
        -- a reading book linked to its printed copy: the shop book, only while it is approved
        (SELECT b.id FROM public.books b WHERE b.id = p_edition.book_id AND b.submission_status = 'approved'))
  END
$$;

-- p_book_id: the shop book to link, or NULL to unlink.
CREATE OR REPLACE FUNCTION public.reading_admin_link_book(p_edition_id uuid, p_book_id bigint)
RETURNS jsonb LANGUAGE plpgsql SECURITY DEFINER SET search_path = pg_catalog, public AS $$
DECLARE e public.reading_editions; b record;
BEGIN
  PERFORM public._reading_require_admin();
  SELECT * INTO e FROM public.reading_editions WHERE id = p_edition_id FOR UPDATE;
  IF NOT FOUND THEN RAISE EXCEPTION 'Reading edition not found' USING errcode = 'P0002'; END IF;
  IF e.kind <> 'digital' THEN RAISE EXCEPTION 'This reading book was made from a shop book and stays with it' USING errcode = '55006'; END IF;
  IF p_book_id IS NOT NULL THEN
    IF e.book_id IS NOT NULL AND e.book_id <> p_book_id THEN
      RAISE EXCEPTION 'Already linked to another shop book: unlink it first' USING errcode = '55006';
    END IF;
    SELECT id, submission_status INTO b FROM public.books WHERE id = p_book_id;
    IF NOT FOUND THEN RAISE EXCEPTION 'Book not found' USING errcode = 'P0002'; END IF;
    IF b.submission_status IS DISTINCT FROM 'approved' THEN RAISE EXCEPTION 'Only an approved book can be linked' USING errcode = '22023'; END IF;
    IF EXISTS (SELECT 1 FROM public.reading_editions x WHERE x.book_id = p_book_id AND x.id <> e.id) THEN
      RAISE EXCEPTION 'That shop book already has a reading book' USING errcode = '23505';
    END IF;
  END IF;
  UPDATE public.reading_editions SET book_id = p_book_id WHERE id = e.id AND book_id IS DISTINCT FROM p_book_id;
  RETURN jsonb_build_object('id', e.id, 'bookId', p_book_id);
END $$;
REVOKE ALL ON FUNCTION public.reading_admin_link_book(uuid, bigint) FROM PUBLIC, anon, authenticated, service_role;
GRANT EXECUTE ON FUNCTION public.reading_admin_link_book(uuid, bigint) TO authenticated;

NOTIFY pgrst, 'reload schema';
COMMIT;
