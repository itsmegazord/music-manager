# 1.2.0 offline launch: after one visit, the app opens with no connection and shows saved playlists.
# Run: python3 -I tests/offline_test.py <repo dir> <screenshot dir>
import sys, pathlib
from urllib.parse import urlparse
from playwright.sync_api import sync_playwright
REPO = pathlib.Path(sys.argv[1]); SHOTS = pathlib.Path(sys.argv[2]); SHOTS.mkdir(exist_ok=True)
BASE = 'https://itsmegazord.github.io/music-manager/'
def serve(route):
    p = urlparse(route.request.url).path.replace('/music-manager/', '') or 'index.html'
    f = REPO / p
    if not f.exists(): return route.fulfill(status=404, body='')
    ct = {'.js': 'text/javascript', '.css': 'text/css', '.html': 'text/html', '.json': 'application/json', '.png': 'image/png'}.get(f.suffix, 'text/plain')
    route.fulfill(body=f.read_bytes(), headers={'content-type': ct + '; charset=utf-8'})
def spotify(route):
    p = urlparse(route.request.url).path.replace('/v1', ''); h = {'access-control-allow-origin': '*'}
    if p == '/me': return route.fulfill(headers=h, json={'id': 'chris', 'display_name': 'Chris'})
    if p == '/me/playlists': return route.fulfill(headers=h, json={'items': [{'id': 'p1', 'name': 'Ronaldinho', 'owner': {'id': 'chris'}, 'images': [], 'items': {'total': 0}, 'snapshot_id': 's'}], 'next': None})
    return route.fulfill(status=404, headers=h, json={})
ok = True
def check(c, m):
    global ok; print(('PASS ' if c else 'FAIL ') + m); ok = ok and bool(c)
with sync_playwright() as pw:
    b = pw.chromium.launch()
    ctx = b.new_context(bypass_csp=True, viewport={'width': 390, 'height': 844}, is_mobile=True, has_touch=True)
    ctx.route('https://itsmegazord.github.io/**', serve); ctx.route('https://api.spotify.com/**', spotify)
    ctx.add_init_script("""if (!localStorage.getItem('mm_token')) { localStorage.setItem('mm_token', JSON.stringify({access:'x',refresh:'y',expires:Date.now()+3600e3,scope:''}));
      localStorage.setItem('mm_client_id','"cid"'); }""")
    pg = ctx.new_page(); errs = []; pg.on('pageerror', lambda e: errs.append(str(e)))
    pg.goto(BASE); pg.wait_for_selector('.pcard', timeout=30000)
    pg.wait_for_function('navigator.serviceWorker.ready.then(() => true)', timeout=15000)
    pg.reload(); pg.wait_for_selector('.pcard', timeout=30000)
    check(pg.evaluate('!!navigator.serviceWorker.controller'), 'the offline helper is installed after the first visit')
    keys = pg.evaluate("caches.keys().then(ns => Promise.all(ns.map(n => caches.open(n).then(c => c.keys()).then(r => r.map(x => n + ' ' + new URL(x.url).pathname))))).then(a => a.flat())")
    print('cached:', keys)
    check(keys and all(k.startswith('mm-shell-') and '/music-manager/' in k for k in keys), 'only the app\'s own files are stored offline')
    check(not any(x in ' '.join(keys) for x in ('spotify', 'token', 'version.json', '/v1/')), 'no Spotify responses, tokens or update checks are stored')
    ctx.set_offline(True)
    try: pg.reload(); pg.wait_for_selector('.pcard', timeout=20000); loaded = True
    except Exception as e: loaded = False; print(e)
    check(loaded, 'with no connection the app still opens')
    check(loaded and 'offline' in pg.inner_text('#plList').lower(), 'and says it is offline while showing saved playlists')
    pg.screenshot(path=str(SHOTS / 'offline_home.png'))
    check(not errs, f'no JS errors ({errs})')
    b.close()
print('ALL PASS' if ok else 'SOME FAILED'); sys.exit(0 if ok else 1)
