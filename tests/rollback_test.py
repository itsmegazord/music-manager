# Rollback rehearsal: data made by this version opened by a previous release's code, then by this version again.
# Labels say 1.1.2/1.2.0 for history; the old folder can hold any previous release. Fake Spotify only.
# Run: python3 -I tests/rollback_test.py <repo dir> <dir with 1.1.2 files> <screenshot dir>
import sys, pathlib, json, re
from urllib.parse import urlparse
from playwright.sync_api import sync_playwright
NEW = pathlib.Path(sys.argv[1]); OLD = pathlib.Path(sys.argv[2]); SHOTS = pathlib.Path(sys.argv[3]); SHOTS.mkdir(exist_ok=True)
BASE = 'https://itsmegazord.github.io/music-manager/'
SRC = {'dir': NEW}
def T(i): return {'item': {'type': 'track', 'id': i, 'uri': f'spotify:track:{i}', 'name': 'Song ' + i, 'artists': [{'id': 'a', 'name': 'Artist'}],
    'album': {'name': 'A', 'images': [], 'release_date': '2010'}, 'duration_ms': 200000, 'is_playable': True}, 'is_local': False, 'added_at': '2024-01-01T00:00:00Z'}
def serve(route):
    p = urlparse(route.request.url).path.replace('/music-manager/', '') or 'index.html'
    f = SRC['dir'] / p
    if not f.exists(): return route.fulfill(status=404, body='')
    ct = {'.js': 'text/javascript', '.css': 'text/css', '.html': 'text/html', '.json': 'application/json', '.png': 'image/png'}.get(f.suffix, 'text/plain')
    route.fulfill(body=f.read_bytes(), headers={'content-type': ct + '; charset=utf-8'})
def spotify(route):
    p = urlparse(route.request.url).path.replace('/v1', ''); h = {'access-control-allow-origin': '*'}
    if p == '/me': return route.fulfill(headers=h, json={'id': 'chris', 'display_name': 'Chris'})
    if p == '/me/playlists': return route.fulfill(headers=h, json={'items': [
        {'id': 'p_ron', 'name': 'Ronaldinho', 'owner': {'id': 'chris'}, 'images': [], 'items': {'total': 3}, 'snapshot_id': 's'},
        {'id': 'p_fa', 'name': 'Free Agents', 'owner': {'id': 'chris'}, 'images': [], 'items': {'total': 1}, 'snapshot_id': 'f'}], 'next': None})
    if p == '/playlists/p_ron/items': return route.fulfill(headers=h, json={'items': [T('A'), T('B'), T('C')], 'next': None})
    if p == '/playlists/p_fa/items': return route.fulfill(headers=h, json={'items': [T('E')], 'next': None})
    return route.fulfill(status=404, headers=h, json={})
ok = True
def check(c, m):
    global ok; print(('PASS ' if c else 'FAIL ') + m); ok = ok and bool(c)
with sync_playwright() as pw:
    b = pw.chromium.launch()
    ctx = b.new_context(service_workers='block', bypass_csp=True, viewport={'width': 390, 'height': 844}, is_mobile=True, has_touch=True)
    ctx.route('https://itsmegazord.github.io/**', serve); ctx.route('https://api.spotify.com/**', spotify)
    ctx.route('https://sdk.scdn.co/**', lambda r: r.abort())
    ctx.add_init_script("""if (!localStorage.getItem('mm_token')) { localStorage.setItem('mm_token', JSON.stringify({access:'x',refresh:'y',expires:Date.now()+3600e3,scope:''}));
      localStorage.setItem('mm_client_id','"cid"'); localStorage.setItem('mm_kept_confirmed','true');
      localStorage.setItem('mm_removed_log', JSON.stringify([{uri:'spotify:track:Z',name:'Old Song',artist:'X',at:'2026-12-06T00:00:00Z'}])); }""")
    pg = ctx.new_page(); errs = []; pg.on('pageerror', lambda e: errs.append(str(e))); pg.on('dialog', lambda d: d.accept())
    # 1. 1.2.0 creates data
    pg.goto(BASE); pg.wait_for_selector('.pcard[data-id="p_ron"]', timeout=30000)
    pg.click('#btnSettings'); pg.select_option('#optSound', 'silent'); pg.click('#btnCloseSheet')
    pg.click('.pcard[data-id="p_ron"]'); pg.wait_for_selector('#stack .card.top', timeout=30000)
    pg.click('#btnKeep'); pg.wait_for_timeout(400); pg.click('#btnRemove'); pg.wait_for_timeout(400)
    pg.evaluate("journalBegin('apply','x',{}); journalEnd('done','x')")
    before = pg.evaluate("Object.fromEntries(Object.keys(localStorage).filter(k => k.startsWith('mm_')).map(k => [k, localStorage.getItem(k)]))")
    # 2. roll back to 1.1.2
    SRC['dir'] = OLD; pg.goto(BASE + '?u=1'); pg.wait_for_selector('.pcard[data-id="p_ron"]', timeout=30000)
    OLDV = json.loads((OLD / 'version.json').read_text())['version']
    check(pg.evaluate('APP_VERSION') == OLDV, f'previous release ({OLDV}) code is running')
    pg.click('.pcard[data-id="p_ron"]'); pg.wait_for_selector('#stack .card.top', timeout=30000); pg.wait_for_timeout(500)
    check('Song C' in pg.inner_text('#stack .card.top'), '1.1.2 resumes the 1.2.0 session at the right song')
    check('1 to remove' in pg.inner_text('#swProgress'), f'1.1.2 sees the pending removal ({pg.inner_text("#swProgress")})')
    pg.click('#btnBack'); pg.wait_for_selector('.pcard', timeout=30000); pg.click('#btnSettings')
    check(re.search(r'Recently deleted\s*\(?1\)?', pg.inner_text('#btnDeleted')), 'the previous release still lists Recently deleted')
    pg.screenshot(path=str(SHOTS / 'rollback_112.png'))
    check(not errs, f'1.1.2: no JS errors with 1.2.0 data ({errs})')
    after_old = pg.evaluate("Object.fromEntries(Object.keys(localStorage).filter(k => k.startsWith('mm_')).map(k => [k, localStorage.getItem(k)]))")
    lost = [k for k in before if k not in after_old]
    check(not lost, f'1.1.2 deleted no 1.2.0 data ({lost})')
    # 3. forward again to 1.2.0
    SRC['dir'] = NEW; pg.goto(BASE + '?u=2'); pg.wait_for_selector('.pcard[data-id="p_ron"]', timeout=30000)
    check(pg.evaluate("settings.sound") == 'silent', 'back on 1.2.0: sound setting kept')
    check(len(pg.evaluate("journal()")) == 1, 'back on 1.2.0: Activity history kept')
    pg.click('.pcard[data-id="p_ron"]'); pg.wait_for_selector('#stack .card.top', timeout=30000)
    check('Song C' in pg.inner_text('#stack .card.top'), 'back on 1.2.0: still at the right song')
    check(not errs, f'no JS errors ({errs})')
    b.close()
print('ALL PASS' if ok else 'SOME FAILED'); sys.exit(0 if ok else 1)
