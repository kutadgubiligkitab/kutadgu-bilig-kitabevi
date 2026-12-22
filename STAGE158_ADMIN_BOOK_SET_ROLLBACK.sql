-- Rollback for STAGE158_ADMIN_BOOK_SET.sql. Drops the two new functions only.
-- Books and sets saved through them are ordinary rows and stay as they are.
-- Deploy the previous admin files first: the new set screen needs these functions.

DROP FUNCTION IF EXISTS public.admin_save_book_set(uuid, jsonb);
DROP FUNCTION IF EXISTS public.admin_list_book_sets();
