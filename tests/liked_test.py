# Liked Songs (1.1), end to end against a fake Spotify. No real account is touched.
# Run: python3 -I tests/liked_test.py <repo dir> <screenshot dir>
import json, re, sys, pathlib
from urllib.parse import urlparse
from playwright.sync_api import sync_playwright

REPO = pathlib.Path(sys.argv[1])
SHOTS = pathlib.Path(sys.argv[2]); SHOTS.mkdir(exist_ok=True)
BASE = 'https://itsmegazord.github.io/music-manager/'
SERVED_VERSION = {'v': None}   # None = serve the repo's version.json

def T(id, name, artist, aid, playable=True):
    return {'item': {'type': 'track', 'id': id, 'uri': f'spotify:track:{id}', 'name': name,
            'artists': [{'id': aid, 'name': artist}], 'album': {'name': 'Alb', 'images': [], 'release_date': '2010'},
            'duration_ms': 200000, 'is_playable': playable}, 'is_local': False, 'added_at': '2024-01-01T00:00:00Z'}
LOCAL = {'item': {'type': 'track', 'uri': 'spotify:local:x:y:Mixtape:200', 'name': 'Mixtape', 'artists': [{'name': 'Me'}], 'album': {}}, 'is_local': True}

A = T('A', 'Filed Song', 'Artist Q', 'q'); D = T('D', 'Fits Two', 'Artist X', 'x')
F1 = T('F1', 'Song F - 2011 Remaster', 'Artist Z', 'z'); F2 = T('F2', 'Song F', 'Artist Z', 'z')
G = T('G', 'Emoji Only', 'Artist N', 'n'); E = T('E', 'In Inbox', 'Artist E', 'e'); U = T('U', 'Gone Song', 'Artist U', 'u', playable=False)
X1 = T('X1', 'X one', 'Artist X', 'x'); X2 = T('X2', 'X two', 'Artist X', 'x'); X3 = T('X3', 'X three', 'Artist X', 'x')
H = T('H', 'Taco Song', 'Artist H', 'h'); H2 = T('H2', 'Hola Song', 'Artist H2', 'h2')
P1 = T('P1', 'Held Song', 'Artist P', 'p'); K = T('K', 'Kante Song', 'Artist K', 'k'); S2 = T('S2', 'Shared Song', 'Artist S', 's')
PL = {
  'p_fa': ['Free Agents — Unassigned', [E, A, G]],
  'p_moust': ['🥸', [A, A, D, F1, G, E, LOCAL, U]],
  'p_gor': ['🦍', []],
  'p_taco': ['🌮', [G, H]],
  'p_hola': ['hola', [H2, X1]],
  'p_hold': ['Music Manager Holding', [P1]],
  'p_yaya': ['Yaya Touré', [A, X1, S2]],
  'p_ron': ['Ronaldinho', [X2, X3, S2]],
  'p_bus': ['Sergio Busquets', [F2]],
  'p_kan': ['N’Golo Kanté', [K]],
}
ALL = {e['item']['uri']: e for pl in PL.values() for e in pl[1] if e['item'].get('uri')}
L1 = T('L1', 'Guilty Pleasure', 'Artist L', 'l')
LIKED = [L1, A, G]
ALL[L1['item']['uri']] = L1
writes, fail_once = [], set()
liked = lambda: [e['item']['uri'] for e in LIKED]
dialog = {'mode': 'accept'}

def uris(pid): return [e['item']['uri'] for e in PL[pid][1]]
def tu(x): return f'spotify:track:{x}'

