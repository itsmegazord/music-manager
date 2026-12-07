# 1.1.1/1.1.2 rate limit + usage budget handling, against a fake Spotify. No real account is touched.
# Run: python3 -I tests/ratelimit_test.py <repo dir> <screenshot dir>
import sys, pathlib, time
from urllib.parse import urlparse
from playwright.sync_api import sync_playwright

REPO = pathlib.Path(sys.argv[1])
SHOTS = pathlib.Path(sys.argv[2]); SHOTS.mkdir(exist_ok=True)
BASE = 'https://itsmegazord.github.io/music-manager/'
MODE = {'m': 'ok', 'left': 0, 'snap': 's1'}   # ok | long | short (429 'left' times, then ok) | noheader | quota
calls = []

def handle(route):
    path = urlparse(route.request.url).path.replace('/v1', '')
    calls.append(path)
    hdr = {'access-control-allow-origin': '*', 'access-control-expose-headers': 'Retry-After'}
    if MODE['m'] == 'long':
        return route.fulfill(status=429, headers={**hdr, 'Retry-After': '7200'}, body='')
    if MODE['m'] == 'noheader':
        return route.fulfill(status=429, headers={'access-control-allow-origin': '*'}, body='')
    if MODE['m'] == 'quota':
        return route.fulfill(status=429, headers={'access-control-allow-origin': '*'},
            json={'error': {'status': 429, 'message': 'Too many requests', 'reason': 'QUOTA_EXCEEDED'}})
    if MODE['m'] == 'short' and MODE['left'] > 0:
        MODE['left'] -= 1
        return route.fulfill(status=429, headers={**hdr, 'Retry-After': '1'}, body='')
    if path == '/me': return route.fulfill(headers=hdr, json={'id': 'chris', 'display_name': 'Chris Moreno'})
    if path == '/me/playlists':
        return route.fulfill(headers=hdr, json={'items': [
            {'id': 'p1', 'name': 'Ronaldinho', 'owner': {'id': 'chris'}, 'public': False, 'images': [], 'items': {'total': 1}, 'snapshot_id': MODE['snap']},
            {'id': 'p2', 'name': 'Yaya Touré', 'owner': {'id': 'chris'}, 'public': False, 'images': [], 'items': {'total': 1}, 'snapshot_id': 'k1'}], 'next': None})
    if path in ('/playlists/p1/items', '/playlists/p2/items'):
        return route.fulfill(headers=hdr, json={'items': [{'item': {'type': 'track', 'id': 'A', 'uri': 'spotify:track:A', 'name': 'Song A',
            'artists': [{'id': 'a', 'name': 'Artist'}], 'album': {'name': 'Alb', 'images': [], 'release_date': '2010'},
            'duration_ms': 200000, 'is_playable': True}, 'is_local': False, 'added_at': '2024-01-01T00:00:00Z'}], 'next': None})
    return route.fulfill(status=404, headers=hdr, json={'error': {'message': 'nf'}})

def serve(route):
    p = urlparse(route.request.url).path.replace('/music-manager/', '') or 'index.html'
    f = REPO / p
    if not f.exists(): return route.fulfill(status=404, body='')
    ct = {'.js': 'text/javascript', '.css': 'text/css', '.html': 'text/html', '.json': 'application/json', '.png': 'image/png'}.get(f.suffix, 'text/plain')
    route.fulfill(body=f.read_bytes(), headers={'content-type': ct + '; charset=utf-8'})

ok = True
def check(cond, msg):
    global ok
    print(('PASS ' if cond else 'FAIL ') + msg); ok = ok and bool(cond)

PW = sync_playwright().start()
def fresh():
    b = PW.chromium.launch()
    ctx = b.new_context(service_workers='block', bypass_csp=True, viewport={'width': 390, 'height': 844}, is_mobile=True, has_touch=True)
    ctx.route('https://itsmegazord.github.io/**', serve)
    ctx.route('https://api.spotify.com/**', handle)
    ctx.route('https://accounts.spotify.com/**', lambda r: r.abort())
    ctx.route('https://sdk.scdn.co/**', lambda r: r.abort())
    ctx.add_init_script("""if (!localStorage.getItem('mm_token')) {
        localStorage.setItem('mm_token', JSON.stringify({access:'x',refresh:'y',expires:Date.now()+3600e3,
          scope:'playlist-read-private user-library-read user-library-modify'}));
        localStorage.setItem('mm_client_id', '"cid"'); localStorage.setItem('mm_kept_confirmed', 'true'); }""")
    pg = ctx.new_page(); errs = []
    pg.on('pageerror', lambda e: errs.append(str(e)))
    return b, pg, errs

def home_text(pg):
    pg.wait_for_function("""() => { const t = document.querySelector('#plList')?.innerText || '';
        return t.includes("Couldn't load") || document.querySelector('#plList .pcard') || document.querySelector('#plList .emptystate'); }""", timeout=30000)
    return pg.inner_text('#plList')

