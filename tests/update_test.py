# Update path: a phone running the previous release opens the app after a new deploy: banner, Reload, new code, data kept.
# Run: python3 -I tests/update_test.py <repo dir> <dir with previous release files>
import sys, pathlib, json
from urllib.parse import urlparse
from playwright.sync_api import sync_playwright
NEW = pathlib.Path(sys.argv[1]); OLD = pathlib.Path(sys.argv[2]); SRC = {'d': OLD}
OLDV = json.loads((OLD / 'version.json').read_text())['version']; NEWV = json.loads((NEW / 'version.json').read_text())['version']
def serve(route):
    p = urlparse(route.request.url).path.replace('/music-manager/', '') or 'index.html'
    f = (NEW if p == 'version.json' else SRC['d']) / p     # the server already has the new version.json
    if not f.exists(): return route.fulfill(status=404, body='')
    ct = {'.js': 'text/javascript', '.css': 'text/css', '.html': 'text/html', '.json': 'application/json', '.png': 'image/png'}.get(f.suffix, 'text/plain')
    route.fulfill(body=f.read_bytes(), headers={'content-type': ct + '; charset=utf-8'})
def sp(route):
    p = urlparse(route.request.url).path.replace('/v1', ''); h = {'access-control-allow-origin': '*'}
    if p == '/me': return route.fulfill(headers=h, json={'id': 'chris', 'display_name': 'Chris'})
    if p == '/me/playlists': return route.fulfill(headers=h, json={'items': [{'id': 'p1', 'name': 'Ronaldinho', 'owner': {'id': 'chris'}, 'images': [], 'items': {'total': 0}, 'snapshot_id': 's'}], 'next': None})
    return route.fulfill(status=404, headers=h, json={})
ok = True
def check(c, m):
    global ok; print(('PASS ' if c else 'FAIL ') + m); ok = ok and bool(c)
with sync_playwright() as pw:
    b = pw.chromium.launch(); ctx = b.new_context(bypass_csp=True, viewport={'width': 390, 'height': 844})
    ctx.route('https://itsmegazord.github.io/**', serve); ctx.route('https://api.spotify.com/**', sp)
    ctx.add_init_script("""if (!localStorage.getItem('mm_token')) { localStorage.setItem('mm_token', JSON.stringify({access:'x',refresh:'y',expires:Date.now()+3600e3,scope:''}));
      localStorage.setItem('mm_client_id','"cid"'); localStorage.setItem('mm_settings', JSON.stringify({autoplay:false,start:0.5,goal:10})); }""")
    pg = ctx.new_page(); errs = []; pg.on('pageerror', lambda e: errs.append(str(e)))
    pg.goto('https://itsmegazord.github.io/music-manager/'); pg.wait_for_selector('.pcard', timeout=30000)
    check(pg.evaluate('APP_VERSION') == OLDV, f'phone is running {OLDV}')
    pg.wait_for_selector('#updateBar:not(.hidden)', timeout=10000)
    check(True, f'{OLDV} shows "A new version is ready"')
    SRC['d'] = NEW
    pg.click('#btnUpdate'); pg.wait_for_selector('.pcard', timeout=30000); pg.wait_for_timeout(1500)
    check(pg.evaluate('APP_VERSION') == NEWV, f'after Reload the phone runs {NEWV}')
    check(pg.evaluate('location.search') == '', 'address is clean after the update')
    check(pg.is_hidden('#updateBar'), f'no banner on {NEWV}')
    check(pg.evaluate("JSON.parse(localStorage.getItem('mm_settings')).goal") == 10, 'settings kept through the update')
    check(pg.evaluate("navigator.serviceWorker.getRegistration().then(r => !!r)"), 'the offline helper is registered after the update')
    check(not errs, f'no JS errors ({errs})')
    b.close()
print('ALL PASS' if ok else 'SOME FAILED')