def handle(route):
    req = route.request; u = urlparse(req.url); path = u.path.replace('/v1', '')
    m = re.match(r'/playlists/([^/]+)/items$', path)
    if req.method != 'GET':
        writes.append(f'{req.method} {path}')
        if m and req.method == 'POST':
            pid = m.group(1)
            if pid in fail_once:
                fail_once.discard(pid); return route.fulfill(status=403, json={'error': {'message': 'simulated failure'}})
            PL[pid][1].extend(ALL[x] for x in json.loads(req.post_data)['uris'])
            return route.fulfill(status=201, json={'snapshot_id': 's'})
        if m and req.method == 'DELETE':
            gone = {i['uri'] for i in json.loads(req.post_data)['items']}
            PL[m.group(1)][1] = [e for e in PL[m.group(1)][1] if e['item'].get('uri') not in gone]
            return route.fulfill(status=200, json={'snapshot_id': 's'})
        if path == '/me/library':
            q = urlparse(req.url).query; from urllib.parse import parse_qs
            us = parse_qs(q)['uris'][0].split(',')
            if req.method == 'DELETE': LIKED[:] = [e for e in LIKED if e['item']['uri'] not in us]
            if req.method == 'PUT': LIKED.extend(ALL[x] for x in us if x not in liked())
            return route.fulfill(status=200, body='')
        return route.fulfill(status=500, json={'error': {'message': 'unexpected write'}})
    if path == '/me/tracks': return route.fulfill(json={'items': [{'added_at': 'x', 'track': e['item']} for e in LIKED], 'next': None})
    if path == '/me/library/contains':
        from urllib.parse import parse_qs
        us = parse_qs(u.query)['uris'][0].split(',')
        return route.fulfill(json=[x in liked() for x in us])
    if path == '/me': return route.fulfill(json={'id': 'chris', 'display_name': 'Chris Moreno'})
    if path == '/me/playlists':
        return route.fulfill(json={'items': [{'id': k, 'name': n, 'owner': {'id': 'chris'}, 'public': False, 'images': [],
            'items': {'total': len(es)}} for k, (n, es) in PL.items()], 'next': None})
    if m: return route.fulfill(json={'items': PL[m.group(1)][1], 'next': None})
    m2 = re.match(r'/playlists/([^/]+)$', path)
    if m2 and m2.group(1) in PL: return route.fulfill(json={'id': m2.group(1), 'name': PL[m2.group(1)][0]})
    return route.fulfill(status=404, json={'error': {'message': 'nf ' + path}})

def serve(route):
    p = urlparse(route.request.url).path.replace('/music-manager/', '') or 'index.html'
    if p == 'version.json' and SERVED_VERSION['v']: return route.fulfill(json={'version': SERVED_VERSION['v']})
    f = REPO / p
    if not f.exists(): return route.fulfill(status=404, body='')
    ct = {'.js': 'text/javascript', '.css': 'text/css', '.html': 'text/html', '.json': 'application/json', '.png': 'image/png'}.get(f.suffix, 'text/plain')
    route.fulfill(body=f.read_bytes(), headers={'content-type': ct + '; charset=utf-8'})

ok = True
def check(cond, msg):
    global ok
    print(('PASS ' if cond else 'FAIL ') + msg); ok = ok and bool(cond)

def on_dialog(d):
    d.accept() if dialog['mode'] == 'accept' else d.dismiss()


PW = sync_playwright().start()
def run(scoped):
  if True:
    b = PW.chromium.launch()
    ctx = b.new_context(service_workers='block', bypass_csp=True, viewport={'width': 390, 'height': 844}, device_scale_factor=2, is_mobile=True, has_touch=True)
    ctx.route('https://itsmegazord.github.io/**', serve)
    ctx.route('https://api.spotify.com/**', handle)
    ctx.route('https://accounts.spotify.com/**', lambda r: r.abort())
    ctx.route('https://sdk.scdn.co/**', lambda r: r.abort())
    scope = 'playlist-read-private user-library-read user-library-modify' if scoped else 'playlist-read-private'
    ctx.add_init_script("""if (!localStorage.getItem('mm_token')) {
        localStorage.setItem('mm_token', JSON.stringify({access:'x',refresh:'y',expires:Date.now()+3600e3, scope:'%s'}));
        localStorage.setItem('mm_client_id', '"cid"'); localStorage.setItem('mm_kept_confirmed', 'true'); }""" % scope)
    pg = ctx.new_page(); errs = []
    pg.on('pageerror', lambda e: errs.append(str(e)))
    pg.on('dialog', on_dialog)
    pg.goto(BASE); pg.wait_for_selector('#plList .pcard')
    return b, pg, errs

