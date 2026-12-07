# Large-library stress and performance check against a synthetic fake Spotify (no real account).
# Libraries of N songs spread over Free Agents + 9 keepers, paged 50 at a time like Spotify.
# CPU is throttled 4x to approximate an iPhone. Prints a table; fails only on hard limits
# (storage over budget, a swipe slower than 250 ms, lost progress, JS errors).
# Run: python3 -I tests/stress_test.py <repo dir> <screenshot dir> [sizes, default 1000,5000,10000]
import json, re, sys, pathlib, time
from urllib.parse import urlparse, parse_qs
from playwright.sync_api import sync_playwright

REPO = pathlib.Path(sys.argv[1]); SHOTS = pathlib.Path(sys.argv[2]); SHOTS.mkdir(exist_ok=True)
SIZES = [int(x) for x in (sys.argv[3] if len(sys.argv) > 3 else '1000,5000,10000').split(',')]
BASE = 'https://itsmegazord.github.io/music-manager/'
KEEPERS = ['João Félix', 'Yaya Touré', 'Sergio Busquets', "N'Golo Kanté", 'Ben Yedder', 'Ronaldinho', 'Giovanni dos Santos', 'Dimitri Payet', 'Rides with Kenna']
ART = 'https://i.scdn.co/image/ab67616d0000b273' + 'a' * 24

def track(i):
    name = f'Song {i} ' + ('(feat. Someone With A Long Name) - 2011 Remastered Deluxe Edition' if i % 37 == 0 else 'Title')
    return {'item': {'type': 'track', 'id': f't{i:06d}', 'uri': f'spotify:track:t{i:06d}', 'name': name,
            'artists': [{'id': f'a{i % 700}', 'name': f'Artist {i % 700}'}],
            'album': {'name': f'Album {i % 1500}', 'images': [{'url': ART, 'width': 640}, {'url': ART, 'width': 300}], 'release_date': '2015-01-01'},
            'duration_ms': 180000 + i % 60000, 'is_playable': i % 211 != 0}, 'is_local': False, 'added_at': '2024-01-01T00:00:00Z'}

def build(n):
    pl = {'p_fa': ['Free Agents', []]}
    for k, name in enumerate(KEEPERS): pl[f'p_k{k}'] = [name, []]
    for i in range(n):
        if i % 20 < 9: pl['p_fa'][1].append(i)                    # 45% in Free Agents
        else: pl[f'p_k{i % 9}'][1].append(i)
        if i % 13 == 0: pl[f'p_k{(i + 3) % 9}'][1].append(i)       # some songs in two playlists
    return pl

STATE = {'pl': {}, 'calls': 0}
def handle(route):
    u = urlparse(route.request.url); path = u.path.replace('/v1', ''); q = parse_qs(u.query); h = {'access-control-allow-origin': '*'}
    STATE['calls'] += 1
    if path == '/me': return route.fulfill(headers=h, json={'id': 'chris', 'display_name': 'Chris'})
    if path == '/me/playlists':
        return route.fulfill(headers=h, json={'items': [{'id': pid, 'name': v[0], 'owner': {'id': 'chris'}, 'public': False, 'images': [],
            'items': {'total': len(v[1])}, 'snapshot_id': 's1'} for pid, v in STATE['pl'].items()], 'next': None})
    m = re.match(r'/playlists/([^/]+)/items$', path)
    if m:
        ids = STATE['pl'][m.group(1)][1]; off = int(q.get('offset', ['0'])[0]); lim = int(q.get('limit', ['50'])[0])
        nxt = None
        if off + lim < len(ids):
            nq = dict((k, v[0]) for k, v in q.items()); nq['offset'] = str(off + lim)
            nxt = 'https://api.spotify.com/v1' + path + '?' + '&'.join(f'{k}={v}' for k, v in nq.items())
        return route.fulfill(headers=h, json={'items': [track(i) for i in ids[off:off + lim]], 'next': nxt, 'total': len(ids)})
    return route.fulfill(status=404, headers=h, json={'error': {'message': 'nf'}})

def serve(route):
    p = urlparse(route.request.url).path.replace('/music-manager/', '') or 'index.html'
    f = REPO / p
    if not f.exists(): return route.fulfill(status=404, body='')
    ct = {'.js': 'text/javascript', '.css': 'text/css', '.html': 'text/html', '.json': 'application/json', '.png': 'image/png'}.get(f.suffix, 'text/plain')
    route.fulfill(body=f.read_bytes(), headers={'content-type': ct + '; charset=utf-8'})

ok = True
def check(c, m):
    global ok; print(('PASS ' if c else 'FAIL ') + m); ok = ok and bool(c)