# 1. Short wait: retried quietly, loads normally
MODE.update(m='short', left=1); calls.clear()
b, pg, errs = fresh(); pg.goto(BASE)
t = home_text(pg)
check('Ronaldinho' in t, 'short Retry-After: retried and playlists load')
b.close()

# 2. Long wait: stops, shows the wait, and reloading sends nothing to Spotify
MODE.update(m='long'); calls.clear()
b, pg, errs = fresh(); pg.goto(BASE)
t = home_text(pg)
check('pause for about 2 hours' in t, f'long Retry-After: shows how long to wait ({t.strip()[:120]})')
n = len(calls)
check(n == 1, f'long Retry-After: no retries hammering Spotify ({n} call)')
pg.reload(); home_text(pg); pg.reload(); home_text(pg)
check(len(calls) == n, f'reloading during the pause sends nothing to Spotify ({len(calls) - n} extra)')
# 3. Pause over: works again, strikes reset
pg.evaluate("localStorage.setItem('mm_rateLimitUntil', String(Date.now() - 1000))")
MODE.update(m='ok'); pg.reload()
check('Ronaldinho' in home_text(pg), 'after the pause passes, playlists load again')
check(pg.evaluate("localStorage.getItem('mm_rlStrikes')") is None, 'a normal answer resets the strike count')
check(not errs, f'no JS errors ({errs})')
b.close()

# 4. Header unreadable: no retries, 5-minute pause, then 15 minutes if still blocked
MODE.update(m='noheader'); calls.clear()
b, pg, errs = fresh(); pg.goto(BASE)
t = home_text(pg)
check(len(calls) == 1, f'no Retry-After: no blind retries ({len(calls)} call)')
check('about 5 minutes' in t, 'no Retry-After: first pause is 5 minutes')
pg.reload(); home_text(pg)
check(len(calls) == 1, 'no Retry-After: reload during pause sends nothing')
pg.evaluate("localStorage.setItem('mm_rateLimitUntil', String(Date.now() - 1000))"); pg.reload()
t = home_text(pg)
check(len(calls) == 2 and 'about 15 minutes' in t, f'still blocked after the pause: one check, then 15 minutes ({len(calls)} calls; {t.strip()[:90]})')
b.close()

# 5. Usage budget (QUOTA_EXCEEDED): one call, no retries, 30-minute pause, clear wording
MODE.update(m='quota'); calls.clear()
b, pg, errs = fresh(); pg.goto(BASE)
t = home_text(pg)
check(len(calls) == 1, f'quota: exactly one call ({len(calls)})')
check('usage limit' in t and 'about 30 minutes' in t, f'quota: says usage limit, 30 minutes ({t.strip()[:120]})')
pg.screenshot(path=str(SHOTS / 'ratelimit_quota.png'))
b.close()

# 6. Saved playlists still shown during a pause; keeper contents and unchanged playlists aren't re-read
MODE.update(m='ok', snap='s1'); calls.clear()
b, pg, errs = fresh(); pg.goto(BASE); home_text(pg)
pg.click('.pcard[data-id="p1"]')
pg.wait_for_function("() => document.querySelector('#stack .card') || document.querySelector('#stack')?.innerText.includes('Song A')", timeout=30000)
pg.wait_for_timeout(1500)
c1 = {k: calls.count(k) for k in ('/playlists/p1/items', '/playlists/p2/items')}
check(c1 == {'/playlists/p1/items': 1, '/playlists/p2/items': 1}, f'first open reads the playlist and the keeper once ({c1})')
calls.clear(); pg.reload(); home_text(pg)
pg.click('.pcard[data-id="p1"]'); pg.wait_for_timeout(2000)
c2 = [c for c in calls if c.startswith('/playlists/')]
check(c2 == [], f'reopening after a restart with nothing changed reads no playlists ({c2})')
check('/me' not in calls, 'who-you-are is remembered, not re-asked every open')
calls.clear(); MODE['snap'] = 's2'; pg.reload(); home_text(pg)
pg.click('.pcard[data-id="p1"]'); pg.wait_for_timeout(2000)
check(calls.count('/playlists/p1/items') == 1 and calls.count('/playlists/p2/items') == 0, f'only the changed playlist is re-read ({calls})')
MODE.update(m='quota'); pg.evaluate("localStorage.removeItem('mm_rateLimitUntil')"); pg.reload()
t = home_text(pg)
check('usage limit' in t and pg.query_selector('.pcard[data-id="p1"]') is not None, 'during a pause the saved playlists are still shown')
pg.screenshot(path=str(SHOTS / 'ratelimit_cached_home.png'))
n = len(calls); pg.click('.pcard[data-id="p1"]'); pg.wait_for_timeout(2000)
check(len(calls) == n, 'opening a saved playlist during the pause sends nothing to Spotify')
check(pg.query_selector('#stack .card') is not None, 'saved songs are swipeable during the pause')
check(not errs, f'no JS errors ({errs})')
b.close()

PW.stop()
print('ALL PASS' if ok else 'SOME FAILED'); sys.exit(0 if ok else 1)
