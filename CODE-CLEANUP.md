# Code cleanup backlog

Findings from a code review in December 2026, updated after the TypeScript rewrite.
After any change, run `npm run check` and `npm run build` for the site, and `mypy` and `ruff check` for
[pipeline/](pipeline/). Then check the affected view in light and dark mode, logged in and logged out.

## 1. Done in the rewrite

Every item in the old sections 1 ("code that could be shared") and 2 ("confusing or out of date") is
resolved, or the file it was about is gone:

- One page, [src/main.ts](src/main.ts), and one stylesheet, [style.css](style.css). They share the
  Supabase client, the header, escaping (the `html` template in [src/dom.ts](src/dom.ts) escapes every
  interpolated value), the show_tracking row builder (`saveTracking` in [src/state.ts](src/state.ts)),
  setlist rendering, recording links and the upload reader.
- `recommendations.js`, the hand-copied `ALIAS_MAP`, `sync-predictions.js`'s `loadShared()` trick and
  the page set-up at the bottom of `users.js` are gone. [sync-predictions.ts](sync-predictions.ts)
  imports [src/predictions/model.ts](src/predictions/model.ts) directly (Node 24 strips the types).
- `jaccard` is now `similarity`. The era bands and the hard-coded `'2024–2026'` label are gone. The
  tracking load runs once per auth change, and errors from that load show a toast.
- The Python scripts are one package, [pipeline/](pipeline/) (`python -m pipeline --help`). Every file
  is read and written through `read_json` / `write_json` in
  [pipeline/common.py](pipeline/common.py), always as UTF-8.

## 2. Still open

- **Song clean-up rules exist twice**: `normalizeSong()` in [src/songs.ts](src/songs.ts) and `_CLEAN` in
  [pipeline/songs.py](pipeline/songs.py). Both read [songs.json](songs.json), so only the clean-up regexes
  need keeping in step. Moving them into songs.json would leave one copy.
- **Vercel serves the whole repo root** (`outputDirectory: "."`), so the data files and `src/` are public,
  as they were before. [.vercelignore](.vercelignore) keeps out the pipeline and the notes. If that
  matters, build into a `public/` folder.

## 3. Security follow-ups (need Supabase access)

Verified on 2026-12-05 with the public anon key (the same access any visitor has):

- **Emails are public.** `profiles.email` is readable without logging in; 30 of 61 profiles have one.
  It's needed because logging in and "forgot password" ([src/header.ts](src/header.ts)) look up the email by
  username first. Fix: a `security definer` SQL function that signs in by username (or returns the email only
  inside the sign-in flow), then revoke `select` on the `email` column from `anon`/`authenticated`
  (keep it readable by the owner, for the settings view).
- **Private users' picks are public.** `user_picks` rows of 3 private users are readable anonymously.
  [src/picks.ts](src/picks.ts) hides them only in the browser. Add an RLS policy joining `profiles.is_public` (owner
  always allowed). `show_tracking` is already protected correctly.
- **The allowed-characters check for usernames (`^[a-zA-Z0-9_-]+$`) runs only in the browser.** The site
  now escapes every username (the `html` template), so a crafted name can no longer run as script there.
  It could still do harm anywhere else that shows usernames. Confirmed in the database:
  `profiles` has no CHECK constraint on `username` (only `UNIQUE`), and the "Own profile" policy lets a
  user update their own row freely, so nothing stops one being saved. All
  61 current usernames are clean. Add
  `alter table profiles add constraint username_format check (username ~ '^[A-Za-z0-9_-]+$');`
- **Accounts with no email that changed username before the 2026-12 fix couldn't log in by username.**
  Two accounts were affected (checked 2026-12-05); repair SQL was handed to the owner. Re-check with:
  `select count(*) from auth.users u join profiles p on p.user_id=u.id where u.email like '%@no-email.local' and lower(u.email) <> lower(p.username)||'@no-email.local';`
- Policies as found on 2026-12-05: `profiles` "Public read" (`true`, whole row including `email`);
  `user_picks` "picks_select_all" (`true`); `votes` and `comments` "Read all" (`true`, by design);
  `show_tracking` readable only for public profiles (correct). `performance_scores` is a view.
- **The base schema isn't in the repo**, so none of the above can be reviewed from code. Migrations cover only
  predictions, and `migrations/004_admin_role.sql` is in `.gitignore`. Export the schema and RLS policies
  for `profiles`, `show_tracking`, `votes`, `comments`, `user_picks`, `performance_scores`.
- **Supabase Auth redirect allowlist**: password-reset links still go to `/profile/settings.html`, which
  [vercel.json](vercel.json) redirects to `/?view=settings`. The sign-in hash survives the redirect, and
  `adoptSearchView()` in [src/router.ts](src/router.ts) leaves it for supabase-js to read. Make sure that URL
  (production and preview domains) is under Authentication → URL Configuration → Redirect URLs.
  Untested end to end: it needs a real reset email.
