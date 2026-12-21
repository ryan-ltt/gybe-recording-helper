-- hide profiles.email from the browser.
--
-- profiles is readable by everyone (the users tab, leaderboards, the discord
-- bot), and until now that included the email column: anyone holding the
-- publishable key could list every user's email address, private profiles too.
--
-- column privileges do the hiding: anon and authenticated may still read every
-- other column, and still write email (sign up, settings), but can no longer
-- select it. the service role is unaffected.
--
-- the two places the site needed an email before signing in (log in by
-- username, password reset by username) now go through the username-auth edge
-- function, which looks the email up server-side and never returns it.
--
-- apply order:
--   1. deploy the edge function:
--        supabase functions deploy username-auth --no-verify-jwt
--   2. deploy the site (src/header.ts calls the function)
--   3. run this file
-- running it before step 2 breaks log in by username on the old site.
--
-- a column added to profiles later is NOT readable by the browser until it is
-- added to the grant below.

revoke select on profiles from anon, authenticated;
grant select (user_id, username, is_public, created_at) on profiles to anon, authenticated;

notify pgrst, 'reload schema';

-- check (should fail with "permission denied for table profiles"):
--   set role anon; select email from profiles limit 1; reset role;
