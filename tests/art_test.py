# Album art on the swipe card is the sharp cover (only the glow behind it is blurred). Uses a real test image.
# Run: python3 -I tests/art_test.py <repo dir> <screenshot dir>
import sys, pathlib, re
from urllib.parse import urlparse
from playwright.sync_api import sync_playwright
REPO = pathlib.Path(sys.argv[1]); SHOTS = pathlib.Path(sys.argv[2]); SHOTS.mkdir(exist_ok=True)
ART = (REPO / 'tests' / 'sharp_art.png').read_bytes()
def serve(route):
    p = urlparse(route.request.url).path.replace('/music-manager/', '') or 'index.html'
    f = REPO / p
    if not f.exists(): return route.fulfill(status=404, body='')
    ct = {'.js': 'text/javascript', '.css': 'text/css', '.html': 'text/html', '.json': 'application/json', '.png': 'image/png'}.get(f.suffix, 'text/plain')
    route.fulfill(body=f.read_bytes(), headers={'content-type': ct})
def T(i): return {'item': {'type': 'track', 'id': i, 'uri': f'spotify:track:{i}', 'name': 'Song ' + i, 'artists': [{'id': 'a', 'name': 'Artist'}],
    'album': {'name': 'A', 'images': [{'url': 'https://i.scdn.co/image/x.png', 'width': 640, 'height': 640}], 'release_date': '2010'}, 'duration_ms': 200000, 'is_playable': True}, 'is_local': False, 'added_at': '2024-01-01T00:00:00Z'}
def sp(route):
    p = urlparse(route.request.url).path.replace('/v1', ''); h = {'access-control-allow-origin': '*'}
    if p == '/me': return route.fulfill(headers=h, json={'id': 'chris', 'display_name': 'Chris'})
    if p == '/me/playlists': return route.fulfill(headers=h, json={'items': [{'id': 'p1', 'name': 'Ronaldinho', 'owner': {'id': 'chris'}, 'images': [], 'items': {'total': 2}, 'snapshot_id': 's'}], 'next': None})
    if p == '/playlists/p1/items': return route.fulfill(headers=h, json={'items': [T('A'), T('B')], 'next': None})
    return route.fulfill(status=404, headers=h, json={})
with sync_playwright() as pw:
    b = pw.chromium.launch(); ctx = b.new_context(service_workers='block', bypass_csp=True, viewport={'width': 390, 'height': 844}, device_scale_factor=2)
    ctx.route('https://itsmegazord.github.io/**', serve); ctx.route('https://api.spotify.com/**', sp)
    ctx.route('https://i.scdn.co/**', lambda r: r.fulfill(body=ART, headers={'content-type': 'image/png'}))
    ctx.route('https://sdk.scdn.co/**', lambda r: r.abort())
    ctx.add_init_script("if(!localStorage.getItem('mm_token')){localStorage.setItem('mm_token',JSON.stringify({access:'x',refresh:'y',expires:Date.now()+3600e3,scope:''}));localStorage.setItem('mm_client_id','\"c\"');}")
    pg = ctx.new_page(); pg.goto('https://itsmegazord.github.io/music-manager/')
    pg.wait_for_selector('.pcard'); pg.click('.pcard'); pg.wait_for_selector('#stack .card.top'); pg.wait_for_timeout(1200)
    pg.locator('#stack .card.top .art').screenshot(path=str(SHOTS / 'art_sharp.png'))
    st = pg.evaluate("""() => { const a = document.querySelector('#stack .card.top .art'); const f = getComputedStyle(a, '::after'), g = getComputedStyle(a, '::before');
      return [f.filter, f.backgroundImage.includes('sharp') || f.backgroundImage.includes('url('), g.filter.includes('blur'), +f.zIndex > +g.zIndex]; }""")
    ok = st[0] == 'none' and st[1] and st[2] and st[3]
    print(('PASS ' if ok else 'FAIL ') + f'cover layer is sharp and above the blurred glow ({st})')
    b.close()
print('ALL PASS' if ok else 'SOME FAILED'); sys.exit(0 if ok else 1)
