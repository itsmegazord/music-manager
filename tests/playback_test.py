# 1.1.2 playback: one queued play call per batch, player skips on swipe, 30-second previews during a pause.
# Uses a fake Spotify, a fake Web Playback SDK and a fake embed player. No real account is touched.
# Run: python3 -I tests/playback_test.py <repo dir> <screenshot dir>
import sys, pathlib, json
from urllib.parse import urlparse
from playwright.sync_api import sync_playwright

REPO = pathlib.Path(sys.argv[1]); SHOTS = pathlib.Path(sys.argv[2]); SHOTS.mkdir(exist_ok=True)
BASE = 'https://itsmegazord.github.io/music-manager/'
calls = []
def T(id): return {'item': {'type': 'track', 'id': id, 'uri': f'spotify:track:{id}', 'name': 'Song ' + id,
    'artists': [{'id': 'a' + id, 'name': 'Artist ' + id}], 'album': {'name': 'Alb', 'images': [], 'release_date': '2010'},
    'duration_ms': 200000, 'is_playable': True}, 'is_local': False, 'added_at': '2024-01-01T00:00:00Z'}

def handle(route):
    req = route.request; path = urlparse(req.url).path.replace('/v1', '')
    calls.append(req.method + ' ' + path)
    h = {'access-control-allow-origin': '*'}
    if path == '/me': return route.fulfill(headers=h, json={'id': 'chris', 'display_name': 'Chris'})
    if path == '/me/playlists':
        return route.fulfill(headers=h, json={'items': [{'id': 'p1', 'name': 'Ronaldinho', 'owner': {'id': 'chris'}, 'images': [],
            'items': {'total': 3}, 'snapshot_id': 's1'}], 'next': None})
    if path == '/playlists/p1/items': return route.fulfill(headers=h, json={'items': [T('A'), T('B'), T('C')], 'next': None})
    if path == '/me/player/play': return route.fulfill(status=204, headers=h, body='')
    return route.fulfill(status=404, headers=h, json={'error': {'message': 'nf'}})

def serve(route):
    p = urlparse(route.request.url).path.replace('/music-manager/', '') or 'index.html'
    f = REPO / p
    if not f.exists(): return route.fulfill(status=404, body='')
    ct = {'.js': 'text/javascript', '.css': 'text/css', '.html': 'text/html', '.json': 'application/json', '.png': 'image/png'}.get(f.suffix, 'text/plain')
    route.fulfill(body=f.read_bytes(), headers={'content-type': ct + '; charset=utf-8'})

FAKE_SDK = r"""
window.__nexts = 0;
class Player { constructor(o){ this.l = {}; } addListener(e, f){ this.l[e] = f; }
  emit(){ this.l.player_state_changed && this.l.player_state_changed(this._st()); }
  _st(){ const q = window.__q || []; if (!q.length) return null; const i = window.__i || 0;
    return { paused: !!window.__paused, position: 1000, duration: 200000,
      track_window: { current_track: { uri: q[i] }, next_tracks: q.slice(i + 1).map(u => ({ uri: u })) } }; }
  connect(){ setTimeout(() => this.l.ready && this.l.ready({ device_id: 'dev' }), 50); return Promise.resolve(true); }
  disconnect(){} activateElement(){ return Promise.resolve(); }
  getCurrentState(){ return Promise.resolve(this._st()); }
  nextTrack(){ window.__nexts++; window.__i = (window.__i || 0) + 1; window.__paused = false; setTimeout(() => this.emit(), 10); return Promise.resolve(); }
  seek(){ return Promise.resolve(); } pause(){ window.__paused = true; setTimeout(() => this.emit(), 10); return Promise.resolve(); }
  resume(){ window.__paused = false; setTimeout(() => this.emit(), 10); return Promise.resolve(); } }
window.Spotify = { Player };
setTimeout(() => window.onSpotifyWebPlaybackSDKReady && window.onSpotifyWebPlaybackSDKReady(), 0);
"""
FAKE_EMBED = r"""
window.__embed = [];
setTimeout(() => window.onSpotifyIframeApiReady({ createController(el, o, cb) {
  window.__embed.push('create ' + o.uri); const f = document.createElement('iframe'); el.appendChild(f);
  cb({ loadUri(u){ window.__embed.push('load ' + u); }, play(){ window.__embed.push('play'); }, pause(){},
       togglePlay(){ window.__embed.push('toggle'); }, seek(){}, addListener(){} }); } }), 0);
"""
INIT = """if (!localStorage.getItem('mm_token')) {
  localStorage.setItem('mm_token', JSON.stringify({access:'x',refresh:'y',expires:Date.now()+3600e3,scope:'user-library-read user-library-modify'}));
  localStorage.setItem('mm_client_id', '"cid"'); localStorage.setItem('mm_kept_confirmed', 'true'); }
const of = window.fetch; window.fetch = function(u, o) {
  if (String(u).includes('/me/player/play')) { const b = JSON.parse(o.body); window.__q = b.uris; window.__i = 0; window.__paused = false;
    window.__plays = (window.__plays || 0) + 1; setTimeout(() => window.__sp && window.__sp.emit(), 20); }
  return of.apply(this, arguments); };"""

