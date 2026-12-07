# v1.0 release blockers, end to end against a fake Spotify. No real account is touched.
# Run: python3 -I tests/release_test.py <repo dir> <screenshot dir>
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
writes, fail_once = [], set()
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
        return route.fulfill(status=500, json={'error': {'message': 'unexpected write'}})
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

with sync_playwright() as pw:
    b = pw.chromium.launch()
    ctx = b.new_context(service_workers='block', bypass_csp=True, viewport={'width': 390, 'height': 844}, device_scale_factor=2, is_mobile=True, has_touch=True)
    ctx.route('https://itsmegazord.github.io/**', serve)
    ctx.route('https://api.spotify.com/**', handle)
    ctx.route('https://accounts.spotify.com/**', lambda r: r.abort())
    ctx.route('https://sdk.scdn.co/**', lambda r: r.abort())
    # Old-format Free Agents session saved before the merge (like the real 178-song one): E kept as a true free agent,
    # G swiped left (not applied yet), Z no longer in the playlist.
    old = {'pid': 'p_fa', 'name': 'Free Agents — Unassigned', 'index': 3, 'history': [tu('E'), tu('G')],
           'applied': {}, 'adds': {}, 'addsApplied': {}, 'created': 1,
           'decisions': {tu('E'): 'keep', tu('G'): 'remove', tu('Z'): 'keep'},
           'tracks': [{'uri': tu(x), 'id': x, 'name': n, 'artist': 'old', 'art': '', 'dur': 1, 'copies': 1}
                      for x, n in [('E', 'In Inbox'), ('G', 'Emoji Only'), ('Z', 'Old Gone Song')]]}
    ctx.add_init_script("""if (!localStorage.getItem('mm_token')) {
        localStorage.setItem('mm_token', JSON.stringify({access:'x',refresh:'y',expires:Date.now()+3600e3}));
        localStorage.setItem('mm_client_id', '"cid"');
        localStorage.setItem('mm_session_p_fa', %s); }""" % json.dumps(json.dumps(old)))
    pg = ctx.new_page(); errs = []
    pg.on('pageerror', lambda e: errs.append(str(e)))
    pg.on('dialog', on_dialog)
    pg.goto(BASE); pg.wait_for_selector('#plList .pcard')
    check('Free Agents' in pg.inner_text('#plList .pcard >> nth=0'), 'home: Free Agents card first')
    check(pg.is_hidden('#updateBar'), 'no update banner when versions match')

    # ===== Merge (proven earlier; quick pass to reach the post-merge state) =====
    pg.click('#btnOrganize'); pg.click('#btnMergeOpen'); pg.wait_for_selector('#mgList .sumcard:not(.keepers)')
    pg.click('#btnMergeGo')                                     # confirm keepers
    pg.click('#btnMergeGo'); pg.wait_for_selector('#btnApplyDone:not(.hidden)')
    check('Merged' in pg.inner_text('#v-apply'), 'merge completes')
    check(sorted(uris('p_fa')) == sorted(tu(x) for x in ['E', 'G', 'D', 'F1', 'U', 'H', 'H2', 'P1']), 'Free Agents after merge has the right songs')
    pg.click('#btnApplyDone'); pg.wait_for_selector('#btnMergeOpen')
    pg.click('#btnOrgSrcBack'); pg.wait_for_selector('#plList .pcard')

    # ===== Blocker 1: resume after merge =====
    writes.clear()
    pg.click('#plList .pcard:has-text("Free Agents")'); pg.wait_for_function("S && S.pid === 'p_fa'")
    S = pg.evaluate('S')
    t_uris = [t['uri'] for t in S['tracks']]
    check(tu('Z') not in t_uris, 'resume: song no longer in the playlist is dropped')
    check(all(tu(x) in t_uris for x in ['D', 'F1', 'U', 'H', 'H2', 'P1']), 'resume: new arrivals picked up without Start over')
    check(S['decisions'].get(tu('E')) == 'keep' and S['decisions'].get(tu('G')) == 'remove', 'resume: earlier swipes preserved')
    shown = pg.get_attribute('.card.top', 'data-uri')
    check(shown not in (tu('E'), tu('G')), f'resume: true free agent and decided songs are not shown again (top card {shown})')
    check(pg.is_visible('#btnFlags') and '1' in pg.inner_text('#btnFlags'), 'unavailable song listed in "needs a look"')
    pg.click('#btnFlags'); check('Unavailable' in pg.inner_text('#infoBody'), 'needs-a-look sheet explains the reason'); pg.click('#btnInfoClose')
    check(not writes, f'opening and resuming wrote nothing ({writes})')
    pg.screenshot(path=str(SHOTS / '1-resume.png'))
    pg.click('#btnBack'); pg.wait_for_selector('#plList .pcard')
    pg.click('#plList .pcard:has-text("🥸")'); pg.wait_for_selector('#stack .empty h2')
    check('Nothing to swipe' in pg.inner_text('#stack') and pg.is_visible('#btnFlags'), 'local file kept visible under "needs a look", not silently dropped')
    pg.click('#btnBack'); pg.wait_for_selector('#plList .pcard')

    # ===== Organize Free Agents: file D into Yaya + Ronaldinho =====
    pg.click('#btnOrganize'); pg.click('#orgSrcList .item:has-text("Free Agents")'); pg.wait_for_selector('#orgList .item')
    pg.click('#orgFilters .chip[data-f=all]')
    check('Might fit: ' in pg.inner_text('#orgList .item:has-text("Fits Two")'), 'suggestion shown in the list without tapping')
    check('No suggestion' in pg.inner_text('#orgList .item:has-text("Taco Song")'), 'list says when there is not enough evidence')
    pg.click('#orgList .item:has-text("Fits Two")')
    pg.click('#orgSheetBody .opt:has-text("Ronaldinho")'); pg.click('#orgSheetBody .opt:has-text("Yaya")'); pg.click('#btnOrgSheetDone')
    pg.click('#btnOrgBatch'); pg.click('#btnOrgApply'); pg.wait_for_selector('#btnApplyDone:not(.hidden)')
    check(tu('D') in uris('p_yaya') and tu('D') in uris('p_ron') and tu('D') not in uris('p_fa'), 'D filed into both keepers and out of Free Agents')
    pg.click('#btnApplyDone'); pg.wait_for_selector('#orgList')
    pg.click('#btnOrgBack'); pg.click('#btnOrgSrcBack'); pg.wait_for_selector('#plList .pcard')

    # ===== Blocker 2a: song filed from Free Agents is not asked again in that keeper =====
    pg.click('#plList .pcard:has-text("Yaya")'); pg.wait_for_function("S && S.pid === 'p_yaya'")
    S = pg.evaluate('S')
    check(S['decisions'].get(tu('D')) == 'keep' and S['auto'].get(tu('D')), 'listen once: D auto-kept in Yaya (you filed it there)')
    seen = set()
    for _ in range(5):
        if not pg.is_visible('.card.top'): break
        seen.add(pg.get_attribute('.card.top', 'data-uri')); pg.click('#btnSkip'); pg.wait_for_timeout(330)
    check(tu('D') not in seen, 'listen once: D never shown as a card in Yaya')
    check(pg.is_visible('#btnRedoAuto'), '"Review the songs you already filed" lets you hear it again on purpose')
    pg.click('#btnBack'); pg.wait_for_selector('#plList .pcard')

    # ===== Blocker 2b: keeper reject, cancel, partial failure + retry, two keepers =====
    pg.click('#plList .pcard:has-text("Ronaldinho")'); pg.wait_for_selector('.card.top')
    def reject_in_ron(target):
        for _ in range(8):
            if not pg.is_visible('.card.top'):
                if pg.is_visible('#btnRedoSkips'): pg.click('#btnRedoSkips'); pg.wait_for_timeout(200); continue
                return False
            u = pg.get_attribute('.card.top', 'data-uri')
            pg.click('#btnRemove' if u == target else '#btnSkip'); pg.wait_for_timeout(330)
            if u == target: return True
        return False
    check(reject_in_ron(tu('X2')), 'swiped left on X2 in Ronaldinho')
    check(reject_in_ron(tu('S2')), 'swiped left on S2 (also in Yaya) in Ronaldinho')
    writes.clear()
    pg.click('#btnReview'); rv = pg.inner_text('#v-review')
    check('Take out of Ronaldinho (2)' in rv and 'final delete review' in rv, 'review explains where removed songs go')
    check('Left for later' in rv, 'review shows what is left for later')
    pg.screenshot(path=str(SHOTS / '2-review-keeper.png'))
    dialog['mode'] = 'dismiss'; pg.click('#btnApply'); pg.wait_for_timeout(300); dialog['mode'] = 'accept'
    pg.click('#btnReviewBack')
    check(not writes, f'cancel: dismissing the confirm made no Spotify changes ({writes})')
    fail_once.add('p_fa')
    pg.click('#btnReview'); pg.click('#btnApply'); pg.wait_for_selector('#btnApplyDone:not(.hidden)')
    r1 = pg.inner_text('#v-apply'); print('  ' + r1.replace('\n', ' | '))
    check("didn't go through" in r1 and pg.is_visible('#btnApplyRetry'), 'partial failure shown clearly with Try again')
    check(tu('X2') in uris('p_ron'), 'X2 NOT taken out of Ronaldinho without a confirmed Free Agents copy')
    check(tu('S2') not in uris('p_ron') and tu('S2') in uris('p_yaya'), 'S2 taken out of Ronaldinho, still in Yaya')
    pg.screenshot(path=str(SHOTS / '3-partial.png'))
    pg.click('#btnApplyRetry'); pg.wait_for_selector('#btnApplyDone:not(.hidden)')
    r2 = pg.inner_text('#v-apply'); print('  ' + r2.replace('\n', ' | '))
    check(tu('X2') not in uris('p_ron') and uris('p_fa').count(tu('X2')) == 1, 'retry: X2 moved to Free Agents exactly once')
    check(tu('S2') not in uris('p_fa'), 'same song in two keepers: no redundant Free Agents copy')
    q = pg.evaluate("JSON.parse(localStorage.getItem('mm_del_queue'))")
    check(tu('X2') in q and tu('S2') not in q, 'only X2 queued for final delete review; S2 not queued')
    pg.click('#btnApplyDone'); pg.click('#btnBack'); pg.wait_for_selector('#plList .pcard')
    try: pg.wait_for_function("() => document.querySelector('#plList .pcard').innerText.includes('waiting for final review')", timeout=5000)   # Home refreshes in place
    except Exception: pass
    check('1 waiting for final review' in pg.inner_text('#plList .pcard >> nth=0'), 'Free Agents card shows 1 waiting for final review')

    # ===== Blocker 3: final review in Free Agents =====
    pg.click('#plList .pcard:has-text("Free Agents")'); pg.wait_for_function("S && S.pid === 'p_fa'")
    S = pg.evaluate('S')
    check(S['decisions'].get(tu('X2')) == 'remove' and S['queued'].get(tu('X2')) == 'p_ron', 'keeper reject arrives already decided (queued)')
    seen = set()
    for _ in range(8):
        if not pg.is_visible('.card.top'): break
        u = pg.get_attribute('.card.top', 'data-uri'); seen.add(u)
        if u == tu('H'):
            pg.click('#chips .chip:has-text("Busquets")'); pg.click('#btnKeep')
        else: pg.click('#btnSkip')
        pg.wait_for_timeout(330)
    check(tu('X2') not in seen, 'listen once: keeper reject never shown as a fresh card in Free Agents')
    pg.click('#btnReview'); rv = pg.inner_text('#v-review'); print('  ' + rv.replace('\n', ' | '))
    check('File into playlists (1)' in rv and 'Delete permanently (2)' in rv and 'Rejected in Ronaldinho' in rv, 'final review separates filing from permanent deletes')
    pg.screenshot(path=str(SHOTS / '4-final-review.png'))
    pg.click('#btnApply'); pg.wait_for_selector('#btnApplyDone:not(.hidden)')
    check(tu('H') in uris('p_bus') and tu('H') not in uris('p_fa'), 'Apply filed H')
    check(tu('X2') in uris('p_fa') and tu('G') in uris('p_fa'), 'Apply did NOT delete anything permanently')
    pg.click('#btnApplyDone'); pg.click('#btnReview')
    dialog['mode'] = 'dismiss'; pg.click('#btnDeleteFinal'); pg.wait_for_timeout(300); dialog['mode'] = 'accept'
    check(tu('X2') in uris('p_fa'), 'dismissing the delete confirm deletes nothing')
    pg.click('#btnDeleteFinal'); pg.wait_for_selector('#btnApplyDone:not(.hidden)')
    check(tu('X2') not in uris('p_fa') and tu('G') not in uris('p_fa'), 'separate final confirm deletes both')
    check('not its old playlist' in pg.inner_text('#apMsg'), 'honest message about what Put back can restore')
    check(not pg.evaluate("JSON.parse(localStorage.getItem('mm_del_queue'))"), 'queue empty after deleting')
    pg.click('#btnApplyDone')
    pg.click('#btnBack'); pg.wait_for_selector('#plList .pcard')
    pg.click('#btnSettings'); pg.click('#btnDeleted'); pg.click('#deletedList .item:has-text("X two") [data-i]'); pg.wait_for_selector('#deletedList .tag')
    check(uris('p_fa').count(tu('X2')) == 1, 'Put back returns X2 to Free Agents (once)')
    pg.click('#btnDeletedClose')

    # ===== Update: banner, reload, progress kept =====
    before = pg.evaluate("localStorage.getItem('mm_session_p_fa')")
    SERVED_VERSION['v'] = '9.9.9'
    pg.evaluate("checkForUpdate()"); pg.wait_for_selector('#updateBar:not(.hidden)')
    check(True, 'update banner appears when a new version is deployed')
    pg.screenshot(path=str(SHOTS / '5-update.png'))
    pg.click('#btnUpdate'); pg.wait_for_selector('#plList .pcard')
    check('?u=' not in pg.url, 'reload lands on a clean address')
    check(pg.evaluate("localStorage.getItem('mm_session_p_fa')") == before, 'update keeps saved progress')
    SERVED_VERSION['v'] = None
    check(not errs, f'no JS errors ({errs})')
    b.close()
sys.exit(0 if ok else 1)
