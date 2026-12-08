# Music Manager

A personal, mobile-first app for organizing Spotify playlists by swiping through songs, one card at a time.
Static web app (PWA) on GitHub Pages: no server, no build step, no framework, no costs.
Live: https://itsmegazord.github.io/music-manager/ (installed on an iPhone Home Screen).

No secrets in this repo: the Spotify Client ID and login tokens are entered and stored on the phone only.
Future Claude sessions: also read `CLAUDE.md`.

## How it's used

- **Keepers** are the playlists that stay (nine by default: the soccer-player playlists and Rides with Kenna).
  Everything else is merged into **Free Agents**, the review inbox. Liked Songs can be copied into Free Agents (copy only).
- Swipe a playlist: **Keep** (optionally "+ add to" other keepers), **Remove/Delete**, **Skip**, **Undo**. Decisions stay
  on the phone until **Review → Apply**.
- Removing from a keeper: the song is copied to Free Agents and checked first (or just removed if another keeper has it),
  then waits in **final review**. Permanent delete happens only from Free Agents, with its own confirmation.
- Sound: **Full songs** (Spotify Premium player), **30s previews** (Spotify's embed, no Web API use), **Silent sorting**.
- Tabs: **Home** (status, Continue, counts), **Review** (resume), **Library** (offline search of every song seen),
  **Activity** (waiting changes, finished/interrupted changes, Spotify usage, storage, cleanup).

## Architecture

| File | Responsibility |
|---|---|
| `index.html` | All screens (`<section class="view">`), sheets (`.sheet`), Content-Security-Policy |
| `style.css` | Miami Nights design system |
| `app.js` | Storage helpers, login (PKCE), Spotify request manager, journal, sessions and swiping, playback, review/apply, backup file, settings, boot |
| `organize.js` | Merge into Free Agents; filing songs from a source playlist |
| `hub.js` | Home dashboard, Library, Activity, diagnostics export, tab bar |
| `backup.js` | Backup state, backup file checks, restore preview and merge |
| `sw.js`, `sw-register.js` | Offline launch: network first, stores only the app's own files |
| `version.json` | Update banner. Keep in sync with `APP_VERSION` (app.js) and `VERSION` (sw.js); bump `?v=` in index.html |

Scripts load in order app → organize → hub → backup; boot runs on `DOMContentLoaded` after all of them.

### Data on the phone (`localStorage`, keys prefixed `mm_`)

| Key | What | Kept how |
|---|---|---|
| `token`, `client_id`, `refresh_lock` | Login (never exported) | Log in again |
| `settings`, `kept_override`, `kept_confirmed`, `chip_usage`, `stats` | Preferences and keeper choices | In backup |
| `session_<playlist id>` | Swipe progress and decisions (compact: song id, image prefix, empty fields rebuilt on load) | In backup |
| `tstate` | Per song: where you filed it (`placed`), listening history (`h`) | In backup |
| `del_queue` | Songs waiting for final review | In backup |
| `removed_log` | Recently deleted (with source playlist and liked status) | In backup |
| `journal` | Every confirmed change to Spotify, recorded before it starts | In backup |
| `contents_cache`, `track_meta`, `diag` | Playlist contents by snapshot, song details for Library, usage counts | Rebuilt; dropped first if storage is full |
| `owned`, `owned_all`, `me`, `synced_at`, `last_session`, `backup_last`, `account_first` | Bookkeeping | Rebuilt |
| `damaged_*` | Unreadable saved data, kept aside instead of being overwritten | Removable in Activity |

Every record is tagged with the Spotify user it belongs to; untagged (pre-1.2) data belongs to `account_first`.
Another account on the same phone never sees or acts on it.

Storage budget: Safari allows about 5 MB per site. Measured: 1,000 songs ≈ 0.4 MB, 5,000 ≈ 1.7 MB, 10,000 ≈ 3.4 MB.
Activity shows usage and warns above 70%. IndexedDB was evaluated and not adopted: the data fits, and a migration
would add risk without a demonstrated benefit at realistic library sizes.

## Spotify integration

Development Mode app (owner needs Premium; up to 5 allowlisted users). Endpoints used:

| Purpose | Endpoint | Limit per request |
|---|---|---|
| Who you are | `GET /me` (remembered) | |
| Your playlists + snapshot ids | `GET /me/playlists` | 50 per page |
| Playlist songs | `GET /playlists/{id}/items` (`market=from_token`, falls back without) | 50 per page |
| Add / remove songs | `POST` / `DELETE /playlists/{id}/items` (DELETE by URI removes every copy; no snapshot_id: with it Spotify silently ignored removals) | 100 |
| Create Free Agents | `POST /me/playlists` | |
| Liked Songs | `GET /me/tracks`; `GET /me/library/contains`, `PUT`/`DELETE /me/library` with URIs | 50 / 40 |
| Full playback | Web Playback SDK + one `PUT /me/player/play` per queue of up to 50 songs; swipes use the SDK's `nextTrack` | |
| Previews | Spotify embed iframe API (no Web API calls) | |

**Quota:** since July 2026, Development Mode usage is counted per developer account and shared by all its Development
Mode apps. A 429 with `"reason": "QUOTA_EXCEEDED"` means the budget is used up; Spotify publishes neither the size nor
the reset time. The app then sends nothing (across reloads and copies of the app) for 30 min → 1 h → 3 h → 6 h, and
says when Spotify didn't give a time. Other 429s: short `Retry-After` (≤ 20 s) is waited out quietly; otherwise
5 min → 15 min → 1 h → 3 h. Whether SDK skips count toward the budget is unverified: observe it in normal use
(Activity › Spotify usage, and whether pauses follow long Full-songs sessions); never test by exhausting the quota.
Measured on the iPhone (2026-12-07): a full-songs session with play, pause, resume and a swipe used one Web API request.

**Request manager** (`api()` in app.js): shares identical in-flight reads; spaces calls 150 ms; retries reads and
idempotent writes after network errors/5xx; **never retries POST blindly** (a lost answer → re-read the playlist);
any write to a playlist invalidates its cached contents; safety checks before removals use fresh snapshot ids and only
re-read playlists that changed; one token refresh at a time across app copies.

**CSP** allows `'unsafe-eval'` because Spotify's embed iframe API runs its code through eval (the app never does).
Every external Spotify script needs a CSP-enforced test (`preview_csp_test.py`).

**Policy notes (Developer Policy):** content is attributed to Spotify and links back (Open in Spotify); full streaming
only through the Premium SDK; nothing is downloaded or stored as audio; the embed player is shown unmodified
(its "Get Spotify" banner is Spotify's); exports and backups contain only the user's own data; Settings › Erase deletes
everything on the phone.

## Safety rules (enforced by tests)

1. A song leaves a playlist only after its copy is confirmed by re-reading Spotify.
2. Permanent removal only from Free Agents, with its own confirmation. Liked Songs hearts are removed only there, opt-out.
3. POST is never retried blindly; uncertain writes are reconciled by re-reading first.
4. Every confirmed change is journaled before it starts; cut-off runs show in Activity → Finish safely (re-reads first).
5. Offline or paused: applying stops before anything starts and says nothing changed.
6. During a Spotify pause nothing is sent until it ends.
7. A reload for an update is refused while a change runs.
8. Playlists are never deleted; covers never changed; audio never stored.
9. Restoring a backup never changes Spotify and never replaces newer data; restored decisions wait for Review.
10. Destructive tests only against the fake Spotify or disposable playlists.

## Design system (Miami Nights)

Midnight `#090B19`, surfaces `#15132D`/`#1E1B3D`, text `#F5F3FF`, secondary `#A9A4C7`.
Signature gradient blue `#3B82F6` → purple `#8B5CF6` → pink `#F43F9E` (buttons use the darker `--grad-btn` for white text).
Cyan = keep, coral/pink = remove, purple = selection/navigation, blue = playback/info, amber = warnings.
Album art is shown whole: `.art` gets `--art`; `::before` = blurred glow (z 0), `::after` = sharp cover (z 1), stamps z 2,
a ♪ placeholder under the cover shows if it can't load. Tap targets ≥ 44 pt; reduced motion respected.

## Backup format (version 2)

```
{ "app": "Music Manager", "format": "music-manager-backup", "version": 2, "appVersion": "1.3.0", "at": ISO date,
  "user": spotify user id, "playlistsIncluded": true|false,
  "playlists": [ { id, name, description, public, songs: [ { uri, name, artist, added, local? } ] } ],
  "state": { settings, kept_override, kept_confirmed, chip_usage, stats, sessions: { pid: session }, tstate,
             del_queue, removed_log, journal, last_session } }
```

Never contains tokens, the app ID, usage counts or another account's data. `playlists` is empty (with a note) when the
backup was made offline or during a pause. Version 1 files (playlists only) are a record, not restorable app state.
Restore checks: Music Manager file → format version ≤ 2 → same Spotify account → each session's shape (damaged parts skipped).
Merge rules: sessions only if missing on the phone, or the backup's is newer **and** has more decisions; history keeps
the newest entry per song; final review, Recently deleted and change history are added if missing; settings only if the
phone has none; keeper choices only for playlists not already chosen. Restored sessions are re-read from Spotify on open.
Liked Songs hearts aren't restored (Spotify still has them; only hearts removed in final delete are listed in Recently deleted).

Rebuilding playlists from a backup without the app: ask Claude/ChatGPT to turn `playlists` into one CSV per playlist
(title, artist) and import with a web transfer tool (e.g. Tune My Music: matches by title/artist, creates new playlists),
or have an OpenClaw script add the exact song links with the Spotify API.

## What to do when…

| Situation | In the app |
|---|---|
| New or reset phone | Install, log in, Settings › Restore a backup. Then open playlists (rechecked with Spotify). |
| "Spotify paused the app" | Keep swiping (Silent or previews); Library works. Apply after the pause. Don't retry. |
| Offline | Swiping, undo, Library, Activity work. Applying waits. |
| A change didn't finish | Activity › Didn't finish › Finish safely. |
| Storage getting full | Save a backup; Activity › remove progress of deleted playlists. Rebuildable caches are dropped automatically. |
| "Saved data was damaged" | Affected parts started fresh; restore a backup if needed; remove the unreadable copies in Activity. |
| Song flagged "Needs a look" | The sheet says what to do per item; Go to its card. |
| Login expired or revoked | The app shows the login screen; progress stays. |

## Tests

All tests use a fake Spotify (Playwright, Python). None touch a real account. From the repo root:

```
for t in release features liked ratelimit playback v12 offline art preview_csp recovery; do python3 -I tests/${t}_test.py . /tmp/shots; done
python3 -I tests/stress_test.py . /tmp/shots            # 1k/5k/10k synthetic libraries, CPU 4x slower
python3 -I tests/visual_shots.py . /tmp/shots [390x844] # screenshots of every main screen with real-looking covers; flags overflow and small controls
mkdir -p /tmp/old && for f in index.html app.js organize.js hub.js backup.js sw.js sw-register.js style.css manifest.json version.json icon-180.png icon-192.png icon-512.png; do git show <previous tag or commit>:$f > /tmp/old/$f 2>/dev/null; done
python3 -I tests/rollback_test.py . /tmp/old /tmp/shots  # this version's data under the previous release's code, and back
python3 -I tests/update_test.py . /tmp/old               # a phone on the previous release updates to this one
```

1.3.0 baseline: release 44, features 52, liked 16, ratelimit 21, playback 14, v12 78, offline 6, art 1, preview_csp 9,
recovery 57, stress 12, rollback 10 (vs 1.1.2 and 1.2.2), update 8 (from 1.1.2 and 1.2.2).
Existing suites run with service workers blocked and CSP bypassed; `v12` (test 1) and `preview_csp` enforce the CSP.
Lessons: fakes must behave like the real thing (real cover images; an embed that uses eval).

Physical iPhone acceptance (2026-12-07, 1.2.x): update, data kept, sharp art, silent + undo, previews, full songs,
Open in Spotify, offline launch, Library, diagnostics, offline apply stop, real write on a disposable playlist, visual pass.

## Releasing

1. Work on a branch; run every suite (and stress for storage/performance changes); look at screenshots.
2. Bump `APP_VERSION` (app.js), `VERSION` (sw.js), `version.json`, and `?v=` in index.html (all scripts and the stylesheet).
3. Open a pull request. Chris merges it from his phone (Claude's sessions can't push to `main`). Merging deploys via Pages.
4. Verify: the Pages run for the merge commit succeeded; live `version.json` shows the new version; key files changed.
5. Tag `vX.Y.Z` on GitHub (Releases › Draft a new release › tag on `main`).
6. Installed apps pick up the update at next launch (or show "A new version is ready" if open).

## Rollback

Revert the release's merge on `main` (GitHub: open the merged pull request › Revert › merge the revert PR).
Merge commits: 1.2.0 `00bb2e7`, 1.2.1 `af9ef0b`, 1.2.2 `ae63d0a`; 1.1.2 is `256c986`.
Data stays compatible both ways (tested). Older versions ignore newer keys; after a rollback below 1.3.0, cover images in
saved sessions may be missing until a playlist is re-read (compact image addresses). The offline helper stays registered
after a rollback to 1.1.x; it is network first, so it serves the older files when online.
Rolling back never restores songs or hearts already removed in Spotify.

## Known limits

- Spotify's Development Mode budget isn't published and is shared by every Development Mode app on the developer account.
- The login token lives in the phone's browser storage (no server). The CSP limits which scripts can run.
- iPhone: full songs need Premium and a tap to start; previews are 30 s and show Spotify's own banner; covers don't load offline.
- Two copies of the app open at once (Safari tab + Home Screen app) share storage; the last one to save a playlist's progress wins.
- Deleting the Home Screen app or clearing Safari data erases on-device data: keep a recent backup.

## Version history

- **1.3.2**: Final review says "Nothing waiting" when empty; otherwise opens the permanent-delete list directly.
- **1.3.1**: visual polish: grouped iOS-style Settings with sticky Done, switch toggles; Activity reorganized (caught-up state,
  Needs attention, Change history feed, Technical details folded); calmer Home, swipe and lists (fewer borders and glows,
  one metadata line); removed the striped band at the bottom of screens.
- **1.3.0**: full backup and restore; storage compaction and self-recovery; deleted-playlist cleanup; clearer offline and
  paused outcomes; Needs a look guidance; 1.1 decisions count as heard; grouped Settings; long-use and stress tests.
- **1.2.2**: previews fixed (CSP blocked Spotify's embed). **1.2.1**: sharp album art.
- **1.2.0**: Miami Nights redesign; safe writes; journal; sound modes; Home/Library/Activity; offline launch; account isolation.
- **1.1.x**: Liked Songs; rate-limit and quota handling; queued playback. **1.0**: swipe, review, safe apply, final review.
