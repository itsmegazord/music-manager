# Previews with the Content-Security-Policy ENFORCED, using a fake Spotify embed that loads like the real one:
# a loader at open.spotify.com inserts a second script from embed-cdn.spotifycdn.com that runs its code through eval.
# (1.2.0/1.2.1 blocked eval, so on a real iPhone the preview player never started and nothing said why.)
# Run: python3 -I tests/preview_csp_test.py <repo dir> <screenshot dir>
import sys, pathlib
from urllib.parse import urlparse
from playwright.sync_api import sync_playwright

REPO = pathlib.Path(sys.argv[1]); SHOTS = pathlib.Path(sys.argv[2]); SHOTS.mkdir(exist_ok=True)
BASE = 'https://itsmegazord.github.io/music-manager/'
MODE = {'ready': True}

LOADER = "(function(){var a=document.createElement('script');a.src='https://embed-cdn.spotifycdn.com/_next/static/iframe_api.test.js';var b=document.getElementsByTagName('script')[0];b.parentNode.insertBefore(a,b);})();"
INNER_EVAL = r"""eval("window.__embed = []; setTimeout(function(){ window.onSpotifyIframeApiReady({ createController: function(el, o, cb) { window.__embed.push('create ' + o.uri); var f = document.createElement('iframe'); el.appendChild(f); cb({ loadUri: function(u){ window.__embed.push('load ' + u); }, play: function(){ window.__embed.push('play'); }, pause: function(){}, togglePlay: function(){ window.__embed.push('toggle'); }, seek: function(){}, addListener: function(){} }); } }); }, 0);");"""
INNER_NEVER = "window.__embed = ['loaded but never ready'];"

def T(i): return {'item': {'type': 'track', 'id': i, 'uri': f'spotify:track:{i}', 'name': 'Song ' + i, 'artists': [{'id': 'a', 'name': 'Artist'}],
    'album': {'name': 'A', 'images': [], 'release_date': '2010'}, 'duration_ms': 200000, 'is_playable': True}, 'is_local': False, 'added_at': '2024-01-01T00:00:00Z'}
calls = []
def sp(route):
    p = urlparse(route.request.url).path.replace('/v1', ''); h = {'access-control-allow-origin': '*'}; calls.append(p)
    if p == '/me': return route.fulfill(headers=h, json={'id': 'chris', 'display_name': 'Chris'})
    if p == '/me/playlists': return route.fulfill(headers=h, json={'items': [{'id': 'p1', 'name': 'Ronaldinho', 'owner': {'id': 'chris'}, 'images': [], 'items': {'total': 2}, 'snapshot_id': 's'}], 'next': None})
    if p == '/playlists/p1/items': return route.fulfill(headers=h, json={'items': [T('A'), T('B')], 'next': None})
    return route.fulfill(status=404, headers=h, json={})
def serve(route):
    p = urlparse(route.request.url).path.replace('/music-manager/', '') or 'index.html'
    f = REPO / p
    if not f.exists(): return route.fulfill(status=404, body='')
    ct = {'.js': 'text/javascript', '.css': 'text/css', '.html': 'text/html', '.json': 'application/json', '.png': 'image/png'}.get(f.suffix, 'text/plain')
    route.fulfill(body=f.read_bytes(), headers={'content-type': ct + '; charset=utf-8'})

ok = True
def check(c, m):
    global ok; print(('PASS ' if c else 'FAIL ') + m); ok = ok and bool(c)

with sync_playwright() as pw:
    def run(ready):
        b = pw.chromium.launch()
        ctx = b.new_context(service_workers='block', viewport={'width': 390, 'height': 844}, is_mobile=True, has_touch=True)   # CSP enforced
        ctx.route('https://itsmegazord.github.io/**', serve); ctx.route('https://api.spotify.com/**', sp)
        ctx.route('https://sdk.scdn.co/**', lambda r: r.abort())
        ctx.route('https://open.spotify.com/embed/iframe-api/**', lambda r: r.fulfill(body=LOADER, headers={'content-type': 'text/javascript'}))
        ctx.route('https://embed-cdn.spotifycdn.com/**', lambda r: r.fulfill(body=INNER_EVAL if ready else INNER_NEVER, headers={'content-type': 'text/javascript'}))
        ctx.add_init_script("""if (!localStorage.getItem('mm_token')) { localStorage.setItem('mm_token', JSON.stringify({access:'x',refresh:'y',expires:Date.now()+3600e3,scope:''}));
          localStorage.setItem('mm_client_id','"c"'); localStorage.setItem('mm_settings', JSON.stringify({sound:'preview', autoplay:true, start:0.33, goal:20})); }
          window.__csp = []; document.addEventListener('securitypolicyviolation', e => window.__csp.push(e.violatedDirective + ' ' + e.blockedURI));""")
        pg = ctx.new_page(); errs = []; pg.on('pageerror', lambda e: errs.append(str(e)))
        pg.goto(BASE); pg.wait_for_selector('.pcard', timeout=30000); pg.click('.pcard'); pg.wait_for_selector('#stack .card.top', timeout=30000)
        calls.clear(); pg.click('#btnPlay')
        return b, pg, errs
    b, pg, errs = run(True)
    pg.wait_for_timeout(1500)
    e = pg.evaluate('window.__embed || []')
    check(any(x.startswith('create spotify:track:') for x in e) and 'play' in e, f'with the policy enforced, tapping ▶ starts Spotify\'s preview player ({e})')
    check(not pg.is_hidden('#previewBox'), 'the preview player is shown')
    check(pg.evaluate('window.__csp') == [], f'no policy violations ({pg.evaluate("window.__csp")})')
    pg.click('#btnKeep'); pg.wait_for_timeout(800)
    e = pg.evaluate('window.__embed')
    check(any(x.startswith('load spotify:track:B') for x in e), 'swiping loads the next song\'s preview')
    check(not any('/me/player' in c for c in calls), f'previews make no Spotify Web API playback calls ({calls})')
    pg.screenshot(path=str(SHOTS / 'preview_csp.png'))
    check(not errs, f'no JS errors ({errs})')
    b.close()
    # Spotify's player never becomes ready: the app says so within ~10 s and removes the empty space
    b, pg, errs = run(False)
    pg.wait_for_function("() => document.getElementById('ptime').innerText.includes(\"didn't load\")", timeout=15000)
    check(True, "if Spotify's preview player never starts, the app says so")
    check(pg.is_hidden('#previewBox'), 'and the empty preview space is removed')
    check('Spotify ↗' in pg.inner_text('#ptime'), 'and it points to Open in Spotify')
    b.close()
print('ALL PASS' if ok else 'SOME FAILED'); sys.exit(0 if ok else 1)
