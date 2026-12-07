# Music Manager

Personal swipe-to-clean app for Spotify playlists. Static PWA on GitHub Pages, no server, no build step.

No secrets in this repo: the Spotify Client ID and tokens are entered and stored on-device only.

## Files

| File | What it does |
|---|---|
| `index.html`, `style.css` | Screens and the Miami Nights design |
| `app.js` | Login (PKCE), Spotify request manager, swipe, playback, review and apply, backup |
| `organize.js` | Merge into Free Agents and filing |
| `hub.js` | Home dashboard, Library, Activity, diagnostics, tab bar |
| `sw.js`, `sw-register.js` | Offline launch (network first, only the app's own files) |
| `version.json` | Update banner; keep in sync with `APP_VERSION` in `app.js` and `VERSION` in `sw.js` |

## Safety rules the code follows

- A song leaves a playlist only after its copy is confirmed by re-reading Spotify.
- Adds (POST) are never retried blindly. A lost answer stops adding and the playlist is re-read.
- Every confirmed change is written to an on-device journal first; cut-off runs show in Activity.
- During a Spotify pause (429 / `QUOTA_EXCEEDED`) nothing is sent until the pause ends.
- Playlists are never deleted and covers are never changed.

## Tests

All tests use a fake Spotify. None touch a real account.

```
for t in release features liked ratelimit playback v12 offline; do python3 -I tests/${t}_test.py . /tmp/shots; done
```

## Rollback

Each release is a commit on `main`; GitHub Pages serves `main`.
To go back, revert the release commit on `main` (GitHub web: open the commit, "Revert") or ask Claude to push the previous commit.
Rollback targets: 1.1.2 `256c986`, 1.1.1 `7d12112`, 1.1.0 `65722d7`, 1.0.1 `c31601a`.
On-device data from 1.2.0 stays compatible with 1.1.2 (new keys are ignored by older versions).
Rolling back never restores songs or hearts already removed in Spotify.

## Known limits

- Spotify Development Mode has a usage budget it doesn't publish. It's shared by every Development Mode app on the same developer account. The app can't see what's left or when it resets.
- The login token lives in this phone's browser storage (no server to hold it). The Content-Security-Policy limits which scripts can run.
- iPhone: full songs need Spotify Premium and a tap to start. Previews come from Spotify's embed (30 seconds).
- Deleting the Home Screen app or clearing Safari data erases on-device progress. Use Settings › Save a backup.
