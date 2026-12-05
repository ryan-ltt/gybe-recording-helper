# Code cleanup backlog

Findings from a code review (December 2026) that were deliberately left for later.
Bugs from that review are already fixed. This file covers two kinds of work:
shared code to pull out, and code that is confusing or out of date. A third section lists
security follow-ups that need database access.

Line numbers were correct when this was written; search for the quoted code if they've moved.
Behaviour should not change unless an item says so. After each change, check the affected
tab in the browser (`npx serve .` or similar) in light and dark mode, logged in and out.

## 1. Code that could be shared

Main page scripts load in this order (bottom of `index.html`): `best-recordings-loader.js`,
`tapers-loader.js`, `songs.js`, `index.js`, then the tab scripts. `profile/index.html` and
`profile/settings.html` are separate pages with their own inline `<script>` and don't load `index.js`.
A new shared file needs adding to all three pages.

- **HTML escaping exists in five places.** `escapeHtml` in `index.js`, another `escapeHtml` in
  `profile/index.html` (doesn't escape `'`), `predEscape` in `predictions.js`, and inline
  `.replace(/&/g,'&amp;')…` chains in `users.js` (`renderUserBody`, user note) and `profile/index.html`
  (`existingNote`). Keep one in a shared file; `jsAttr` in `index.js` depends on it.
- **Supabase client setup, header login area, theme toggle and logout are copied three times**
  (`index.js`, `profile/index.html`, `profile/settings.html`): `_SB_URL`/`_SB_KEY`/`sbClient`,
  `updateHeaderAuth`, `toggleTheme`, `doLogout`. A shared `common.js` loaded by all three pages fits.
- **Saving a show_tracking row is built by hand in five places**: `eras.js` `saveNoteValue`,
  `toggleTracking`, `bulkImportTracking`; `profile/index.html` `saveNoteValue`, `bulkImportTracking`.
  Each assembles `{user_id, show_date, attended, listened, listened_notes, attended_notes}`.
  One `trackingRow(date, overrides)` helper.
- **Setlist rendering is repeated** (soundcheck split, show note, song lengths, credits):
  `eras.js` `renderEraShowList`, `users.js` `renderUserBody`, `tapers.js` `renderTaperBody`,
  `profile/index.html` `renderShowList`. They have drifted: the profile and users versions
  skip song lengths, and the profile version drops `white-space:pre-line` on notes.
- **Recording links that bypass `recLinkAttrs`**: `versions.js` (`version-card-rec`) and
  `profile/index.html` (`recsHtml`, which re-implements it). The versions one doesn't highlight
  the best recording.
- **The file-upload reader is copied**: `loadTrackFile` in `eras.js` and `profile/index.html`, plus
  `loadListened` in `discover.js` (same parse, different target).
- **Local date-to-show maps rebuilt instead of using the global `showByDate`**: `picks.js`
  (`renderPicksTopShows`, `renderPicksCardBody`), and `shows.find(...)` in
  `predictions.js` `predRenderShowBlock`.
- **The similar/different label is built twice** in `discover.js` (`discoverShows` list loop and
  the graph node click handler).
- **The sub-tab buttons inside user and taper cards are long inline-styled strings**
  (`users.js` `renderUserBody`, `tapers.js` `renderTaperBody` `tab()`). Make one helper plus a CSS class.
- **About 1,500 lines of CSS sit inline in `index.html`'s `<style>`**, while `index.css` exists. The string
  `font-family:Monaco,'JetBrains Mono',monospace` is repeated inline hundreds of times in HTML and JS
  templates; a `.mono` class would remove most of them. Do this as its own change: it touches everything.
- **Python scraping helpers are copied between `update-shows.py` and `scrape-gybe.py`**: `fetch`,
  `strip_tags`, `normalize_date`, `extract_show_links`, `parse_year_page_table`, `parse_show`,
  `parse_note`, `fetch_archive_*`, `_parse_info_txt`, `check_recording_live`, `prune_dead_recordings`.
  Move them to a `gybe_common.py` (like `band_common.py` for the other bands). The two `parse_show`
  copies differ in one regex (only the daily updater stops a song at `<br>`). On 2026-12-05 both gave
  identical output on all 908 show pages, so either version can be kept, but re-check that after
  merging.

## 2. Code that is confusing or out of date

- **`recommendations.js` is dead code.** It's loaded in `index.html` but `RECOMMENDATIONS` is never
  read (the picks tab now comes from the database). Remove the file and its `<script>` tag.
- **`ALIAS_MAP` in `index.js` is filled from a hand-copied alias list**, despite the comment saying it
  comes from `normalizeSong`'s map. It has duplicates and is already missing `intro + monheim`.
  Move `MAP` out of `normalizeSong` in `songs.js` to a top-level const (it's currently rebuilt on
  every call, thousands of times per page load), then build `ALIAS_MAP` from its entries.
- **`sync-predictions.js` `loadShared()` runs `index.js` only up to the comment `// ─── Tab switching`.**
  Editing that comment breaks the daily CI job. The predictions code needs only `songs.js` and
  `shows`, so run `songs.js`, then `var shows = SHOWS_DATA;`, and drop `index.js`. Test with
  `node sync-predictions.js --dry-run` (needs `SUPABASE_SERVICE_KEY`).
- **Page setup is hidden at the bottom of `users.js`.** `applyHash()` is called there, which sets up the
  whole page's tab routing. It works only because `users.js` loads last. Move it to an explicit
  init at the end of the page (or a `DOMContentLoaded` handler).
- **`discover.js` calls its similarity score `jaccard`**, but the formula is
  overlap / √(|A|·|B|), a cosine-style score. Rename it (`similarity`).
- **`discover.js` `ERA_BANDS`: the last label is hard-coded as `'2024–2026'`** and will be wrong after 2026.
- **Stale comments and markup:**
  - `update-shows.py` header says it writes `setlists-data.js` (it writes `last-update.js`).
  - The `write_changelog` comment says "only 'date' key" (the key is `timestamp`).
  - `index.html` has an empty `<!-- TRACK TAB -->`.
  - `#usersControls` in `index.html` sets `display:none` twice.
- **Some CSS in `index.html`'s `<style>` is overridden a few lines after it's defined**:
  `.pred-bets-table` `nth-child` alignment, `.pred-lost-row` strikethrough, and `.pred-stat-label` /
  `.pred-stat-value`. Keep the effective rule only.
- **`renderUserBody` in `users.js` declares a local variable `shows`** that hides the global one. Rename it.
- **The site's tracking data loads twice when a logged-in page opens.** `getSession().then(...)` and
  `onAuthStateChange` in `index.js` both call `fetchUsername` + `loadTrackingThenBuild`.
- **`loadTrackingThenBuild` in `eras.js` ignores query errors.** A failure looks like "nothing
  tracked" and still sets `trackingLoaded = true`.
- **`picks.js` uses 2-space indentation**; the rest of the JS uses 4.
- **Python `open()` calls in most scripts don't pass `encoding='utf-8'`.** This is harmless today
  because `json.dump` writes ASCII, but `tapers.json` contains non-ASCII and some scripts already pass the
  encoding, so be consistent.

## 3. Security follow-ups (need Supabase access)

Verified on 2026-12-05 with the public anon key (the same access any visitor has):

- **Emails are public.** `profiles.email` is readable without logging in; 30 of 61 profiles have one.
  It's needed because `doLogin`/`sendPasswordReset` in `index.js` look up the email by username before
  signing in. Fix: a `security definer` SQL function that signs in by username (or returns the email only
  inside the sign-in flow), then revoke `select` on the `email` column from `anon`/`authenticated`
  (keep it readable by the owner via `settings.html`).
- **Private users' picks are public.** `user_picks` rows of 3 private users are readable anonymously.
  `picks.js` hides them only in the browser. Add an RLS policy joining `profiles.is_public` (owner
  always allowed). `show_tracking` is already protected correctly.
- **Usernames are inserted into HTML without escaping** (`index.js` header, `picks.js` card titles,
  `users.js` card titles, `versions.js` submitter and comment author, `predictions.js` is fine).
  The allowed-characters check (`^[a-zA-Z0-9_-]+$`) runs only in the browser. Confirmed in the database:
  `profiles` has no CHECK constraint on `username` (only `UNIQUE`), and the "Own profile" policy lets a
  user update their own row freely, so a crafted username would run as script for other visitors. All
  61 current usernames are clean. Escape them in the templates, and add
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
- **Supabase Auth redirect allowlist**: password-reset links now go to `/profile/settings.html`. Add that
  URL (production and preview domains) to Authentication → URL Configuration → Redirect URLs.
  `profile/index.html` forwards reset links to settings, so it works meanwhile.
