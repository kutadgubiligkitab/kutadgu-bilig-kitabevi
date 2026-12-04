-- Stage 141: free reading (private PDF editions, prepared page images, publication state).
-- MANUAL REVIEW/APPLY ONLY. No production application/CI may execute this migration.
-- Additive: creates new reading_* tables and functions. It does not alter or rewrite public.books or any existing table.
--
-- Access model
--   * Every reading_* table has RLS enabled, no policies, and no grants to anon/authenticated/service_role-by-default roles.
--     Nothing can read or write them directly through PostgREST.
--   * Staff work only through SECURITY DEFINER RPCs that require public.is_kutadgu_admin() AND an AAL2 session
--     (same rule as public.set_member_status).
--   * The preparation runner is not a user. It calls reading_runner_* RPCs with a long random token whose SHA-256 is stored in
--     reading_runner_tokens (the token itself is never stored). It receives no service_role key.
--   * Public clients (the app, the Worker) can only call reading_public_*, which return published editions and approved public
--     fields (title, author, cover URL, page geometry). Source PDF keys, permission evidence, job data, uploader ids and
--     filenames are never selected by a public function.
--   * Reading publication is independent of printed-book stock and sales visibility (books.is_active / stock are never read).
--     Linked metadata is read only from an APPROVED books row (submission_status = 'approved'); a pending or rejected staff
--     submission can therefore never leak its unreviewed fields through a reading endpoint.
BEGIN;
SET LOCAL lock_timeout = '2s';
SET LOCAL statement_timeout = '30s';

-- ---------------------------------------------------------------------------------------------------------------------------
-- Preflight: fail loudly instead of inventing fallbacks.
-- ---------------------------------------------------------------------------------------------------------------------------
DO $preflight$
BEGIN
  IF to_regclass('public.books') IS NULL THEN RAISE EXCEPTION 'Stage 141 requires public.books'; END IF;
  IF to_regprocedure('public.is_kutadgu_admin()') IS NULL THEN RAISE EXCEPTION 'Stage 141 requires public.is_kutadgu_admin()'; END IF;
  IF NOT EXISTS (SELECT 1 FROM information_schema.columns WHERE table_schema='public' AND table_name='books' AND column_name='submission_status') THEN
    RAISE EXCEPTION 'Stage 141 requires public.books.submission_status (Stage 92)';
  END IF;
  IF NOT EXISTS (SELECT 1 FROM information_schema.columns WHERE table_schema='public' AND table_name='books' AND column_name='image_url') THEN
    RAISE EXCEPTION 'Stage 141 requires public.books.image_url';
  END IF;
  IF to_regclass('public.reading_editions') IS NOT NULL THEN RAISE EXCEPTION 'Stage 141 is already applied (public.reading_editions exists)'; END IF;
END
$preflight$;

-- ---------------------------------------------------------------------------------------------------------------------------
-- Tables
-- ---------------------------------------------------------------------------------------------------------------------------
CREATE TABLE public.reading_editions (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  -- The public edition id the app uses (ReadingEditionSummary.editionId). Stable for the life of the edition.
  edition_key text NOT NULL UNIQUE CHECK (edition_key ~ '^[A-Za-z0-9][A-Za-z0-9._-]{2,63}$'),
  kind text NOT NULL CHECK (kind IN ('book', 'digital')),
  -- kind = 'book': metadata always comes from the linked books row. kind = 'digital': own metadata below.
  book_id bigint UNIQUE REFERENCES public.books(id) ON DELETE RESTRICT,
  title text,
  author text,
  cover_url text CHECK (cover_url IS NULL OR (cover_url ~ '^https://[^[:space:]]+$' AND char_length(cover_url) <= 2000)),
  status text NOT NULL DEFAULT 'draft' CHECK (status IN ('draft', 'published', 'hidden')),
  published_version_id uuid,
  previous_version_id uuid,
  created_by uuid,
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now(),
  published_at timestamptz,
  hidden_at timestamptz,
  CONSTRAINT reading_editions_kind_chk CHECK (
    (kind = 'book' AND book_id IS NOT NULL AND title IS NULL AND author IS NULL AND cover_url IS NULL)
    OR (kind = 'digital' AND book_id IS NULL AND nullif(btrim(title), '') IS NOT NULL AND char_length(title) <= 300)
  ),
  CONSTRAINT reading_editions_author_len_chk CHECK (author IS NULL OR char_length(author) <= 200),
  CONSTRAINT reading_editions_pointer_chk CHECK (status = 'draft' OR published_version_id IS NOT NULL)
);

CREATE TABLE public.reading_versions (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  edition_id uuid NOT NULL REFERENCES public.reading_editions(id) ON DELETE CASCADE,
  seq integer NOT NULL CHECK (seq >= 1),
  -- Public version string (ReadingEditionSummary.version). Changes whenever the prepared pages change.
  version text NOT NULL CHECK (version ~ '^[A-Za-z0-9][A-Za-z0-9._:-]{0,127}$'),
  status text NOT NULL DEFAULT 'uploading' CHECK (status IN ('uploading', 'uploaded', 'queued', 'preparing', 'prepared', 'failed', 'discarded', 'purged')),
  -- PRIVATE. Never returned by a public function.
  source_key text NOT NULL,
  source_filename text,
  source_bytes bigint CHECK (source_bytes IS NULL OR source_bytes > 0),
  source_sha256 text CHECK (source_sha256 IS NULL OR source_sha256 ~ '^[0-9a-f]{64}$'),
  source_page_count integer CHECK (source_page_count IS NULL OR source_page_count BETWEEN 1 AND 5000),
  page_count integer CHECK (page_count IS NULL OR page_count BETWEEN 1 AND 5000),
  prep_params jsonb NOT NULL DEFAULT '{}'::jsonb,
  prep_report jsonb,
  prep_error text,
  prepared_at timestamptz,
  -- Set only by the runner after it re-read every object it wrote. Publishing requires it.
  verified_at timestamptz,
  superseded_at timestamptz,
  -- Retention (see reading_runner_retention_purge): page images removed (status becomes 'purged'), original PDF removed.
  pages_purged_at timestamptz,
  source_purged_at timestamptz,
  created_by uuid,
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now(),
  UNIQUE (edition_id, seq),
  UNIQUE (edition_id, version),
  UNIQUE (source_key)
);

ALTER TABLE public.reading_editions
  ADD CONSTRAINT reading_editions_published_version_fk FOREIGN KEY (published_version_id) REFERENCES public.reading_versions(id) DEFERRABLE INITIALLY DEFERRED,
  ADD CONSTRAINT reading_editions_previous_version_fk FOREIGN KEY (previous_version_id) REFERENCES public.reading_versions(id) DEFERRABLE INITIALLY DEFERRED;

CREATE TABLE public.reading_pages (
  version_id uuid NOT NULL REFERENCES public.reading_versions(id) ON DELETE CASCADE,
  -- Stable source-page identity (ReadingPage.id). Unchanged for unchanged content across versions.
  page_id text NOT NULL CHECK (page_id ~ '^[A-Za-z0-9][A-Za-z0-9._:-]{0,127}$'),
  ord integer NOT NULL CHECK (ord >= 1),
  number integer NOT NULL CHECK (number >= 1),
  blank boolean NOT NULL DEFAULT false,
  fit_key text NOT NULL,
  fit_width integer NOT NULL CHECK (fit_width BETWEEN 1 AND 20000),
  fit_height integer NOT NULL CHECK (fit_height BETWEEN 1 AND 20000),
  zoom_key text,
  zoom_width integer CHECK (zoom_width IS NULL OR zoom_width BETWEEN 1 AND 20000),
  zoom_height integer CHECK (zoom_height IS NULL OR zoom_height BETWEEN 1 AND 20000),
  -- Resolution-independent content fingerprint (64-bit difference hash, hex). Used to keep page ids stable across versions.
  fingerprint text NOT NULL CHECK (fingerprint ~ '^[0-9a-f]{16}$'),
  fit_bytes integer CHECK (fit_bytes IS NULL OR fit_bytes >= 0),
  zoom_bytes integer CHECK (zoom_bytes IS NULL OR zoom_bytes >= 0),
  PRIMARY KEY (version_id, page_id),
  UNIQUE (version_id, ord),
  CONSTRAINT reading_pages_zoom_chk CHECK ((zoom_key IS NULL) = (zoom_width IS NULL) AND (zoom_key IS NULL) = (zoom_height IS NULL))
);

-- Resumable multipart upload bookkeeping. The R2 binding cannot list parts, so every accepted part is recorded here.
CREATE TABLE public.reading_uploads (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  version_id uuid NOT NULL REFERENCES public.reading_versions(id) ON DELETE CASCADE,
  r2_upload_id text,
  declared_bytes bigint NOT NULL CHECK (declared_bytes > 0),
  part_size integer NOT NULL CHECK (part_size BETWEEN 5242880 AND 104857600),
  status text NOT NULL DEFAULT 'open' CHECK (status IN ('open', 'completed', 'aborted')),
  created_by uuid,
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now(),
  completed_at timestamptz
);
CREATE TABLE public.reading_upload_parts (
  upload_id uuid NOT NULL REFERENCES public.reading_uploads(id) ON DELETE CASCADE,
  part_number integer NOT NULL CHECK (part_number BETWEEN 1 AND 10000),
  etag text NOT NULL,
  bytes bigint NOT NULL CHECK (bytes > 0),
  created_at timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (upload_id, part_number)
);

