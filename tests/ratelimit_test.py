# 1.1.1 rate limit handling, against a fake Spotify. No real account is touched.
# Run: python3 -I tests/ratelimit_test.py <repo dir> <screenshot dir>
import sys, pathlib, time
from urllib.parse import urlparse
from playwright.sync_api import sync_playwright

REPO = pathlib.Path(sys.argv[1])
SHOTS = pathlib.Path(sys.argv[2]); SHOTS.mkdir(exist_ok=True)
BASE = 'https://itsmegazord.github.io/music-manager/'
MODE = {'m': 'ok', 'left': 0}   # ok | long | short (429 'left' times, then ok) | noheader
calls = []

def handle(route):
    path = urlparse(route.request.url).path.replace('/v1', '')
    calls.append(path)
    hdr = {'access-control-allow-origin': '*', 'access-control-expose-headers': 'Retry-After'}
    if MODE['m'] == 'long':
        return route.fulfill(status=429, headers={**hdr, 'Retry-After': '7200'}, body='')
    if MODE['m'] == 'noheader':
        return route.fulfill(status=429, headers={'access-control-allow-origin': '*'}, body='')
    if MODE['m'] == 'short' and MODE['left'] > 0:
        MODE['left'] -= 1
        return route.fulfill(status=429, headers={**hdr, 'Retry-After': '1'}, body='')
    if path == '/me': return route.fulfill(headers=hdr, json={'id': 'chris', 'display_name': 'Chris Moreno'})
    if path == '/me/playlists':
        return route.fulfill(headers=hdr, json={'items': [{'id': 'p1', 'name': 'Ronaldinho', 'owner': {'id': 'chris'},
            'public': False, 'images': [], 'items': {'total': 3}}], 'next': None})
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
    ctx = b.new_context(viewport={'width': 390, 'height': 844}, is_mobile=True, has_touch=True)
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
        return t.includes("Couldn't load") || document.querySelector('#plList .pcard'); }""", timeout=30000)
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
pg.screenshot(path=str(SHOTS / 'ratelimit_long.png'))
pg.reload(); home_text(pg); pg.reload(); home_text(pg)
check(len(calls) == n, f'reloading during the pause sends nothing to Spotify ({len(calls) - n} extra)')
# 3. Pause over: works again
pg.evaluate("localStorage.setItem('mm_rateLimitUntil', String(Date.now() - 1000))")
MODE.update(m='ok'); pg.reload()
check('Ronaldinho' in home_text(pg), 'after the pause passes, playlists load again')
check(not errs, f'no JS errors ({errs})')
b.close()

# 4. Header unreadable: 2 spaced retries, then a 5-minute local pause
MODE.update(m='noheader'); calls.clear()
b, pg, errs = fresh(); pg.goto(BASE)
t0 = time.time(); t = home_text(pg)
check(len(calls) == 3, f'no Retry-After: 3 tries total ({len(calls)})')
check('about 5 minutes' in t, 'no Retry-After: pauses 5 minutes')
pg.reload(); home_text(pg)
check(len(calls) == 3, 'no Retry-After: reload during pause sends nothing')
b.close()

PW.stop()
print('ALL PASS' if ok else 'SOME FAILED'); sys.exit(0 if ok else 1)
