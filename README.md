# Music Manager

Personal swipe-to-clean app for Spotify playlists. Static PWA on GitHub Pages, no server, no build step, no frameworks.
Feature-complete as of 1.2.0. From here on: bug fixes, security, Spotify API compatibility, real usability problems only.

No secrets in this repo: the Spotify Client ID and tokens are entered and stored on-device only.

## Architecture

| File | What it does |
|---|---|
| `index.html` | All screens (views are `<section class="view">`, sheets are `.sheet`), CSP meta |
| `style.css` | Miami Nights design system |
| `app.js` | Login (PKCE), request manager, journal, swipe, playback, review/apply, backup, settings, boot |
| `organize.js` | Merge into Free Agents, filing from a source playlist |
| `hub.js` | Home dashboard, Library, Activity, diagnostics export, tab bar, offline hooks |
| `sw.js`, `sw-register.js` | Offline launch. Network first; stores only the app's own files |
| `version.json` | Update banner. Keep in sync with `APP_VERSION` (app.js) and `VERSION` (sw.js); bump `?v=` in index.html |

On-device data lives in `localStorage` under `mm_*` keys: `token`, `client_id`, `settings`, `session_<pid>`, `del_queue`,
`tstate` (placed + heard), `removed_log`, `journal`, `diag`, `contents_cache` (snapshot-keyed), `track_meta`, `owned`, `me`,
`account_first`, `rateLimitUntil`. Entries are tagged with the Spotify user; untagged (pre-1.2.0) data belongs to `account_first`.

## Safety rules

- A song leaves a playlist only after its copy is confirmed by re-reading Spotify. Permanent delete (Free Agents only) has its own confirmation.
- POST is never retried blindly. A lost answer stops adding; the playlist is re-read; only what's there counts.
- Writes to a playlist invalidate its cached contents. Checks before removals use fresh snapshot ids.
- Every confirmed change is journaled before it starts. Runs cut off show in Activity → Finish safely (re-reads first).
- During a Spotify pause (429 / `QUOTA_EXCEEDED`) nothing is sent until it ends, across reloads and app copies.
- Reload for an update is refused while a change is running.
- Playlists are never deleted, covers never changed, audio never stored. Liked Songs are copy-only except the confirmed unlike in final delete.
- Never test destructive flows on real keepers or Free Agents. Use disposable playlists and the fake-Spotify tests.

## Design system (Miami Nights)

Midnight `#090B19`, surfaces `#15132D`/`#1E1B3D`, text `#F5F3FF`, secondary `#A9A4C7`.
Signature gradient blue `#3B82F6` → purple `#8B5CF6` → pink `#F43F9E` (buttons use darker `--grad-btn` for white-text contrast).
Cyan = keep, coral/pink = remove, purple = selection/navigation, blue = playback/info, amber = warnings.
Album art is shown whole (`contain`) over its own blur. Tap targets ≥ 44 pt. Reduced motion respected.

## Tests

All tests use a fake Spotify; none touch a real account. Run from the repo root:

```
for t in release features liked ratelimit playback v12 offline; do python3 -I tests/${t}_test.py . /tmp/shots; done
mkdir -p /tmp/old && for f in index.html app.js organize.js style.css manifest.json version.json icon-180.png icon-192.png icon-512.png; do git show v1.1.2:$f > /tmp/old/$f; done
python3 -I tests/rollback_test.py . /tmp/old /tmp/shots

python3 -I tests/update_test.py . /tmp/old
```

1.2.0 baseline: 249 checks pass (release 44, features 52, liked 16, ratelimit 21, playback 14, v12 78, offline 6, rollback 10, update 8).
`rollback_test.py` and `update_test.py` take a folder with the previous release's files (extracted from git as above).

## Releasing

1. Work on a branch; run every suite; check screenshots.
2. Bump the three version numbers and `?v=` query.
3. Merge into `main` (that deploys via GitHub Pages) and tag `vX.Y.Z`.
4. Installed apps see "A new version is ready" on next open → Reload.

## Rollback

Tags: `v1.1.2` (256c986), `v1.2.0`. To go back, revert the release on `main` (GitHub web: open the merge/commit → Revert) or ask Claude to push the previous tag's files.
Data stays compatible both ways (tested in `rollback_test.py`). Older versions ignore 1.2.0's new keys and delete nothing.
After rolling back to 1.1.2, the 1.2.0 offline helper stays registered on the phone; it is network-first so it serves 1.1.2's files when online. Erase or "Clear website data" removes it if ever needed.
Rolling back never restores songs or hearts already removed in Spotify.

## Backup and recovery

Settings › Save a backup writes a JSON file (to Files via the share sheet) with every playlist you own: id, name, description, visibility, and every song's Spotify link, name, artist and date added. It contains no login, token or app ID. It does not include Liked Songs, keeper choices or swipe progress.
It's a complete record, not a one-tap restore: the app has no Restore button. To rebuild from it on iPhone, ask Claude/ChatGPT to turn it into one CSV per playlist (title, artist) and import with a web transfer tool such as Tune My Music (matches by title/artist and creates new playlists), or have a script run by OpenClaw add the exact song links back with the Spotify API.
Recently deleted (on this phone) lists deleted songs with the playlist they were rejected from and whether they were liked; Put back returns a song to Free Agents (and Liked Songs), verified.

## Maintenance notes (recorded at the 1.2.0 closeout)

- **The backup is a playlist-contents backup, not a full app-state backup.** It covers owned playlists and their songs only. Settings, keeper selections, review progress, pending decisions, listening history and Recently deleted live only in this phone's storage.
- **Possible future improvement (not started, optional):** a portable export/import of app settings, keeper selections, review progress and pending decisions, kept within Spotify's Developer Policy (own data only, no tokens). Only if a real need appears.
- **SDK skip quota use is unverified.** Whether the Web Playback SDK's `nextTrack` counts toward the Development Mode budget is unknown. Observe it during normal use (Activity › Spotify usage, and whether pauses appear after long Full-songs sessions). Never exhaust the quota on purpose to test it.
- **Physical write testing uses a disposable playlist, never real keepers.** The procedure below keeps test songs out of the real Free Agents permanently.

### Safe write test and cleanup

1. In Spotify, create a private playlist **MM Test Keeper** with 2 songs that are already in one of your real keepers (so nothing new ever reaches Free Agents).
2. In the app: Organize › Merge plan › **Keep instead** on MM Test Keeper (makes it a keeper for the test). Don't run a merge.
3. Open MM Test Keeper, swipe one song left, Review › Apply. Because the song is already in another keeper, it is just taken out of the test playlist; nothing is copied into Free Agents. Check Spotify: the test playlist has 1 song, the song is still in its real keeper, Free Agents is unchanged.
4. Cleanup: Organize › Merge plan › **Merge instead** on MM Test Keeper (back to not kept), then delete the playlist in the Spotify app. Its app session is ignored once the playlist is gone.
5. Optional Free Agents path test only if needed: use a song not in any keeper, then in Free Agents swipe it left and delete it permanently in final review (it was never in Free Agents before the test, so Free Agents ends exactly as it started).

## Known limits

- Spotify's Development Mode budget isn't published and is shared by every Dev Mode app on the developer account. The app can't see what's left or when it resets.
- The login token lives in the phone's browser storage (no server). The CSP limits which scripts can run.
- iPhone: full songs need Premium and a tap to start; previews come from Spotify's embed (30 s). Whether player skips count toward the budget is unverified.
- Deleting the Home Screen app or clearing Safari data erases on-device progress. Settings › Erase everything removes it on purpose.