-- PRIVATE permission/rights record. Publishing requires a confirmed record.
CREATE TABLE public.reading_permissions (
  edition_id uuid PRIMARY KEY REFERENCES public.reading_editions(id) ON DELETE CASCADE,
  rights_holder text CHECK (rights_holder IS NULL OR char_length(rights_holder) <= 300),
  -- 'oral_permission' / 'supplied_by_author' / 'supplied_by_publisher' are documented with the free-text note; a signed document
  -- (evidence_key) is OPTIONAL for every basis. Confirmation needs only a rights holder and a basis.
  basis text CHECK (basis IS NULL OR basis IN ('owned', 'licensed', 'permission_letter', 'oral_permission', 'supplied_by_author', 'supplied_by_publisher', 'public_domain')),
  evidence_note text CHECK (evidence_note IS NULL OR char_length(evidence_note) <= 2000),
  evidence_key text CHECK (evidence_key IS NULL OR char_length(evidence_key) <= 512),
  confirmed_by uuid,
  confirmed_at timestamptz,
  updated_at timestamptz NOT NULL DEFAULT now(),
  CONSTRAINT reading_permissions_confirmed_chk CHECK (confirmed_at IS NULL OR (basis IS NOT NULL AND nullif(btrim(rights_holder), '') IS NOT NULL))
);

