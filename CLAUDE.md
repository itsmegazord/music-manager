# Music Manager: notes for Claude

Read README.md first: it has the architecture, data model, Spotify integration, safety rules, backup format, tests,
release and rollback procedures. This file is the short list of rules that must not be broken.

## Status

Feature-complete personal app. Maintenance only: bug fixes, security, Spotify API compatibility, and genuine usability
problems Chris hits in normal use. Don't propose new features, redesigns, frameworks, build steps, servers or paid services.

## Working rules

- Chris manages everything from his iPhone. Give one-screen, step-by-step instructions; never assume a desktop.
- Never push to `main` (it deploys). Work on a branch, run every test suite, open a pull request; Chris merges.
- Never test destructive flows against Chris's real playlists. Use the fake-Spotify tests, or a disposable playlist made
  of songs already in a keeper (so nothing reaches Free Agents).
- Never exhaust the Spotify quota on purpose. If the app is paused (429 / QUOTA_EXCEEDED), don't probe.
- Never put the Client ID, tokens or account data in the repo, tests, logs or messages.
- Fix the root cause narrowly; add a test that fails before the fix. Fakes must behave like the real Spotify scripts.
- After a release: verify the Pages run for the merge commit and the live `version.json`.

## Safety invariants (see README › Safety rules)

Copy verified before any removal · permanent delete only from Free Agents with its own confirmation · POST never retried
blindly · journal before every change · nothing sent while offline/paused · restore never writes to Spotify ·
never delete playlists or change covers · per-account data isolation.
