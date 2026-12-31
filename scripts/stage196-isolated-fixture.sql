-- For the Stage 196 tests, on a throwaway database only: what the live project has beside the reading stages.
CREATE TABLE public.book_staff_users (user_id uuid PRIMARY KEY, active boolean NOT NULL DEFAULT true, deleted_at timestamptz);
CREATE FUNCTION public.is_kutadgu_book_staff() RETURNS boolean LANGUAGE sql STABLE SECURITY DEFINER SET search_path = public AS
  $$ SELECT EXISTS (SELECT 1 FROM public.book_staff_users s WHERE s.user_id = auth.uid() AND s.active AND s.deleted_at IS NULL) $$;
GRANT EXECUTE ON FUNCTION public.is_kutadgu_book_staff() TO authenticated;

-- the two review tables with their rules for readers, worded as on the live project
CREATE TABLE public.book_reviews (id integer PRIMARY KEY, user_id uuid NOT NULL);
CREATE TABLE public.book_review_replies (id integer PRIMARY KEY, user_id uuid NOT NULL);
CREATE TABLE public.blocked_authors (viewer uuid NOT NULL, author uuid NOT NULL);
CREATE FUNCTION public.book_review_author_is_blocked(p_author uuid) RETURNS boolean LANGUAGE sql STABLE SECURITY DEFINER SET search_path = public AS
  $$ SELECT EXISTS (SELECT 1 FROM public.blocked_authors b WHERE b.viewer = auth.uid() AND b.author = p_author) $$;
GRANT EXECUTE ON FUNCTION public.book_review_author_is_blocked(uuid) TO authenticated;
ALTER TABLE public.book_reviews ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.book_review_replies ENABLE ROW LEVEL SECURITY;
GRANT SELECT ON public.book_reviews, public.book_review_replies TO authenticated;
CREATE POLICY "everyone reads reviews" ON public.book_reviews FOR SELECT TO authenticated USING (true);
CREATE POLICY "everyone reads replies" ON public.book_review_replies FOR SELECT TO authenticated USING (true);
CREATE POLICY "hide blocked review authors" ON public.book_reviews AS RESTRICTIVE FOR SELECT TO authenticated
  USING ((user_id = (SELECT auth.uid())) OR (NOT public.book_review_author_is_blocked(user_id)) OR public.is_kutadgu_admin());
CREATE POLICY "hide blocked reply authors" ON public.book_review_replies AS RESTRICTIVE FOR SELECT TO authenticated
  USING ((user_id = (SELECT auth.uid())) OR (NOT public.book_review_author_is_blocked(user_id)) OR public.is_kutadgu_admin());