# ---------- not connected yet (logins from before 1.1) ----------
b, pg, errs = run(False)
check(pg.is_visible('#btnConnectLiked'), 'old login: home offers "Connect Liked Songs"')
pg.click('#btnOrganize'); pg.click('#btnMergeOpen'); pg.wait_for_selector('#mgList .sumcard')
check("Liked Songs isn't connected" in pg.inner_text('#mgList'), 'old login: merge says Liked Songs is not included')
check(not any('/me/tracks' in w for w in writes), 'old login: Liked Songs never read')
b.close()

# ---------- connected ----------
writes.clear()
b, pg, errs = run(True)
check(not pg.is_visible('#btnConnectLiked'), 'connected: no Connect card')
pg.click('#btnOrganize'); pg.click('#btnMergeOpen'); pg.wait_for_selector('#mgList .sumcard')
mg = pg.inner_text('#mgList'); print('  ' + mg.replace('\n', ' | ')[:400])
check('Liked Songs' in mg and 'copies only, hearts stay' in mg, 'merge lists Liked Songs as copy-only')
pg.screenshot(path=str(SHOTS / 'liked-1-merge.png'))
before = sorted(liked())
pg.click('#btnMergeGo'); pg.wait_for_selector('#btnApplyDone:not(.hidden)')
print('  ' + pg.inner_text('#v-apply').replace('\n', ' | '))
check(tu('L1') in uris('p_fa') and uris('p_fa').count(tu('L1')) == 1, 'liked-only song copied into Free Agents once')
check(tu('A') not in uris('p_fa'), 'liked song already in a keeper is not copied')
check(sorted(liked()) == before, 'merge removed no hearts')
check(not any('/me/library' in w for w in writes), 'merge sent no heart changes')
pg.click('#btnApplyDone'); pg.wait_for_selector('#btnMergeOpen'); pg.click('#btnOrgSrcBack'); pg.wait_for_selector('#plList .pcard')

# Free Agents: delete L1 and G (both liked), keep the rest for later
pg.click('#plList .pcard:has-text("Free Agents")'); pg.wait_for_function("S && S.pid === 'p_fa'")
for _ in range(12):
    if not pg.is_visible('.card.top'): break
    u = pg.get_attribute('.card.top', 'data-uri')
    pg.click('#btnRemove' if u in (tu('L1'), tu('G')) else '#btnSkip'); pg.wait_for_timeout(330)
pg.click('#btnReview'); pg.wait_for_function("document.getElementById('likeInfo') && document.getElementById('likeInfo').textContent.includes('of')")
rv = pg.inner_text('#v-review'); print('  ' + rv.replace('\n', ' | ')[-300:])
check('Also remove from Liked Songs' in rv and '2 of 2 are liked' in rv, 'review shows the heart switch and how many are liked')
pg.screenshot(path=str(SHOTS / 'liked-2-review.png'))
msgs = []
pg.on('dialog', lambda d: msgs.append(d.message))
pg.click('#btnDeleteFinal'); pg.wait_for_selector('#btnApplyDone:not(.hidden)')
print('  CONFIRM: ' + (msgs[-1] if msgs else '').replace('\n', ' '))
check(msgs and "won't play when you shuffle" in msgs[-1] and '2 are also removed from Liked Songs' in msgs[-1], 'confirm says plainly what happens to shuffle and hearts')
check(tu('L1') not in uris('p_fa') and tu('L1') not in liked() and tu('G') not in liked(), 'deleted songs left Free Agents and lost their hearts')
check(tu('A') in liked(), 'other hearts untouched')
order = [w for w in writes if 'p_fa/items' in w or '/me/library' in w]
check(order.index('DELETE /playlists/p_fa/items') < order.index('DELETE /me/library'), f'hearts removed only after leaving Free Agents ({order})')
pg.click('#btnApplyDone'); pg.click('#btnBack'); pg.wait_for_selector('#plList .pcard')
pg.click('#btnSettings'); pg.click('#btnDeleted'); pg.click('#deletedList .item:has-text("Guilty Pleasure") [data-i]'); pg.wait_for_selector('#deletedList .tag')
check(tu('L1') in uris('p_fa') and tu('L1') in liked(), 'Put back returns the song to Free Agents and Liked Songs')
check(not errs, f'no JS errors ({errs})')
b.close()
PW.stop()
sys.exit(0 if ok else 1)