rows = []
with sync_playwright() as pw:
    for n in SIZES:
        STATE['pl'] = build(n); STATE['calls'] = 0
        b = pw.chromium.launch()
        ctx = b.new_context(service_workers='block', bypass_csp=True, viewport={'width': 390, 'height': 844}, is_mobile=True, has_touch=True)
        ctx.route('https://itsmegazord.github.io/**', serve); ctx.route('https://api.spotify.com/**', handle)
        ctx.route('https://i.scdn.co/**', lambda r: r.fulfill(status=204, body=''))
        ctx.route('https://sdk.scdn.co/**', lambda r: r.abort())
        ctx.add_init_script("""if (!localStorage.getItem('mm_token')) { localStorage.setItem('mm_token', JSON.stringify({access:'x',refresh:'y',expires:Date.now()+3600e3,scope:''}));
          localStorage.setItem('mm_client_id','"c"'); localStorage.setItem('mm_kept_confirmed','true'); localStorage.setItem('mm_settings', JSON.stringify({sound:'silent',autoplay:true,start:0.33,goal:0})); }""")
        pg = ctx.new_page(); errs = []; pg.on('pageerror', lambda e: errs.append(str(e)))
        cdp = ctx.new_cdp_session(pg); cdp.send('Emulation.setCPUThrottlingRate', {'rate': 4})
        r = {'n': n}
        t = time.time(); pg.goto(BASE); pg.wait_for_selector('#plList .pcard', timeout=120000); r['home_first_s'] = round(time.time() - t, 2)
        STATE['calls'] = 0
        t = time.time(); pg.click('.pcard[data-id="p_fa"]'); pg.wait_for_selector('#stack .card.top', timeout=300000); r['open_fa_s'] = round(time.time() - t, 2)
        pg.wait_for_function('!contentsLoading', timeout=300000); r['open_fa_calls'] = STATE['calls']
        r['fa_songs'] = pg.evaluate('S.tracks.length')
        # 300 decisions, timed inside the page (decide + render, without the swipe animation)
        lat = pg.evaluate("""() => { const out = []; const kinds = ['keep', 'remove', 'skip', 'keep'];
          for (let i = 0; i < 300; i++) { const t0 = performance.now(); decide(kinds[i % 4]); renderCards(); out.push(performance.now() - t0); }
          out.sort((a, b) => a - b); return [out[Math.floor(out.length / 2)], out[Math.floor(out.length * 0.95)], out[out.length - 1]]; }""")
        r['swipe_ms_p50'], r['swipe_ms_p95'], r['swipe_ms_max'] = [round(x) for x in lat]
        t0 = pg.evaluate('(() => { const t = performance.now(); undo(); return performance.now() - t; })()'); r['undo_ms'] = round(t0)
        decided = pg.evaluate('Object.keys(S.decisions).length')
        r['storage_kb'] = pg.evaluate("(() => { let b = 0; for (let i = 0; i < localStorage.length; i++) { const k = localStorage.key(i); b += (k.length + localStorage.getItem(k).length) * 2; } return Math.round(b / 1024); })()")
        r['biggest'] = pg.evaluate("(() => { const a = []; for (let i = 0; i < localStorage.length; i++) { const k = localStorage.key(i); a.push([k, Math.round(localStorage.getItem(k).length * 2 / 1024)]); } a.sort((x, y) => y[1] - x[1]); return a.slice(0, 3).map(x => x[0].replace('mm_', '') + ' ' + x[1] + 'KB').join(', '); })()")
        # restart: progress kept, no re-read of unchanged playlists
        STATE['calls'] = 0
        t = time.time(); pg.reload(); pg.wait_for_selector('#plList .pcard', timeout=120000); r['home_restart_s'] = round(time.time() - t, 2)
        t = time.time(); pg.click('.pcard[data-id="p_fa"]'); pg.wait_for_selector('#stack .card.top', timeout=120000); r['reopen_fa_s'] = round(time.time() - t, 2)
        pg.wait_for_timeout(500); r['restart_calls'] = STATE['calls']
        kept = pg.evaluate('Object.keys(S.decisions).length')
        check(kept == decided, f'{n} songs: all {decided} decisions survive a restart ({kept})')
        # Library
        pg.click('#btnBack'); pg.wait_for_selector('#plList .pcard')
        t = time.time(); pg.click('#tabbar [data-tab=library]'); pg.wait_for_selector('#libList .item', timeout=60000); r['library_open_s'] = round(time.time() - t, 2)
        r['search_ms'] = round(pg.evaluate("""(() => { const el = document.getElementById('libSearch'); const t = performance.now();
            el.value = 'artist 42'; el.dispatchEvent(new Event('input')); return performance.now() - t; })()"""))
        r['library_rows'] = pg.evaluate('LIB.rows.length')
        STATE['calls'] = 0
        t = time.time(); pg.click('#tabbar [data-tab=activity]'); pg.wait_for_selector('#actBody .diag'); r['activity_s'] = round(time.time() - t, 2)
        t = time.time(); pg.click('#tabbar [data-tab=home]'); pg.wait_for_selector('#plList .dash'); r['home_return_s'] = round(time.time() - t, 2)
        r['local_views_calls'] = STATE['calls']
        pg.screenshot(path=str(SHOTS / f'stress_{n}_home.png'))
        check(not errs, f'{n} songs: no JS errors ({errs[:2]})')
        check(r['swipe_ms_p95'] < 250, f"{n} songs: 95% of swipes under 250 ms with a 4x slower CPU ({r['swipe_ms_p95']} ms)")
        check(r['storage_kb'] < 4000, f"{n} songs: storage {r['storage_kb']} KB stays under a 4 MB budget (Safari allows about 5 MB)")
        rows.append(r); b.close()
print()
for r in rows: print(json.dumps(r))
print('ALL PASS' if ok else 'SOME FAILED'); sys.exit(0 if ok else 1)