-- PRIVATE internal job data.
CREATE TABLE public.reading_jobs (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  version_id uuid NOT NULL REFERENCES public.reading_versions(id) ON DELETE CASCADE,
  attempt integer NOT NULL DEFAULT 1,
  status text NOT NULL DEFAULT 'queued' CHECK (status IN ('queued', 'running', 'succeeded', 'failed')),
  runner text,
  lease_until timestamptz,
  heartbeat_at timestamptz,
  started_at timestamptz,
  finished_at timestamptz,
  error text,
  retryable boolean,
  created_at timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX reading_jobs_queue_idx ON public.reading_jobs (status, created_at);

CREATE TABLE public.reading_runner_tokens (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  label text NOT NULL,
  token_sha256 text NOT NULL UNIQUE CHECK (token_sha256 ~ '^[0-9a-f]{64}$'),
  active boolean NOT NULL DEFAULT true,
  created_at timestamptz NOT NULL DEFAULT now()
);

CREATE TABLE public.reading_events (
  id bigint GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
  edition_id uuid REFERENCES public.reading_editions(id) ON DELETE CASCADE,
  version_id uuid REFERENCES public.reading_versions(id) ON DELETE SET NULL,
  actor uuid,
  action text NOT NULL,
  detail jsonb,
  created_at timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX reading_events_edition_idx ON public.reading_events (edition_id, id DESC);

DO $lock$
DECLARE t text;
BEGIN
  FOREACH t IN ARRAY ARRAY['reading_editions','reading_versions','reading_pages','reading_uploads','reading_upload_parts','reading_permissions','reading_jobs','reading_runner_tokens','reading_events'] LOOP
    EXECUTE format('ALTER TABLE public.%I ENABLE ROW LEVEL SECURITY', t);
    EXECUTE format('ALTER TABLE public.%I FORCE ROW LEVEL SECURITY', t);
    EXECUTE format('REVOKE ALL ON public.%I FROM PUBLIC, anon, authenticated, service_role', t);
  END LOOP;
END
$lock$;
REVOKE ALL ON SEQUENCE public.reading_events_id_seq FROM PUBLIC, anon, authenticated, service_role;

-- ---------------------------------------------------------------------------------------------------------------------------
-- Internal helpers (not callable by API roles)
-- ---------------------------------------------------------------------------------------------------------------------------
CREATE FUNCTION public._reading_require_admin()
RETURNS uuid LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path = pg_catalog, public
AS $$
BEGIN
  IF auth.uid() IS NULL OR NOT public.is_kutadgu_admin() THEN
    RAISE EXCEPTION 'Admin permission required' USING errcode = '42501';
  END IF;
  IF (SELECT auth.jwt()->>'aal') IS DISTINCT FROM 'aal2' THEN
    RAISE EXCEPTION 'AAL2 required' USING errcode = '42501';
  END IF;
  RETURN auth.uid();
END
$$;

CREATE FUNCTION public._reading_event(p_edition uuid, p_version uuid, p_action text, p_detail jsonb DEFAULT NULL)
RETURNS void LANGUAGE sql SECURITY DEFINER SET search_path = pg_catalog, public
AS $$ INSERT INTO public.reading_events (edition_id, version_id, actor, action, detail) VALUES (p_edition, p_version, auth.uid(), p_action, p_detail) $$;

-- Metadata an edition may expose publicly. NULL means "cannot be shown" (unapproved/missing book, or blank digital title).
CREATE FUNCTION public._reading_meta(p_edition public.reading_editions)
RETURNS jsonb LANGUAGE sql STABLE SECURITY DEFINER SET search_path = pg_catalog, public
AS $$
  SELECT CASE
    WHEN p_edition.kind = 'book' THEN (
      SELECT jsonb_build_object('title', btrim(b.title), 'author', btrim(coalesce(b.author, '')), 'cover', nullif(btrim(coalesce(b.image_url, '')), ''), 'bookId', b.id)
      FROM public.books b
      WHERE b.id = p_edition.book_id AND b.submission_status = 'approved' AND nullif(btrim(b.title), '') IS NOT NULL
    )
    ELSE jsonb_build_object('title', btrim(p_edition.title), 'author', btrim(coalesce(p_edition.author, '')), 'cover', p_edition.cover_url, 'bookId', NULL)
  END
$$;

CREATE FUNCTION public._reading_enqueue(p_version uuid)
RETURNS uuid LANGUAGE plpgsql SECURITY DEFINER SET search_path = pg_catalog, public
AS $$
DECLARE v_attempt integer; v_job uuid;
BEGIN
  SELECT coalesce(max(attempt), 0) + 1 INTO v_attempt FROM public.reading_jobs WHERE version_id = p_version;
  INSERT INTO public.reading_jobs (version_id, attempt, status) VALUES (p_version, v_attempt, 'queued') RETURNING id INTO v_job;
  UPDATE public.reading_versions SET status = 'queued', prep_error = NULL, updated_at = now() WHERE id = p_version;
  RETURN v_job;
END
$$;

CREATE FUNCTION public._reading_version_json(v public.reading_versions, p_edition public.reading_editions)
RETURNS jsonb LANGUAGE sql STABLE SECURITY DEFINER SET search_path = pg_catalog, public
AS $$
  SELECT jsonb_build_object(
    'id', v.id, 'seq', v.seq, 'version', v.version, 'status', v.status,
    'filename', v.source_filename, 'bytes', v.source_bytes, 'sourcePages', v.source_page_count, 'pageCount', v.page_count,
    'error', v.prep_error, 'report', v.prep_report,
    'preparedAt', v.prepared_at, 'verifiedAt', v.verified_at, 'supersededAt', v.superseded_at, 'createdAt', v.created_at,
    'pagesPurgedAt', v.pages_purged_at, 'sourcePurgedAt', v.source_purged_at, 'sourceAvailable', v.source_purged_at IS NULL,
    'isPublished', p_edition.published_version_id = v.id, 'isPrevious', p_edition.previous_version_id = v.id,
    'publishable', (v.status = 'prepared' AND v.verified_at IS NOT NULL AND v.page_count IS NOT NULL)
  )
$$;

REVOKE ALL ON FUNCTION public._reading_require_admin() FROM PUBLIC, anon, authenticated, service_role;
REVOKE ALL ON FUNCTION public._reading_event(uuid, uuid, text, jsonb) FROM PUBLIC, anon, authenticated, service_role;
REVOKE ALL ON FUNCTION public._reading_meta(public.reading_editions) FROM PUBLIC, anon, authenticated, service_role;
REVOKE ALL ON FUNCTION public._reading_enqueue(uuid) FROM PUBLIC, anon, authenticated, service_role;
REVOKE ALL ON FUNCTION public._reading_version_json(public.reading_versions, public.reading_editions) FROM PUBLIC, anon, authenticated, service_role;

-- ---------------------------------------------------------------------------------------------------------------------------
-- Staff RPCs (admin + AAL2)
-- ---------------------------------------------------------------------------------------------------------------------------
-- The reading state of one store book. Creates nothing.
CREATE FUNCTION public.reading_admin_get_for_book(p_book_id bigint)
RETURNS jsonb LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path = pg_catalog, public
AS $$
DECLARE e public.reading_editions;
BEGIN
  PERFORM public._reading_require_admin();
  SELECT * INTO e FROM public.reading_editions WHERE book_id = p_book_id;
  IF NOT FOUND THEN RETURN jsonb_build_object('edition', NULL); END IF;
  RETURN public.reading_admin_get(e.id);
END
$$;

CREATE FUNCTION public.reading_admin_get(p_edition_id uuid)
RETURNS jsonb LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path = pg_catalog, public
AS $$
DECLARE e public.reading_editions; perm public.reading_permissions;
BEGIN
  PERFORM public._reading_require_admin();
  SELECT * INTO e FROM public.reading_editions WHERE id = p_edition_id;
  IF NOT FOUND THEN RAISE EXCEPTION 'Reading edition not found' USING errcode = 'P0002'; END IF;
  SELECT * INTO perm FROM public.reading_permissions WHERE edition_id = e.id;
  RETURN jsonb_build_object(
    'edition', jsonb_build_object(
      'id', e.id, 'editionKey', e.edition_key, 'kind', e.kind, 'bookId', e.book_id, 'status', e.status,
      'publishedVersionId', e.published_version_id, 'previousVersionId', e.previous_version_id,
      'publishedAt', e.published_at, 'hiddenAt', e.hidden_at, 'createdAt', e.created_at,
      'digital', CASE WHEN e.kind = 'digital' THEN jsonb_build_object('title', e.title, 'author', e.author, 'cover', e.cover_url) ELSE NULL END,
      'meta', public._reading_meta(e)
    ),
    'permission', CASE WHEN perm.edition_id IS NULL THEN NULL ELSE jsonb_build_object(
      'rightsHolder', perm.rights_holder, 'basis', perm.basis, 'note', perm.evidence_note, 'evidenceKey', perm.evidence_key,
      'confirmed', perm.confirmed_at IS NOT NULL, 'confirmedAt', perm.confirmed_at) END,
    'versions', coalesce((SELECT jsonb_agg(public._reading_version_json(v, e) ORDER BY v.seq DESC) FROM public.reading_versions v WHERE v.edition_id = e.id), '[]'::jsonb),
    'history', coalesce((SELECT jsonb_agg(jsonb_build_object('at', ev.created_at, 'action', ev.action, 'versionId', ev.version_id, 'detail', ev.detail) ORDER BY ev.id DESC)
                         FROM (SELECT * FROM public.reading_events WHERE edition_id = e.id ORDER BY id DESC LIMIT 100) ev), '[]'::jsonb)
  );
END
$$;

-- Attach reading to an existing store book. One edition per book; title/author/cover are always read from the book.
CREATE FUNCTION public.reading_admin_ensure_edition_for_book(p_book_id bigint)
RETURNS jsonb LANGUAGE plpgsql SECURITY DEFINER SET search_path = pg_catalog, public
AS $$
DECLARE actor uuid; b record; e public.reading_editions;
BEGIN
  actor := public._reading_require_admin();
  SELECT id, submission_status INTO b FROM public.books WHERE id = p_book_id;
  IF NOT FOUND THEN RAISE EXCEPTION 'Book not found' USING errcode = 'P0002'; END IF;
  IF b.submission_status IS DISTINCT FROM 'approved' THEN RAISE EXCEPTION 'Only an approved book can get a reading edition' USING errcode = '22023'; END IF;
  SELECT * INTO e FROM public.reading_editions WHERE book_id = p_book_id;
  IF NOT FOUND THEN
    INSERT INTO public.reading_editions (edition_key, kind, book_id, created_by) VALUES ('bk-' || p_book_id, 'book', p_book_id, actor) RETURNING * INTO e;
    PERFORM public._reading_event(e.id, NULL, 'edition_created', jsonb_build_object('kind', 'book', 'bookId', p_book_id));
  END IF;
  RETURN public.reading_admin_get(e.id);
END
$$;

-- A separate path for digital-only titles (no store book).
CREATE FUNCTION public.reading_admin_create_digital(p_title text, p_author text, p_cover_url text)
RETURNS jsonb LANGUAGE plpgsql SECURITY DEFINER SET search_path = pg_catalog, public
AS $$
DECLARE actor uuid; e public.reading_editions;
BEGIN
  actor := public._reading_require_admin();
  IF nullif(btrim(coalesce(p_title, '')), '') IS NULL THEN RAISE EXCEPTION 'A title is required' USING errcode = '22023'; END IF;
  INSERT INTO public.reading_editions (edition_key, kind, title, author, cover_url, created_by)
  VALUES ('dg-' || substr(replace(gen_random_uuid()::text, '-', ''), 1, 10), 'digital', btrim(p_title), nullif(btrim(coalesce(p_author, '')), ''), nullif(btrim(coalesce(p_cover_url, '')), ''), actor)
  RETURNING * INTO e;
  PERFORM public._reading_event(e.id, NULL, 'edition_created', jsonb_build_object('kind', 'digital'));
  RETURN public.reading_admin_get(e.id);
END
$$;

CREATE FUNCTION public.reading_admin_update_digital(p_edition_id uuid, p_title text, p_author text, p_cover_url text)
RETURNS jsonb LANGUAGE plpgsql SECURITY DEFINER SET search_path = pg_catalog, public
AS $$
DECLARE e public.reading_editions;
BEGIN
  PERFORM public._reading_require_admin();
  SELECT * INTO e FROM public.reading_editions WHERE id = p_edition_id FOR UPDATE;
  IF NOT FOUND THEN RAISE EXCEPTION 'Reading edition not found' USING errcode = 'P0002'; END IF;
  IF e.kind <> 'digital' THEN RAISE EXCEPTION 'Book-linked editions take their metadata from the book' USING errcode = '22023'; END IF;
  IF nullif(btrim(coalesce(p_title, '')), '') IS NULL THEN RAISE EXCEPTION 'A title is required' USING errcode = '22023'; END IF;
  UPDATE public.reading_editions SET title = btrim(p_title), author = nullif(btrim(coalesce(p_author, '')), ''), cover_url = nullif(btrim(coalesce(p_cover_url, '')), ''), updated_at = now() WHERE id = e.id;
  PERFORM public._reading_event(e.id, NULL, 'metadata_updated', NULL);
  RETURN public.reading_admin_get(e.id);
END
$$;

CREATE FUNCTION public.reading_admin_set_permission(p_edition_id uuid, p_rights_holder text, p_basis text, p_note text, p_evidence_key text, p_confirm boolean)
RETURNS jsonb LANGUAGE plpgsql SECURITY DEFINER SET search_path = pg_catalog, public
AS $$
DECLARE actor uuid;
BEGIN
  actor := public._reading_require_admin();
  IF NOT EXISTS (SELECT 1 FROM public.reading_editions WHERE id = p_edition_id) THEN RAISE EXCEPTION 'Reading edition not found' USING errcode = 'P0002'; END IF;
  IF coalesce(p_confirm, false) AND (nullif(btrim(coalesce(p_rights_holder, '')), '') IS NULL OR p_basis IS NULL) THEN
    RAISE EXCEPTION 'A rights holder and a basis are required to confirm permission' USING errcode = '22023';
  END IF;
  INSERT INTO public.reading_permissions (edition_id, rights_holder, basis, evidence_note, evidence_key, confirmed_by, confirmed_at, updated_at)
  VALUES (p_edition_id, nullif(btrim(coalesce(p_rights_holder, '')), ''), p_basis, nullif(btrim(coalesce(p_note, '')), ''), nullif(btrim(coalesce(p_evidence_key, '')), ''),
          CASE WHEN coalesce(p_confirm, false) THEN actor END, CASE WHEN coalesce(p_confirm, false) THEN now() END, now())
  ON CONFLICT (edition_id) DO UPDATE SET rights_holder = EXCLUDED.rights_holder, basis = EXCLUDED.basis, evidence_note = EXCLUDED.evidence_note,
    evidence_key = EXCLUDED.evidence_key, confirmed_by = EXCLUDED.confirmed_by, confirmed_at = EXCLUDED.confirmed_at, updated_at = now();
  PERFORM public._reading_event(p_edition_id, NULL, CASE WHEN coalesce(p_confirm, false) THEN 'permission_confirmed' ELSE 'permission_saved' END, NULL);
  RETURN public.reading_admin_get(p_edition_id);
END
$$;

-- Start a new version (first PDF or a replacement). The storage key is chosen here, never by the client.
CREATE FUNCTION public.reading_admin_begin_version(p_edition_id uuid, p_filename text, p_bytes bigint, p_part_size integer)
RETURNS jsonb LANGUAGE plpgsql SECURITY DEFINER SET search_path = pg_catalog, public
AS $$
DECLARE actor uuid; e public.reading_editions; v public.reading_versions; u public.reading_uploads; v_seq integer; v_id uuid := gen_random_uuid();
BEGIN
  actor := public._reading_require_admin();
  IF p_bytes IS NULL OR p_bytes <= 0 OR p_bytes > 1073741824 THEN RAISE EXCEPTION 'PDF size must be between 1 byte and 1 GiB' USING errcode = '22023'; END IF;
  IF p_part_size IS NULL OR p_part_size < 5242880 OR p_part_size > 104857600 THEN RAISE EXCEPTION 'Invalid part size' USING errcode = '22023'; END IF;
  SELECT * INTO e FROM public.reading_editions WHERE id = p_edition_id FOR UPDATE;
  IF NOT FOUND THEN RAISE EXCEPTION 'Reading edition not found' USING errcode = 'P0002'; END IF;
  -- One unfinished upload/preparation at a time per edition keeps replacement unambiguous.
  IF EXISTS (SELECT 1 FROM public.reading_versions WHERE edition_id = e.id AND status IN ('uploading', 'uploaded', 'queued', 'preparing')) THEN
    RAISE EXCEPTION 'This edition already has an unfinished version' USING errcode = '55006';
  END IF;
  SELECT coalesce(max(seq), 0) + 1 INTO v_seq FROM public.reading_versions WHERE edition_id = e.id;
  INSERT INTO public.reading_versions (id, edition_id, seq, version, status, source_key, source_filename, source_bytes, created_by)
  VALUES (v_id, e.id, v_seq, 'v' || v_seq, 'uploading', 'reading-source/' || e.id || '/' || v_id || '.pdf', left(nullif(btrim(coalesce(p_filename, '')), ''), 255), p_bytes, actor)
  RETURNING * INTO v;
  INSERT INTO public.reading_uploads (version_id, declared_bytes, part_size, created_by) VALUES (v.id, p_bytes, p_part_size, actor) RETURNING * INTO u;
  PERFORM public._reading_event(e.id, v.id, 'upload_started', jsonb_build_object('bytes', p_bytes));
  RETURN jsonb_build_object('versionId', v.id, 'version', v.version, 'uploadId', u.id, 'sourceKey', v.source_key, 'partSize', u.part_size);
END
$$;

CREATE FUNCTION public.reading_admin_attach_r2_upload(p_upload_id uuid, p_r2_upload_id text)
RETURNS void LANGUAGE plpgsql SECURITY DEFINER SET search_path = pg_catalog, public
AS $$
BEGIN
  PERFORM public._reading_require_admin();
  IF nullif(btrim(coalesce(p_r2_upload_id, '')), '') IS NULL THEN RAISE EXCEPTION 'Invalid upload id' USING errcode = '22023'; END IF;
  UPDATE public.reading_uploads SET r2_upload_id = p_r2_upload_id, updated_at = now() WHERE id = p_upload_id AND status = 'open' AND r2_upload_id IS NULL;
  IF NOT FOUND THEN RAISE EXCEPTION 'Upload is not open' USING errcode = '55006'; END IF;
END
$$;

-- What the Worker needs to continue an upload (also used to resume after an interruption).
CREATE FUNCTION public.reading_admin_upload_state(p_upload_id uuid)
RETURNS jsonb LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path = pg_catalog, public
AS $$
DECLARE u public.reading_uploads; v public.reading_versions;
BEGIN
  PERFORM public._reading_require_admin();
  SELECT * INTO u FROM public.reading_uploads WHERE id = p_upload_id;
  IF NOT FOUND THEN RAISE EXCEPTION 'Upload not found' USING errcode = 'P0002'; END IF;
  SELECT * INTO v FROM public.reading_versions WHERE id = u.version_id;
  RETURN jsonb_build_object('uploadId', u.id, 'versionId', u.version_id, 'status', u.status, 'versionStatus', v.status, 'r2UploadId', u.r2_upload_id,
    'sourceKey', v.source_key, 'declaredBytes', u.declared_bytes, 'partSize', u.part_size,
    'parts', coalesce((SELECT jsonb_agg(jsonb_build_object('partNumber', p.part_number, 'etag', p.etag, 'bytes', p.bytes) ORDER BY p.part_number) FROM public.reading_upload_parts p WHERE p.upload_id = u.id), '[]'::jsonb));
END
$$;

-- The unfinished upload of an edition, if any (lets the admin page resume after a reload).
CREATE FUNCTION public.reading_admin_open_upload(p_edition_id uuid)
RETURNS jsonb LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path = pg_catalog, public
AS $$
DECLARE u public.reading_uploads;
BEGIN
  PERFORM public._reading_require_admin();
  SELECT u2.* INTO u FROM public.reading_uploads u2 JOIN public.reading_versions v ON v.id = u2.version_id
   WHERE v.edition_id = p_edition_id AND u2.status = 'open' ORDER BY u2.created_at DESC LIMIT 1;
  IF NOT FOUND THEN RETURN NULL; END IF;
  RETURN public.reading_admin_upload_state(u.id);
END
$$;

CREATE FUNCTION public.reading_admin_record_part(p_upload_id uuid, p_part_number integer, p_etag text, p_bytes bigint)
RETURNS void LANGUAGE plpgsql SECURITY DEFINER SET search_path = pg_catalog, public
AS $$
DECLARE u public.reading_uploads; v_max integer;
BEGIN
  PERFORM public._reading_require_admin();
  SELECT * INTO u FROM public.reading_uploads WHERE id = p_upload_id FOR UPDATE;
  IF NOT FOUND OR u.status <> 'open' THEN RAISE EXCEPTION 'Upload is not open' USING errcode = '55006'; END IF;
  v_max := ((u.declared_bytes + u.part_size - 1) / u.part_size)::integer;
  IF p_part_number < 1 OR p_part_number > v_max THEN RAISE EXCEPTION 'Part number out of range' USING errcode = '22023'; END IF;
  IF p_bytes IS NULL OR p_bytes <= 0 OR p_bytes > u.part_size THEN RAISE EXCEPTION 'Invalid part size' USING errcode = '22023'; END IF;
  -- Only the last part may be short.
  IF p_part_number < v_max AND p_bytes <> u.part_size THEN RAISE EXCEPTION 'Only the last part may be short' USING errcode = '22023'; END IF;
  IF p_part_number = v_max AND p_bytes <> u.declared_bytes - (v_max - 1)::bigint * u.part_size THEN RAISE EXCEPTION 'The last part has the wrong size' USING errcode = '22023'; END IF;
  INSERT INTO public.reading_upload_parts (upload_id, part_number, etag, bytes) VALUES (u.id, p_part_number, p_etag, p_bytes)
  ON CONFLICT (upload_id, part_number) DO UPDATE SET etag = EXCLUDED.etag, bytes = EXCLUDED.bytes;
  UPDATE public.reading_uploads SET updated_at = now() WHERE id = u.id;
END
$$;

-- Called after R2 has assembled the object and the Worker checked its size and %PDF- header. Queues preparation.
CREATE FUNCTION public.reading_admin_complete_upload(p_upload_id uuid, p_actual_bytes bigint)
RETURNS jsonb LANGUAGE plpgsql SECURITY DEFINER SET search_path = pg_catalog, public
AS $$
DECLARE u public.reading_uploads; v public.reading_versions; v_max integer; v_have integer; v_job uuid;
BEGIN
  PERFORM public._reading_require_admin();
  SELECT * INTO u FROM public.reading_uploads WHERE id = p_upload_id FOR UPDATE;
  IF NOT FOUND OR u.status <> 'open' THEN RAISE EXCEPTION 'Upload is not open' USING errcode = '55006'; END IF;
  v_max := ((u.declared_bytes + u.part_size - 1) / u.part_size)::integer;
  SELECT count(*) INTO v_have FROM public.reading_upload_parts WHERE upload_id = u.id;
  IF v_have <> v_max THEN RAISE EXCEPTION 'Upload is incomplete (% of % parts)', v_have, v_max USING errcode = '55006'; END IF;
  IF p_actual_bytes IS DISTINCT FROM u.declared_bytes THEN RAISE EXCEPTION 'Stored size does not match the declared size' USING errcode = '22023'; END IF;
  UPDATE public.reading_uploads SET status = 'completed', completed_at = now(), updated_at = now() WHERE id = u.id;
  UPDATE public.reading_versions SET status = 'uploaded', updated_at = now() WHERE id = u.version_id RETURNING * INTO v;
  v_job := public._reading_enqueue(v.id);
  PERFORM public._reading_event(v.edition_id, v.id, 'upload_completed', jsonb_build_object('bytes', p_actual_bytes));
  RETURN jsonb_build_object('versionId', v.id, 'jobId', v_job, 'status', 'queued');
END
$$;

CREATE FUNCTION public.reading_admin_abort_upload(p_upload_id uuid)
RETURNS jsonb LANGUAGE plpgsql SECURITY DEFINER SET search_path = pg_catalog, public
AS $$
DECLARE u public.reading_uploads; v public.reading_versions;
BEGIN
  PERFORM public._reading_require_admin();
  SELECT * INTO u FROM public.reading_uploads WHERE id = p_upload_id FOR UPDATE;
  IF NOT FOUND THEN RAISE EXCEPTION 'Upload not found' USING errcode = 'P0002'; END IF;
  IF u.status <> 'open' THEN RAISE EXCEPTION 'Upload is not open' USING errcode = '55006'; END IF;
  UPDATE public.reading_uploads SET status = 'aborted', updated_at = now() WHERE id = u.id;
  UPDATE public.reading_versions SET status = 'discarded', updated_at = now() WHERE id = u.version_id RETURNING * INTO v;
  PERFORM public._reading_event(v.edition_id, v.id, 'upload_aborted', NULL);
  RETURN jsonb_build_object('r2UploadId', u.r2_upload_id, 'sourceKey', v.source_key);
END
$$;

-- Failure recovery: run preparation again for a failed (or stuck 'uploaded') version.
CREATE FUNCTION public.reading_admin_retry_preparation(p_version_id uuid)
RETURNS jsonb LANGUAGE plpgsql SECURITY DEFINER SET search_path = pg_catalog, public
AS $$
DECLARE v public.reading_versions; v_job uuid;
BEGIN
  PERFORM public._reading_require_admin();
  SELECT * INTO v FROM public.reading_versions WHERE id = p_version_id FOR UPDATE;
  IF NOT FOUND THEN RAISE EXCEPTION 'Version not found' USING errcode = 'P0002'; END IF;
  IF v.status NOT IN ('failed', 'uploaded', 'purged') THEN RAISE EXCEPTION 'Only a failed version can be prepared again' USING errcode = '55006'; END IF;
  IF v.source_purged_at IS NOT NULL THEN RAISE EXCEPTION 'The original PDF of this version was removed by the retention policy; upload it again' USING errcode = '55006'; END IF;
  v_job := public._reading_enqueue(v.id);
  PERFORM public._reading_event(v.edition_id, v.id, 'preparation_retried', NULL);
  RETURN jsonb_build_object('versionId', v.id, 'jobId', v_job, 'status', 'queued');
END
$$;

CREATE FUNCTION public.reading_admin_discard_version(p_version_id uuid)
RETURNS jsonb LANGUAGE plpgsql SECURITY DEFINER SET search_path = pg_catalog, public
AS $$
DECLARE v public.reading_versions; e public.reading_editions;
BEGIN
  PERFORM public._reading_require_admin();
  SELECT * INTO v FROM public.reading_versions WHERE id = p_version_id FOR UPDATE;
  IF NOT FOUND THEN RAISE EXCEPTION 'Version not found' USING errcode = 'P0002'; END IF;
  SELECT * INTO e FROM public.reading_editions WHERE id = v.edition_id FOR UPDATE;
  IF e.published_version_id = v.id OR e.previous_version_id = v.id THEN RAISE EXCEPTION 'The published version and the rollback version cannot be discarded' USING errcode = '55006'; END IF;
  IF v.status IN ('preparing', 'uploading') THEN RAISE EXCEPTION 'An active version cannot be discarded' USING errcode = '55006'; END IF;
  UPDATE public.reading_versions SET status = 'discarded', updated_at = now() WHERE id = v.id;
  PERFORM public._reading_event(e.id, v.id, 'version_discarded', NULL);
  RETURN jsonb_build_object('versionId', v.id, 'status', 'discarded');
END
$$;

-- Staff preview: the page list of ANY non-discarded version of an edition they manage (published or not).
CREATE FUNCTION public.reading_admin_preview_manifest(p_version_id uuid)
RETURNS jsonb LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path = pg_catalog, public
AS $$
DECLARE v public.reading_versions; e public.reading_editions;
BEGIN
  PERFORM public._reading_require_admin();
  SELECT * INTO v FROM public.reading_versions WHERE id = p_version_id;
  IF NOT FOUND OR v.status <> 'prepared' THEN RAISE EXCEPTION 'Only a prepared version can be previewed' USING errcode = '55006'; END IF;
  SELECT * INTO e FROM public.reading_editions WHERE id = v.edition_id;
  RETURN jsonb_build_object(
    'editionKey', e.edition_key, 'versionId', v.id, 'version', v.version, 'pageCount', v.page_count, 'meta', public._reading_meta(e),
    'pages', coalesce((SELECT jsonb_agg(jsonb_build_object('id', p.page_id, 'number', p.number, 'blank', p.blank, 'fitWidth', p.fit_width, 'fitHeight', p.fit_height,
                         'zoomWidth', p.zoom_width, 'zoomHeight', p.zoom_height, 'hasZoom', p.zoom_key IS NOT NULL) ORDER BY p.ord) FROM public.reading_pages p WHERE p.version_id = v.id), '[]'::jsonb));
END
$$;

-- Staff preview of one image: returns the storage key to the Worker after the same checks.
CREATE FUNCTION public.reading_admin_preview_asset(p_version_id uuid, p_page_id text, p_variant text)
RETURNS text LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path = pg_catalog, public
AS $$
DECLARE r public.reading_pages; v public.reading_versions;
BEGIN
  PERFORM public._reading_require_admin();
  SELECT * INTO v FROM public.reading_versions WHERE id = p_version_id;
  IF NOT FOUND OR v.status <> 'prepared' THEN RETURN NULL; END IF;
  SELECT * INTO r FROM public.reading_pages WHERE version_id = p_version_id AND page_id = p_page_id;
  IF NOT FOUND THEN RETURN NULL; END IF;
  RETURN CASE p_variant WHEN 'fit' THEN r.fit_key WHEN 'zoom' THEN r.zoom_key ELSE NULL END;
END
$$;

-- Publish (first publication, replacement, rollback and un-hide are the same atomic pointer switch).
CREATE FUNCTION public.reading_admin_publish(p_edition_id uuid, p_version_id uuid)
RETURNS jsonb LANGUAGE plpgsql SECURITY DEFINER SET search_path = pg_catalog, public
AS $$
DECLARE e public.reading_editions; v public.reading_versions; perm public.reading_permissions; v_pages integer; v_old uuid; v_action text;
BEGIN
  PERFORM public._reading_require_admin();
  SELECT * INTO e FROM public.reading_editions WHERE id = p_edition_id FOR UPDATE;
  IF NOT FOUND THEN RAISE EXCEPTION 'Reading edition not found' USING errcode = 'P0002'; END IF;
  SELECT * INTO v FROM public.reading_versions WHERE id = p_version_id AND edition_id = e.id FOR UPDATE;
  IF NOT FOUND THEN RAISE EXCEPTION 'Version not found for this edition' USING errcode = 'P0002'; END IF;
  IF v.status <> 'prepared' OR v.verified_at IS NULL OR v.page_count IS NULL THEN
    RAISE EXCEPTION 'Only a completely prepared and verified version can be published' USING errcode = '55006';
  END IF;
  SELECT count(*) INTO v_pages FROM public.reading_pages WHERE version_id = v.id;
  IF v_pages <> v.page_count OR v_pages = 0 THEN RAISE EXCEPTION 'The prepared page list is incomplete' USING errcode = '55006'; END IF;
  SELECT * INTO perm FROM public.reading_permissions WHERE edition_id = e.id;
  IF NOT FOUND OR perm.confirmed_at IS NULL THEN RAISE EXCEPTION 'Permission must be confirmed before publishing' USING errcode = '55006'; END IF;
  IF public._reading_meta(e) IS NULL THEN RAISE EXCEPTION 'The edition has no publishable title (book not approved or title missing)' USING errcode = '55006'; END IF;

  v_old := e.published_version_id;
  IF v_old IS NOT DISTINCT FROM v.id THEN
    v_action := CASE WHEN e.status = 'published' THEN 'publish_noop' ELSE 'unhidden' END;
    UPDATE public.reading_editions SET status = 'published', hidden_at = NULL, published_at = coalesce(published_at, now()), updated_at = now() WHERE id = e.id;
  ELSE
    IF v_old IS NOT NULL THEN
      UPDATE public.reading_versions SET superseded_at = now(), updated_at = now() WHERE id = v_old;
    END IF;
    UPDATE public.reading_versions SET superseded_at = NULL, updated_at = now() WHERE id = v.id;
    v_action := CASE WHEN v_old IS NULL THEN 'published' WHEN e.previous_version_id = v.id THEN 'rolled_back' ELSE 'replaced' END;
    UPDATE public.reading_editions SET status = 'published', published_version_id = v.id, previous_version_id = v_old, published_at = now(), hidden_at = NULL, updated_at = now() WHERE id = e.id;
  END IF;
  PERFORM public._reading_event(e.id, v.id, v_action, jsonb_build_object('from', v_old));
  RETURN public.reading_admin_get(e.id);
END
$$;

CREATE FUNCTION public.reading_admin_hide(p_edition_id uuid)
RETURNS jsonb LANGUAGE plpgsql SECURITY DEFINER SET search_path = pg_catalog, public
AS $$
DECLARE e public.reading_editions;
BEGIN
  PERFORM public._reading_require_admin();
  SELECT * INTO e FROM public.reading_editions WHERE id = p_edition_id FOR UPDATE;
  IF NOT FOUND THEN RAISE EXCEPTION 'Reading edition not found' USING errcode = 'P0002'; END IF;
  IF e.status <> 'published' THEN RAISE EXCEPTION 'Only a published edition can be hidden' USING errcode = '55006'; END IF;
  UPDATE public.reading_editions SET status = 'hidden', hidden_at = now(), updated_at = now() WHERE id = e.id;
  PERFORM public._reading_event(e.id, e.published_version_id, 'hidden', NULL);
  RETURN public.reading_admin_get(e.id);
END
$$;

-- Management list.
CREATE FUNCTION public.reading_admin_list(p_limit integer DEFAULT 100, p_offset integer DEFAULT 0)
RETURNS jsonb LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path = pg_catalog, public
AS $$
BEGIN
  PERFORM public._reading_require_admin();
  RETURN coalesce((
    SELECT jsonb_agg(row ORDER BY (row->>'updatedAt') DESC) FROM (
      SELECT jsonb_build_object(
        'id', e.id, 'editionKey', e.edition_key, 'kind', e.kind, 'bookId', e.book_id, 'status', e.status, 'updatedAt', e.updated_at,
        'title', coalesce(public._reading_meta(e)->>'title', e.title, (SELECT b.title FROM public.books b WHERE b.id = e.book_id)),
        'author', coalesce(public._reading_meta(e)->>'author', e.author, (SELECT b.author FROM public.books b WHERE b.id = e.book_id)),
        'publishedVersion', (SELECT v.version FROM public.reading_versions v WHERE v.id = e.published_version_id),
        'latestStatus', (SELECT v.status FROM public.reading_versions v WHERE v.edition_id = e.id AND v.status NOT IN ('discarded', 'purged') ORDER BY v.seq DESC LIMIT 1),
        'versions', (SELECT count(*) FROM public.reading_versions v WHERE v.edition_id = e.id AND v.status NOT IN ('discarded', 'purged')),
        'permissionConfirmed', coalesce((SELECT p.confirmed_at IS NOT NULL FROM public.reading_permissions p WHERE p.edition_id = e.id), false)
      ) AS row
      FROM public.reading_editions e ORDER BY e.updated_at DESC LIMIT greatest(1, least(coalesce(p_limit, 100), 500)) OFFSET greatest(0, coalesce(p_offset, 0))
    ) s), '[]'::jsonb);
END
$$;

-- ---------------------------------------------------------------------------------------------------------------------------
-- Runner RPCs (token-gated; the runner holds no database credential beyond the public API key)
-- ---------------------------------------------------------------------------------------------------------------------------
CREATE FUNCTION public._reading_runner_ok(p_token text)
RETURNS boolean LANGUAGE sql STABLE SECURITY DEFINER SET search_path = pg_catalog, public
AS $$ SELECT p_token IS NOT NULL AND char_length(p_token) >= 32 AND EXISTS (SELECT 1 FROM public.reading_runner_tokens t WHERE t.active AND t.token_sha256 = encode(sha256(convert_to(p_token, 'UTF8')), 'hex')) $$;
REVOKE ALL ON FUNCTION public._reading_runner_ok(text) FROM PUBLIC, anon, authenticated, service_role;

-- Claims the oldest queued job (or one whose runner died: expired lease), at most 3 attempts.
CREATE FUNCTION public.reading_runner_claim(p_token text, p_runner text DEFAULT NULL)
RETURNS jsonb LANGUAGE plpgsql SECURITY DEFINER SET search_path = pg_catalog, public
AS $$
DECLARE j public.reading_jobs; v public.reading_versions; e public.reading_editions; v_prev uuid; d record;
BEGIN
  IF NOT public._reading_runner_ok(p_token) THEN RAISE EXCEPTION 'Runner not authorised' USING errcode = '42501'; END IF;
  -- A crashed runner leaves a running job with an expired lease: fail that job, then either queue the next attempt (max 3 attempts per
  -- version) or fail the version so an admin sees it and can retry.
  FOR d IN
    WITH dead AS (
      UPDATE public.reading_jobs SET status = 'failed', error = 'Runner stopped responding', retryable = true, finished_at = now()
       WHERE status = 'running' AND lease_until < now() RETURNING version_id, attempt)
    SELECT * FROM dead
  LOOP
    IF d.attempt < 3 THEN
      INSERT INTO public.reading_jobs (version_id, attempt, status) VALUES (d.version_id, d.attempt + 1, 'queued');
      UPDATE public.reading_versions SET status = 'queued', updated_at = now() WHERE id = d.version_id AND status = 'preparing';
    ELSE
      UPDATE public.reading_versions SET status = 'failed', prep_error = 'The preparation runner stopped responding after 3 attempts', updated_at = now()
       WHERE id = d.version_id AND status = 'preparing';
    END IF;
  END LOOP;
  SELECT * INTO j FROM public.reading_jobs WHERE status = 'queued' ORDER BY created_at FOR UPDATE SKIP LOCKED LIMIT 1;
  IF NOT FOUND THEN RETURN NULL; END IF;
  UPDATE public.reading_jobs SET status = 'running', runner = left(p_runner, 100), started_at = now(), heartbeat_at = now(), lease_until = now() + interval '15 minutes' WHERE id = j.id;
  UPDATE public.reading_versions SET status = 'preparing', updated_at = now() WHERE id = j.version_id RETURNING * INTO v;
  SELECT * INTO e FROM public.reading_editions WHERE id = v.edition_id;
  -- The newest prepared version supplies the page identities/fingerprints new pages are matched against.
  SELECT id INTO v_prev FROM public.reading_versions WHERE edition_id = e.id AND status = 'prepared' AND id <> v.id ORDER BY seq DESC LIMIT 1;
  RETURN jsonb_build_object(
    'jobId', j.id, 'attempt', j.attempt, 'versionId', v.id, 'editionId', e.id, 'sourceKey', v.source_key, 'sourceBytes', v.source_bytes,
    'params', v.prep_params,
    'previous', coalesce((SELECT jsonb_agg(jsonb_build_object('id', p.page_id, 'ord', p.ord, 'fp', p.fingerprint, 'blank', p.blank) ORDER BY p.ord) FROM public.reading_pages p WHERE p.version_id = v_prev), '[]'::jsonb),
    'usedIds', coalesce((SELECT jsonb_agg(DISTINCT p.page_id) FROM public.reading_pages p JOIN public.reading_versions vv ON vv.id = p.version_id WHERE vv.edition_id = e.id), '[]'::jsonb)
  );
END
$$;

CREATE FUNCTION public.reading_runner_heartbeat(p_token text, p_job_id uuid)
RETURNS void LANGUAGE plpgsql SECURITY DEFINER SET search_path = pg_catalog, public
AS $$
BEGIN
  IF NOT public._reading_runner_ok(p_token) THEN RAISE EXCEPTION 'Runner not authorised' USING errcode = '42501'; END IF;
  UPDATE public.reading_jobs SET heartbeat_at = now(), lease_until = now() + interval '15 minutes' WHERE id = p_job_id AND status = 'running';
END
$$;

-- Stores the COMPLETE page list in one transaction: either every page is recorded and the version becomes prepared, or nothing is.
-- p_result = { sourceSha256, sourcePages, report, pages: [{id, ord, blank, fit:{key,w,h,bytes}, zoom:{...}|null, fp}] }
CREATE FUNCTION public.reading_runner_complete(p_token text, p_job_id uuid, p_result jsonb)
RETURNS jsonb LANGUAGE plpgsql SECURITY DEFINER SET search_path = pg_catalog, public
AS $$
DECLARE j public.reading_jobs; v public.reading_versions; pg jsonb; n integer; i integer := 0; v_prefix text; v_zoom jsonb; v_ids text[] := ARRAY[]::text[];
BEGIN
  IF NOT public._reading_runner_ok(p_token) THEN RAISE EXCEPTION 'Runner not authorised' USING errcode = '42501'; END IF;
  SELECT * INTO j FROM public.reading_jobs WHERE id = p_job_id FOR UPDATE;
  IF NOT FOUND OR j.status <> 'running' THEN RAISE EXCEPTION 'Job is not running' USING errcode = '55006'; END IF;
  SELECT * INTO v FROM public.reading_versions WHERE id = j.version_id FOR UPDATE;
  IF jsonb_typeof(p_result->'pages') IS DISTINCT FROM 'array' OR jsonb_array_length(p_result->'pages') = 0 OR jsonb_array_length(p_result->'pages') > 5000 THEN
    RAISE EXCEPTION 'Result has no usable page list' USING errcode = '22023';
  END IF;
  n := jsonb_array_length(p_result->'pages');
  IF (p_result->>'sourcePages')::integer IS DISTINCT FROM n THEN RAISE EXCEPTION 'Page count does not match the source page count' USING errcode = '22023'; END IF;
  v_prefix := 'reading-pages/' || v.id || '/';
  DELETE FROM public.reading_pages WHERE version_id = v.id;
  FOR pg IN SELECT * FROM jsonb_array_elements(p_result->'pages') LOOP
    i := i + 1;
    IF (pg->>'ord')::integer <> i THEN RAISE EXCEPTION 'Pages must be in source order without gaps (expected %, got %)', i, pg->>'ord' USING errcode = '22023'; END IF;
    IF (pg->>'id') = ANY (v_ids) THEN RAISE EXCEPTION 'Duplicate page identity %', pg->>'id' USING errcode = '22023'; END IF;
    v_ids := v_ids || (pg->>'id');
    IF left(pg#>>'{fit,key}', char_length(v_prefix)) <> v_prefix THEN RAISE EXCEPTION 'Page image key outside the version prefix' USING errcode = '22023'; END IF;
    v_zoom := CASE WHEN jsonb_typeof(pg->'zoom') = 'object' THEN pg->'zoom' ELSE NULL END;
    IF v_zoom IS NOT NULL AND left(v_zoom->>'key', char_length(v_prefix)) <> v_prefix THEN RAISE EXCEPTION 'Zoom image key outside the version prefix' USING errcode = '22023'; END IF;
    INSERT INTO public.reading_pages (version_id, page_id, ord, number, blank, fit_key, fit_width, fit_height, zoom_key, zoom_width, zoom_height, fingerprint, fit_bytes, zoom_bytes)
    VALUES (v.id, pg->>'id', i, i, coalesce((pg->>'blank')::boolean, false), pg#>>'{fit,key}', (pg#>>'{fit,w}')::integer, (pg#>>'{fit,h}')::integer,
            v_zoom->>'key', (v_zoom->>'w')::integer, (v_zoom->>'h')::integer, pg->>'fp', (pg#>>'{fit,bytes}')::integer, (v_zoom->>'bytes')::integer);
  END LOOP;
  UPDATE public.reading_versions SET status = 'prepared', page_count = n, source_page_count = n, source_sha256 = nullif(p_result->>'sourceSha256', ''),
    prep_report = p_result->'report', prep_error = NULL, prepared_at = now(),
    superseded_at = CASE WHEN pages_purged_at IS NOT NULL THEN NULL ELSE superseded_at END,   -- re-preparing a purged version restarts its retention clock
    pages_purged_at = NULL,
    verified_at = CASE WHEN coalesce((p_result->'report'->>'verified')::boolean, false) THEN now() END, updated_at = now() WHERE id = v.id;
  UPDATE public.reading_jobs SET status = 'succeeded', finished_at = now() WHERE id = j.id;
  PERFORM public._reading_event(v.edition_id, v.id, 'prepared', jsonb_build_object('pages', n));
  RETURN jsonb_build_object('versionId', v.id, 'pages', n);
END
$$;

CREATE FUNCTION public.reading_runner_fail(p_token text, p_job_id uuid, p_error text, p_retryable boolean)
RETURNS void LANGUAGE plpgsql SECURITY DEFINER SET search_path = pg_catalog, public
AS $$
DECLARE j public.reading_jobs; v public.reading_versions; v_retry boolean;
BEGIN
  IF NOT public._reading_runner_ok(p_token) THEN RAISE EXCEPTION 'Runner not authorised' USING errcode = '42501'; END IF;
  SELECT * INTO j FROM public.reading_jobs WHERE id = p_job_id FOR UPDATE;
  IF NOT FOUND OR j.status <> 'running' THEN RAISE EXCEPTION 'Job is not running' USING errcode = '55006'; END IF;
  v_retry := coalesce(p_retryable, false) AND j.attempt < 3;
  UPDATE public.reading_jobs SET status = 'failed', error = left(p_error, 2000), retryable = coalesce(p_retryable, false), finished_at = now() WHERE id = j.id;
  -- Partial output never becomes visible: pages are only written by reading_runner_complete.
  DELETE FROM public.reading_pages WHERE version_id = j.version_id;
  IF v_retry THEN
    INSERT INTO public.reading_jobs (version_id, attempt, status) VALUES (j.version_id, j.attempt + 1, 'queued');
    UPDATE public.reading_versions SET status = 'queued', prep_error = left(p_error, 2000), updated_at = now() WHERE id = j.version_id;
  ELSE
    UPDATE public.reading_versions SET status = 'failed', prep_error = left(p_error, 2000), updated_at = now() WHERE id = j.version_id RETURNING * INTO v;
    PERFORM public._reading_event(v.edition_id, v.id, 'preparation_failed', jsonb_build_object('error', left(p_error, 500)));
  END IF;
END
$$;

-- Cheap idle check for the scheduled workflow: how many jobs could be claimed right now (queued, or running with an expired lease).
-- Read-only, so a tick with nothing to do can stop before installing anything.
CREATE FUNCTION public.reading_runner_pending(p_token text)
RETURNS integer LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path = pg_catalog, public
AS $$
BEGIN
  IF NOT public._reading_runner_ok(p_token) THEN RAISE EXCEPTION 'Runner not authorised' USING errcode = '42501'; END IF;
  RETURN (SELECT count(*)::integer FROM public.reading_jobs WHERE status = 'queued' OR (status = 'running' AND lease_until < now()));
END
$$;

-- ---------------------------------------------------------------------------------------------------------------------------
-- Retention (runner-token gated; nothing here is reachable by an API role). The dry run only calls the snapshot; deletion calls the
-- purge function per version, which re-checks every protection inside one transaction before it reports which objects may go.
-- ---------------------------------------------------------------------------------------------------------------------------
CREATE FUNCTION public.reading_runner_retention_snapshot(p_token text)
RETURNS jsonb LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path = pg_catalog, public
AS $$
BEGIN
  IF NOT public._reading_runner_ok(p_token) THEN RAISE EXCEPTION 'Runner not authorised' USING errcode = '42501'; END IF;
  RETURN jsonb_build_object('now', now(), 'versions', coalesce((
    SELECT jsonb_agg(jsonb_build_object(
      'id', v.id, 'editionId', v.edition_id, 'seq', v.seq, 'status', v.status, 'editionStatus', e.status,
      'createdAt', v.created_at, 'updatedAt', v.updated_at, 'preparedAt', v.prepared_at, 'supersededAt', v.superseded_at,
      'sourceKey', v.source_key, 'sourceBytes', v.source_bytes, 'sourcePurgedAt', v.source_purged_at, 'pagesPurgedAt', v.pages_purged_at,
      'isPublished', e.published_version_id = v.id, 'isPrevious', e.previous_version_id = v.id,
      'activeJob', EXISTS (SELECT 1 FROM public.reading_jobs j WHERE j.version_id = v.id AND j.status IN ('queued', 'running')),
      'pageBytes', coalesce((SELECT sum(coalesce(p.fit_bytes, 0) + coalesce(p.zoom_bytes, 0)) FROM public.reading_pages p WHERE p.version_id = v.id), 0),
      'keys', coalesce((SELECT jsonb_agg(k) FROM (
                 SELECT p.fit_key AS k FROM public.reading_pages p WHERE p.version_id = v.id
                 UNION ALL SELECT p.zoom_key FROM public.reading_pages p WHERE p.version_id = v.id AND p.zoom_key IS NOT NULL) x), '[]'::jsonb)
    ) ORDER BY v.edition_id, v.seq)
    FROM public.reading_versions v JOIN public.reading_editions e ON e.id = v.edition_id), '[]'::jsonb));
END
$$;

-- p_kind = 'pages': delete the page list of a superseded/unpublished PREPARED version (status becomes 'purged') and return the object keys
--                   that no other version still references. p_kind = 'source': mark the original PDF removed and return its key.
-- Refused (55006) for: the published version, the rollback version, any version with an active upload/job, and anything touched within
-- p_min_age (never below 24 h: the delivery grace for CDN and device caches).
CREATE FUNCTION public.reading_runner_retention_purge(p_token text, p_version_id uuid, p_kind text, p_min_age interval DEFAULT interval '24 hours')
RETURNS jsonb LANGUAGE plpgsql SECURITY DEFINER SET search_path = pg_catalog, public
AS $$
DECLARE e public.reading_editions; v public.reading_versions; v_keys text[]; v_floor interval := greatest(coalesce(p_min_age, interval '24 hours'), interval '24 hours');
BEGIN
  IF NOT public._reading_runner_ok(p_token) THEN RAISE EXCEPTION 'Runner not authorised' USING errcode = '42501'; END IF;
  IF p_kind IS NULL OR p_kind NOT IN ('pages', 'source') THEN RAISE EXCEPTION 'Unknown purge kind' USING errcode = '22023'; END IF;
  SELECT * INTO e FROM public.reading_editions WHERE id = (SELECT edition_id FROM public.reading_versions WHERE id = p_version_id) FOR UPDATE;
  IF NOT FOUND THEN RAISE EXCEPTION 'Version not found' USING errcode = 'P0002'; END IF;
  SELECT * INTO v FROM public.reading_versions WHERE id = p_version_id FOR UPDATE;
  IF e.published_version_id = v.id OR e.previous_version_id = v.id THEN RAISE EXCEPTION 'Protected: published or rollback version' USING errcode = '55006'; END IF;
  IF v.status IN ('uploading', 'uploaded', 'queued', 'preparing')
     OR EXISTS (SELECT 1 FROM public.reading_jobs j WHERE j.version_id = v.id AND j.status IN ('queued', 'running')) THEN
    RAISE EXCEPTION 'Protected: upload or preparation in progress' USING errcode = '55006';
  END IF;
  -- Repeating a purge that already happened is harmless, so it is answered before the age check (the first purge refreshed updated_at).
  IF p_kind = 'pages' AND v.status = 'purged' THEN RETURN jsonb_build_object('versionId', v.id, 'kind', 'pages', 'keys', '[]'::jsonb, 'already', true); END IF;
  IF p_kind = 'source' AND v.source_purged_at IS NOT NULL THEN RETURN jsonb_build_object('versionId', v.id, 'kind', 'source', 'sourceKey', NULL, 'already', true); END IF;
  IF greatest(v.updated_at, coalesce(v.superseded_at, v.updated_at)) > now() - v_floor THEN
    RAISE EXCEPTION 'Protected: within the delivery grace period' USING errcode = '55006';
  END IF;
  IF p_kind = 'pages' THEN
    IF v.status <> 'prepared' THEN RAISE EXCEPTION 'Only a prepared version has page images to purge' USING errcode = '55006'; END IF;
    SELECT coalesce(array_agg(DISTINCT k), ARRAY[]::text[]) INTO v_keys FROM (
      SELECT p.fit_key AS k FROM public.reading_pages p WHERE p.version_id = v.id
      UNION SELECT p.zoom_key FROM public.reading_pages p WHERE p.version_id = v.id AND p.zoom_key IS NOT NULL) x
     WHERE k NOT IN (SELECT o.fit_key FROM public.reading_pages o WHERE o.version_id <> v.id
                     UNION SELECT o.zoom_key FROM public.reading_pages o WHERE o.version_id <> v.id AND o.zoom_key IS NOT NULL);
    DELETE FROM public.reading_pages WHERE version_id = v.id;
    UPDATE public.reading_versions SET status = 'purged', pages_purged_at = now() WHERE id = v.id;   -- updated_at is left alone: it is the age basis of the next purge
    PERFORM public._reading_event(v.edition_id, v.id, 'pages_purged', jsonb_build_object('objects', coalesce(array_length(v_keys, 1), 0)));
    RETURN jsonb_build_object('versionId', v.id, 'kind', 'pages', 'keys', to_jsonb(v_keys));
  END IF;
  UPDATE public.reading_versions SET source_purged_at = now() WHERE id = v.id;
  PERFORM public._reading_event(v.edition_id, v.id, 'source_purged', NULL);
  RETURN jsonb_build_object('versionId', v.id, 'kind', 'source', 'sourceKey', v.source_key);
END
$$;

-- ---------------------------------------------------------------------------------------------------------------------------
-- Public RPCs: published editions and approved public fields only
-- ---------------------------------------------------------------------------------------------------------------------------
CREATE FUNCTION public.reading_public_editions()
RETURNS jsonb LANGUAGE sql STABLE SECURITY DEFINER SET search_path = pg_catalog, public
AS $$
  SELECT coalesce(jsonb_agg(item ORDER BY (item->>'publishedAt') DESC), '[]'::jsonb) FROM (
    SELECT jsonb_build_object(
      'editionId', e.edition_key, 'version', v.version, 'title', m->>'title', 'author', m->>'author', 'cover', m->>'cover',
      'bookId', m->'bookId', 'pageCount', v.page_count, 'publishedAt', e.published_at) AS item
    FROM public.reading_editions e
    JOIN public.reading_versions v ON v.id = e.published_version_id
    CROSS JOIN LATERAL (SELECT public._reading_meta(e) AS m) x
    WHERE e.status = 'published' AND v.status = 'prepared' AND v.verified_at IS NOT NULL AND x.m IS NOT NULL
  ) s
$$;

CREATE FUNCTION public.reading_public_edition(p_edition_key text)
RETURNS jsonb LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path = pg_catalog, public
AS $$
DECLARE e public.reading_editions; v public.reading_versions; m jsonb;
BEGIN
  SELECT * INTO e FROM public.reading_editions WHERE edition_key = p_edition_key AND status = 'published';
  IF NOT FOUND THEN RETURN NULL; END IF;
  SELECT * INTO v FROM public.reading_versions WHERE id = e.published_version_id AND status = 'prepared' AND verified_at IS NOT NULL;
  IF NOT FOUND THEN RETURN NULL; END IF;
  m := public._reading_meta(e);
  IF m IS NULL THEN RETURN NULL; END IF;
  RETURN jsonb_build_object(
    'editionId', e.edition_key, 'version', v.version, 'title', m->>'title', 'author', m->>'author', 'cover', m->>'cover', 'bookId', m->'bookId', 'pageCount', v.page_count,
    'pages', coalesce((SELECT jsonb_agg(jsonb_build_object('id', p.page_id, 'number', p.number, 'blank', p.blank,
                         'fit', jsonb_build_object('w', p.fit_width, 'h', p.fit_height),
                         'zoom', CASE WHEN p.zoom_key IS NULL THEN NULL ELSE jsonb_build_object('w', p.zoom_width, 'h', p.zoom_height) END) ORDER BY p.ord)
                       FROM public.reading_pages p WHERE p.version_id = v.id), '[]'::jsonb));
END
$$;

-- Authorisation + key lookup for one image. This is the content-delivery gate: an image is served only while its edition is
-- published and the version is the published one (or was replaced less than an hour ago, so open readers are not cut off
-- mid-page). A hidden edition serves nothing. Unknown ids and unprepared versions return NULL.
CREATE FUNCTION public.reading_public_asset(p_edition_key text, p_version text, p_page_id text, p_variant text)
RETURNS text LANGUAGE sql STABLE SECURITY DEFINER SET search_path = pg_catalog, public
AS $$
  SELECT CASE p_variant WHEN 'fit' THEN p.fit_key WHEN 'zoom' THEN p.zoom_key END
  FROM public.reading_editions e
  JOIN public.reading_versions v ON v.edition_id = e.id AND v.version = p_version
  JOIN public.reading_pages p ON p.version_id = v.id AND p.page_id = p_page_id
  WHERE e.edition_key = p_edition_key
    AND e.status = 'published'
    AND v.status = 'prepared' AND v.verified_at IS NOT NULL
    AND (v.id = e.published_version_id OR (v.id = e.previous_version_id AND v.superseded_at > now() - interval '1 hour'))
    AND public._reading_meta(e) IS NOT NULL
$$;

REVOKE ALL ON FUNCTION public.reading_admin_get_for_book(bigint) FROM PUBLIC, anon, authenticated, service_role;
REVOKE ALL ON FUNCTION public.reading_admin_get(uuid) FROM PUBLIC, anon, authenticated, service_role;
REVOKE ALL ON FUNCTION public.reading_admin_ensure_edition_for_book(bigint) FROM PUBLIC, anon, authenticated, service_role;
REVOKE ALL ON FUNCTION public.reading_admin_create_digital(text, text, text) FROM PUBLIC, anon, authenticated, service_role;
REVOKE ALL ON FUNCTION public.reading_admin_update_digital(uuid, text, text, text) FROM PUBLIC, anon, authenticated, service_role;
REVOKE ALL ON FUNCTION public.reading_admin_set_permission(uuid, text, text, text, text, boolean) FROM PUBLIC, anon, authenticated, service_role;
REVOKE ALL ON FUNCTION public.reading_admin_begin_version(uuid, text, bigint, integer) FROM PUBLIC, anon, authenticated, service_role;
REVOKE ALL ON FUNCTION public.reading_admin_attach_r2_upload(uuid, text) FROM PUBLIC, anon, authenticated, service_role;
REVOKE ALL ON FUNCTION public.reading_admin_upload_state(uuid) FROM PUBLIC, anon, authenticated, service_role;
REVOKE ALL ON FUNCTION public.reading_admin_open_upload(uuid) FROM PUBLIC, anon, authenticated, service_role;
REVOKE ALL ON FUNCTION public.reading_admin_record_part(uuid, integer, text, bigint) FROM PUBLIC, anon, authenticated, service_role;
REVOKE ALL ON FUNCTION public.reading_admin_complete_upload(uuid, bigint) FROM PUBLIC, anon, authenticated, service_role;
REVOKE ALL ON FUNCTION public.reading_admin_abort_upload(uuid) FROM PUBLIC, anon, authenticated, service_role;
REVOKE ALL ON FUNCTION public.reading_admin_retry_preparation(uuid) FROM PUBLIC, anon, authenticated, service_role;
REVOKE ALL ON FUNCTION public.reading_admin_discard_version(uuid) FROM PUBLIC, anon, authenticated, service_role;
REVOKE ALL ON FUNCTION public.reading_admin_preview_manifest(uuid) FROM PUBLIC, anon, authenticated, service_role;
REVOKE ALL ON FUNCTION public.reading_admin_preview_asset(uuid, text, text) FROM PUBLIC, anon, authenticated, service_role;
REVOKE ALL ON FUNCTION public.reading_admin_publish(uuid, uuid) FROM PUBLIC, anon, authenticated, service_role;
REVOKE ALL ON FUNCTION public.reading_admin_hide(uuid) FROM PUBLIC, anon, authenticated, service_role;
REVOKE ALL ON FUNCTION public.reading_admin_list(integer, integer) FROM PUBLIC, anon, authenticated, service_role;
REVOKE ALL ON FUNCTION public.reading_runner_claim(text, text) FROM PUBLIC, anon, authenticated, service_role;
REVOKE ALL ON FUNCTION public.reading_runner_heartbeat(text, uuid) FROM PUBLIC, anon, authenticated, service_role;
REVOKE ALL ON FUNCTION public.reading_runner_complete(text, uuid, jsonb) FROM PUBLIC, anon, authenticated, service_role;
REVOKE ALL ON FUNCTION public.reading_runner_fail(text, uuid, text, boolean) FROM PUBLIC, anon, authenticated, service_role;
REVOKE ALL ON FUNCTION public.reading_runner_pending(text) FROM PUBLIC, anon, authenticated, service_role;
REVOKE ALL ON FUNCTION public.reading_runner_retention_snapshot(text) FROM PUBLIC, anon, authenticated, service_role;
REVOKE ALL ON FUNCTION public.reading_runner_retention_purge(text, uuid, text, interval) FROM PUBLIC, anon, authenticated, service_role;
REVOKE ALL ON FUNCTION public.reading_public_editions() FROM PUBLIC, anon, authenticated, service_role;
REVOKE ALL ON FUNCTION public.reading_public_edition(text) FROM PUBLIC, anon, authenticated, service_role;
REVOKE ALL ON FUNCTION public.reading_public_asset(text, text, text, text) FROM PUBLIC, anon, authenticated, service_role;

GRANT EXECUTE ON FUNCTION
  public.reading_admin_get_for_book(bigint), public.reading_admin_get(uuid), public.reading_admin_ensure_edition_for_book(bigint),
  public.reading_admin_create_digital(text, text, text), public.reading_admin_update_digital(uuid, text, text, text),
  public.reading_admin_set_permission(uuid, text, text, text, text, boolean), public.reading_admin_begin_version(uuid, text, bigint, integer),
  public.reading_admin_attach_r2_upload(uuid, text), public.reading_admin_upload_state(uuid), public.reading_admin_open_upload(uuid),
  public.reading_admin_record_part(uuid, integer, text, bigint), public.reading_admin_complete_upload(uuid, bigint), public.reading_admin_abort_upload(uuid),
  public.reading_admin_retry_preparation(uuid), public.reading_admin_discard_version(uuid), public.reading_admin_preview_manifest(uuid),
  public.reading_admin_preview_asset(uuid, text, text), public.reading_admin_publish(uuid, uuid), public.reading_admin_hide(uuid), public.reading_admin_list(integer, integer)
  TO authenticated;
GRANT EXECUTE ON FUNCTION
  public.reading_runner_claim(text, text), public.reading_runner_heartbeat(text, uuid), public.reading_runner_complete(text, uuid, jsonb), public.reading_runner_fail(text, uuid, text, boolean),
  public.reading_runner_pending(text), public.reading_runner_retention_snapshot(text), public.reading_runner_retention_purge(text, uuid, text, interval)
  TO anon, authenticated;
GRANT EXECUTE ON FUNCTION
  public.reading_public_editions(), public.reading_public_edition(text), public.reading_public_asset(text, text, text, text)
  TO anon, authenticated;

COMMIT;