ok = True
def check(c, m):
    global ok; print(('PASS ' if c else 'FAIL ') + m); ok = ok and bool(c)

PW = sync_playwright().start()
b = PW.chromium.launch()
ctx = b.new_context(service_workers='block', bypass_csp=True, viewport={'width': 390, 'height': 844}, is_mobile=True, has_touch=True)
ctx.route('https://itsmegazord.github.io/**', serve)
ctx.route('https://api.spotify.com/**', handle)
ctx.route('https://accounts.spotify.com/**', lambda r: r.abort())
ctx.route('https://sdk.scdn.co/**', lambda r: r.fulfill(body=FAKE_SDK, headers={'content-type': 'text/javascript'}))
ctx.route('https://open.spotify.com/embed/iframe-api/**', lambda r: r.fulfill(body=FAKE_EMBED, headers={'content-type': 'text/javascript'}))
ctx.add_init_script(INIT)
pg = ctx.new_page(); errs = []
pg.on('pageerror', lambda e: errs.append(str(e)))
def plays(): return sum(1 for c in calls if c == 'PUT /me/player/play')
def title(): return pg.inner_text('#stack .card.top .title') if pg.query_selector('#stack .card.top .title') else pg.inner_text('#stack .card.top')

pg.goto(BASE); pg.wait_for_selector('.pcard[data-id="p1"]', timeout=30000)
pg.click('.pcard[data-id="p1"]'); pg.wait_for_selector('#stack .card.top', timeout=30000)
pg.wait_for_function("() => document.getElementById('ptime').innerText.includes('Tap')", timeout=10000)
pg.click('#btnPlay'); pg.wait_for_timeout(800)
check(plays() == 1, f'first play: one Spotify call ({plays()})')
q = pg.evaluate('window.__q')
check(q == ['spotify:track:A', 'spotify:track:B', 'spotify:track:C'], f'that call queues the upcoming songs ({q})')
pg.click('#btnKeep'); pg.wait_for_timeout(1200)
check(plays() == 1 and pg.evaluate('window.__nexts') == 1, f'swipe: player skips to the next song, no new Spotify call ({plays()} calls, {pg.evaluate("window.__nexts")} skips)')
check(pg.evaluate("window.__q[window.__i]") == 'spotify:track:B' and 'Song B' in title(), 'the song playing matches the card')
pg.click('#btnRemove'); pg.wait_for_timeout(1200)
check(plays() == 1 and pg.evaluate('window.__nexts') == 2, 'second swipe: still no new Spotify call')
pg.click('#btnUndo'); pg.wait_for_timeout(1200)
check(plays() == 2 and pg.evaluate("window.__q[0]") == 'spotify:track:B', f'undo: one new queue starting at the card ({plays()} calls)')
# the player moving on by itself (song ended) gets stopped
pg.wait_for_timeout(1000); pg.evaluate("window.__i = 1; window.__paused = false")
pg.evaluate("(() => { const p = player; p.emit(); })()"); pg.wait_for_timeout(300)
check(pg.evaluate('window.__paused') is True, 'if the player moves past the card on its own, it stops')
check(not errs, f'no JS errors ({errs})')

# During a pause: previews, zero Spotify calls
calls.clear()
pg.evaluate("localStorage.setItem('mm_rateLimitUntil', String(Date.now() + 1800e3)); localStorage.setItem('mm_rateLimitKind', '\"quota\"')")
pg.reload(); pg.wait_for_selector('.pcard[data-id="p1"]', timeout=30000)
pg.click('.pcard[data-id="p1"]'); pg.wait_for_selector('#stack .card.top', timeout=30000); pg.wait_for_timeout(800)
pg.click('#btnPlay'); pg.wait_for_timeout(800)
check(not pg.is_hidden('#previewBox'), 'preview player shows during the pause')
e = pg.evaluate('window.__embed || []')
check(any(x.startswith('create spotify:track:') for x in e) and 'play' in e, f'tapping ▶ plays a preview ({e})')
cur = pg.evaluate("S.tracks[S.index].uri"); pg.click('#btnKeep'); pg.wait_for_timeout(800)
nxt = pg.evaluate("S.tracks[S.index].uri"); e = pg.evaluate('window.__embed')
check(f'load {nxt}' in e and e[-1] == 'play', f'swipe loads and plays the next preview ({e[-2:]})')
check(calls == [], f'no Spotify Web API calls during the pause ({calls})')
pg.screenshot(path=str(SHOTS / 'preview_mode.png'))
# pause ends: full songs come back
pg.evaluate("localStorage.setItem('mm_rateLimitUntil', String(Date.now() - 1000))"); pg.wait_for_timeout(1500)
check(pg.is_hidden('#previewBox') and 'Full songs are back' in pg.inner_text('#ptime'), 'when the pause ends, the preview player hides')
check(not errs, f'no JS errors ({errs})')
b.close(); PW.stop()
print('ALL PASS' if ok else 'SOME FAILED'); sys.exit(0 if ok else 1)
