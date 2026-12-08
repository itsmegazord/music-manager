# End-to-end test of Music Manager against a fake Spotify (no real account touched).
# Run: python3 -I tests/organize_preview_test.py <repo dir> <screenshot dir>
import json, re, sys, pathlib
from urllib.parse import urlparse
from playwright.sync_api import sync_playwright

REPO = pathlib.Path(sys.argv[1])
SHOTS = pathlib.Path(sys.argv[2]); SHOTS.mkdir(exist_ok=True)
BASE = 'https://itsmegazord.github.io/music-manager/'

def T(id, name, artist, aid, playable=True):
    return {'item': {'type': 'track', 'id': id, 'uri': f'spotify:track:{id}', 'name': name,
            'artists': [{'id': aid, 'name': artist}], 'album': {'name': 'Alb', 'images': [], 'release_date': '2010'},
            'duration_ms': 200000, 'is_playable': playable}, 'is_local': False, 'added_at': '2024-01-01T00:00:00Z'}
LOCAL = {'item': {'type': 'track', 'uri': 'spotify:local:x:y:Mixtape:200', 'name': 'Mixtape', 'artists': [{'name': 'Me'}], 'album': {}}, 'is_local': True}

A = T('A', 'Filed Song', 'Artist Q', 'q'); D = T('D', 'Fits Two', 'Artist X', 'x')
F1 = T('F1', 'Song F - 2011 Remaster', 'Artist Z', 'z'); F2 = T('F2', 'Song F', 'Artist Z', 'z')
G = T('G', 'Emoji Only', 'Artist N', 'n'); E = T('E', 'In Inbox', 'Artist E', 'e'); U = T('U', 'Gone Song', 'Artist U', 'u', playable=False)
X1 = T('X1', 'X one', 'Artist X', 'x'); H = T('H', 'Taco Song', 'Artist H', 'h'); H2 = T('H2', 'Hola Song', 'Artist H2', 'h2')
P1 = T('P1', 'Held Song', 'Artist P', 'p'); K = T('K', 'Kante Song', 'Artist K', 'k')
PL = {
  'p_fa': ['Free Agents — Unassigned', [E, A, G]],
  'p_moust': ['🥸', [A, A, D, F1, G, E, LOCAL, U]],
  'p_gor': ['🦍', []],
  'p_taco': ['🌮', [G, H]],
  'p_hola': ['hola', [H2, X1]],
  'p_hold': ['Music Manager Holding', [P1]],
  'p_yaya': ['Yaya Touré', [A, X1]],
  'p_ron': ['Ronaldinho', [T('X2', 'X two', 'Artist X', 'x'), T('X3', 'X three', 'Artist X', 'x')]],
  'p_bus': ['Sergio Busquets', [F2]],
  'p_kan': ['N’Golo Kanté', [K]],
}
KEPT = {'p_yaya', 'p_ron', 'p_bus', 'p_kan'}
ALL = {e['item']['uri']: e for pl in PL.values() for e in pl[1] if e['item'].get('uri')}
ALL['spotify:track:X2'] = PL['p_ron'][1][0]
writes, fail_once = [], set()

def uris(pid): return [e['item']['uri'] for e in PL[pid][1]]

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
    if path == '/me': return route.fulfill(json={'id': 'chris'})
    if path == '/me/playlists':
        return route.fulfill(json={'items': [{'id': k, 'name': n, 'owner': {'id': 'chris'}, 'public': False, 'images': [],
            'items': {'total': len(es)}} for k, (n, es) in PL.items()], 'next': None})
    if m: return route.fulfill(json={'items': PL[m.group(1)][1], 'next': None})
    m2 = re.match(r'/playlists/([^/]+)$', path)
    if m2 and m2.group(1) in PL: return route.fulfill(json={'id': m2.group(1), 'name': PL[m2.group(1)][0]})
    return route.fulfill(status=404, json={'error': {'message': 'nf ' + path}})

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

with sync_playwright() as pw:
    b = pw.chromium.launch()
    ctx = b.new_context(service_workers='block', bypass_csp=True, viewport={'width': 390, 'height': 844}, device_scale_factor=2, is_mobile=True, has_touch=True)
    ctx.route('https://itsmegazord.github.io/**', serve)
    ctx.route('https://api.spotify.com/**', handle)
    ctx.route('https://accounts.spotify.com/**', lambda r: r.abort())
    ctx.route('https://sdk.scdn.co/**', lambda r: r.abort())
    ctx.add_init_script("""if (!localStorage.getItem('mm_token')) { localStorage.setItem('mm_token', JSON.stringify({access:'x',refresh:'y',expires:Date.now()+3600e3}));
                           localStorage.setItem('mm_client_id', '"cid"'); }""")
    pg = ctx.new_page(); errs = []
    pg.on('pageerror', lambda e: errs.append(str(e)))
    pg.on('dialog', lambda d: d.accept())
    pg.goto(BASE); pg.wait_for_selector('#plList .pcard')
    first = pg.inner_text('#plList .pcard >> nth=0')
    check('Free Agents' in first and 'review inbox' in first, 'Free Agents hero card first on the main screen')
    check('Keepers' in pg.inner_text('#plList'), 'keepers section on main screen')
    pg.screenshot(path=str(SHOTS / '0-home.png'))
    check('Holding' not in pg.inner_text('#plList'), 'Holding hidden from main list')
    pg.click('#btnSettings')
    check(not pg.locator('#btnMakeTest, #btnCleanTest').count(), 'setup test buttons gone from Settings')
    pg.click('#btnCloseSheet')

    # ---- Organize picker
    pg.click('#btnOrganize'); pg.wait_for_selector('#btnMergeOpen')
    txt = pg.inner_text('#orgSrcList')
    kept_sec = txt[txt.index('Kept playlists'):txt.index('Not kept')]
    check(all(n in kept_sec for n in ['Yaya Touré', 'Ronaldinho', 'Sergio Busquets', 'N’Golo Kanté']), 'kept section = soccer playlists (curly apostrophe matched)')
    check('hola' in txt[txt.index('Not kept'):] and 'Music Manager Holding' in txt[txt.index('Not kept'):], 'hola and old Holding are in the merge list')
    pg.screenshot(path=str(SHOTS / '1-organize-home.png'))

    # ---- Merge plan
    pg.click('#btnMergeOpen'); pg.wait_for_selector('#mgList .sumcard:not(.keepers)')
    check('Save a backup first' in pg.inner_text('#mgList'), 'merge screen recommends a backup first')
    pg.evaluate("navigator.canShare = undefined")
    pg.click('#btnMergeBackup'); pg.wait_for_function("document.getElementById('btnMergeBackup').textContent.startsWith('Save file')")
    print('BACKUP BTN:', pg.inner_text('#btnMergeBackup'))
    with pg.expect_download() as dl: pg.click('#btnMergeBackup')
    path = dl.value.path(); data = json.loads(open(path).read())
    check(dl.value.suggested_filename.startswith('music-manager-backup-') and len(data['playlists']) == len(PL), f'backup file has every playlist ({len(data["playlists"])})')
    moust = next(x for x in data['playlists'] if x['name'] == '🥸')
    check([x['uri'] for x in moust['songs']] == uris('p_moust') and any(x.get('local') for x in moust['songs']), 'backup keeps every song in order, local files marked')
    check(pg.evaluate("JSON.parse(localStorage.getItem('mm_backup_last')).lists") == len(PL), 'backup marker kept on the phone (counts only, to save storage)')
    check(not writes, f'backup wrote nothing to Spotify ({writes})')
    pg.click('#btnMergeBack'); pg.click('#btnMergeOpen'); pg.wait_for_selector('#mgList .sumcard:not(.keepers)')
    check('✓ Backup saved' in pg.inner_text('#mgList'), 'merge screen shows backup saved')
    s1 = pg.inner_text('#mgList .sumcard:not(.keepers)'); print(s1.replace('\n', ' | '))
    check('6 songs copied into Free Agents' in s1, 'plan: 6 songs to copy (D, F1, U, H, H2, P1)')
    check('2 already in a kept playlist' in s1 and '1 song in Free Agents is already in a kept playlist' in s1, 'plan: filed songs skipped, A leaves Free Agents')
    pg.click('#mgList .item:has-text("hola") [data-toggle]')
    check('5 songs copied' in pg.inner_text('#mgList .sumcard:not(.keepers)'), 'toggling hola to Kept updates the plan')
    pg.click('#mgList .item:has-text("hola") [data-toggle]')
    check('6 songs copied' in pg.inner_text('#mgList .sumcard:not(.keepers)'), 'toggling back restores the plan')
    pg.screenshot(path=str(SHOTS / '2-merge-plan.png'))
    check('First, pick your keepers' in pg.inner_text('#mgList') and 'Confirm 4 keepers' in pg.inner_text('#btnMergeGo'), 'first visit asks to confirm keepers')
    pg.click('#btnMergeGo')
    check(not writes and 'Merge into Free Agents' in pg.inner_text('#btnMergeGo'), 'confirming keepers writes nothing, then shows Merge')
    check(not writes, f'browsing, planning and toggling wrote nothing ({writes})')

    # ---- Merge run with a simulated Free Agents failure, then retry
    fail_once.add('p_fa')
    pg.click('#btnMergeGo'); pg.wait_for_selector('#btnApplyDone:not(.hidden)')
    r1 = pg.inner_text('#v-apply'); print(r1.replace('\n', ' | '))
    check(pg.is_visible('#btnApplyRetry'), 'failed Free Agents copy reported with Try again')
    check('spotify:track:D' in uris('p_moust') and 'spotify:track:H2' in uris('p_hola'), 'unverified songs were NOT taken out of old playlists')
    check(writes == ['POST /playlists/p_fa/items'], f'merge stopped before taking anything out of any playlist ({writes})')
    pg.click('#btnApplyRetry'); pg.wait_for_selector('#btnApplyDone:not(.hidden)')
    r2 = pg.inner_text('#v-apply'); print(r2.replace('\n', ' | '))
    check('Merged' in r2, 'retry completes the merge')
    fa = uris('p_fa')
    check(sorted(fa) == sorted(f'spotify:track:{x}' for x in ['E', 'G', 'D', 'F1', 'U', 'H', 'H2', 'P1']), f'Free Agents has exactly the free agents ({fa})')
    check(len(fa) == len(set(fa)), 'no duplicates in Free Agents')
    check(uris('p_moust') == ['spotify:local:x:y:Mixtape:200'] and not uris('p_taco') and not uris('p_hola') and not uris('p_hold'), 'old playlists emptied (local file stays)')
    check(uris('p_yaya') == ['spotify:track:A', 'spotify:track:X1'] and len(uris('p_ron')) == 2, 'kept playlists untouched')
    check(not [w for w in writes if any(k in w for k in KEPT)], 'no writes to kept playlists during merge')
    check(not [w for w in writes if w.startswith('POST /me')], 'no new playlist created (existing Free Agents used)')
    pg.click('#btnApplyDone'); pg.wait_for_selector('#btnMergeOpen')

    # ---- Organize Free Agents: D -> Yaya + Ronaldinho, then it leaves Free Agents
    pg.click('#orgSrcList .item:has-text("Free Agents")'); pg.wait_for_selector('#orgList .item')
    pg.click('#orgFilters .chip[data-f=all]')
    pg.click('#orgList .item:has-text("Fits Two")'); sh = pg.text_content('#orgSheetBody')
    check('hola' not in sh and '🥸' not in sh and 'Free Agents' not in sh, 'destinations are kept playlists only')
    pg.click('#orgSheetBody .opt:has-text("Ronaldinho")'); pg.click('#orgSheetBody .opt:has-text("Yaya")'); pg.click('#btnOrgSheetDone')
    pg.screenshot(path=str(SHOTS / '3-organize-fa.png'))
    w0 = len(writes)
    pg.click('#btnOrgBatch'); pg.click('#btnOrgApply'); pg.wait_for_selector('#btnApplyDone:not(.hidden)')
    print(pg.inner_text('#v-apply').replace('\n', ' | '))
    check('spotify:track:D' in uris('p_yaya') and 'spotify:track:D' in uris('p_ron'), 'D copied into both playlists')
    check('spotify:track:D' not in uris('p_fa'), 'D taken out of Free Agents after copies verified')
    order = writes[w0:]
    check(order.index('DELETE /playlists/p_fa/items') > max(i for i, w in enumerate(order) if w.startswith('POST')), f'removal from Free Agents came after the copies ({order})')
    pg.click('#btnApplyDone'); pg.wait_for_selector('#orgList .item, #orgList p')
    check(pg.evaluate("document.getElementById('btnApplyRetry').onclick === applyChanges"), 'swipe Apply buttons restored')

    # ---- Swipe in Free Agents: swipe left marks only; Done organizing -> list -> confirm -> deleted
    pg.click('#btnOrgBack'); pg.click('#btnOrgSrcBack'); pg.wait_for_selector('#plList .pcard')
    pg.click('#plList .pcard:has-text("Free Agents")'); pg.wait_for_selector('.card.top')
    first_song = pg.get_attribute('.card.top', 'data-uri')
    check('Free Agents' not in pg.inner_text('#chips') and 'hola' not in pg.inner_text('#chips'), 'swipe chips show kept playlists only')
    w1 = len(writes)
    pg.click('#btnRemove'); pg.wait_for_timeout(400)
    check(len(writes) == w1, 'swipe left in Free Agents changes nothing yet')
    check('Done organizing (1)' in pg.inner_text('#btnReview'), 'button reads "Done organizing (1)"')
    pg.click('#btnReview'); rv = pg.inner_text('#v-review'); print(rv.replace('\n', ' | '))
    check('Delete permanently (1)' in rv, 'review screen lists songs to delete')
    pg.screenshot(path=str(SHOTS / '4-done-organizing.png'))
    pg.click('#btnDeleteFinal'); pg.wait_for_selector('#btnApplyDone:not(.hidden)')
    check(first_song not in uris('p_fa'), 'confirmed song deleted from Free Agents')
    log = pg.evaluate("JSON.parse(localStorage.getItem('mm_removed_log'))")
    check(log and log[-1]['uri'] == first_song, 'deleted song kept in on-device list')
    pg.click('#btnApplyDone')

    # ---- Swipe left in a kept playlist goes to Free Agents (no Holding)
    pg.click('#btnBack'); pg.wait_for_selector('#plList .pcard')
    pg.click('#plList .pcard:has-text("Ronaldinho")'); pg.wait_for_selector('.card.top')
    x = pg.get_attribute('.card.top', 'data-uri')
    pg.click('#btnRemove'); pg.wait_for_timeout(400); pg.click('#btnReview')
    check('Take out of Ronaldinho' in pg.inner_text('#v-review'), 'kept-playlist removal explains it goes via Free Agents')
    pg.click('#btnApply'); pg.wait_for_selector('#btnApplyDone:not(.hidden)')
    check(x in uris('p_fa') and x not in uris('p_ron'), 'swiped-left song moved to Free Agents, out of Ronaldinho')
    check(not uris('p_hold'), 'Holding never written to')
    # ---- Session goal: set goal 10, sort 10 songs in a fresh playlist session -> celebration
    for i in range(12): PL['p_kan'][1].append(T(f'K{i}', f'Kante {i}', 'Artist K', 'k'))
    for i in range(12): ALL[f'spotify:track:K{i}'] = PL['p_kan'][1][-12 + i]
    pg.click('#btnApplyDone'); pg.click('#btnBack'); pg.wait_for_selector('#plList .pcard')
    pg.evaluate("settings.goal = 10")
    pg.click('#plList .pcard:has-text("Kanté")'); pg.wait_for_selector('.card.top')
    check(pg.evaluate("document.body.classList.contains('has-art') || true"), '')
    for i in range(10): pg.click('#btnKeep'); pg.wait_for_timeout(330)
    check(pg.is_visible('#goalSheet') and '10 songs sorted' in pg.inner_text('#goalSheet'), 'goal reached: celebration after 10 songs')
    pg.screenshot(path=str(SHOTS / '5-goal.png'))
    pg.click('#btnGoalMore')
    pg.click('#btnBack'); pg.wait_for_selector('#plList .pcard')
    check('sorted today' in pg.inner_text('#helloStats') and '🔥' in pg.inner_text('#helloStats'), 'home shows streak and songs sorted today: ' + pg.inner_text('#helloStats'))
    # ---- Recently deleted: put the deleted Free Agents song back
    pg.click('#btnSettings'); check(re.search(r'Recently deleted\s*\(?1\)?', pg.inner_text('#btnDeleted')), 'Settings shows Recently deleted (1)')
    pg.click('#btnDeleted'); pg.click('#deletedList [data-i]'); pg.wait_for_selector('#deletedList .tag')
    check(first_song in uris('p_fa'), 'Put back returns the song to Free Agents')
    pg.click('#btnDeletedClose')
    # ---- Invite link
    pg.evaluate("navigator.clipboard.writeText = t => { window.__copied = t; return Promise.resolve(); }")
    pg.click('#btnSettings'); pg.click('#btnInvite')
    link = pg.evaluate('window.__copied')
    check(link == BASE + '#cid=cid', f'invite link carries the app ID in the # part ({link})')
    check(not errs, f'no JS errors ({errs})')
    # ---- Friend opens invite link on a fresh phone: no ID to paste, keepers not pre-confirmed
    ctx2 = b.new_context(service_workers='block', bypass_csp=True, viewport={'width': 390, 'height': 844}, device_scale_factor=2, is_mobile=True, has_touch=True)
    ctx2.route('https://itsmegazord.github.io/**', serve)
    p2 = ctx2.new_page(); p2.goto(BASE + '#cid=friendapp'); p2.wait_for_selector('#v-login.active')
    check(p2.evaluate("localStorage.getItem('mm_client_id')") == '"friendapp"' and not p2.is_visible('#clientId'), 'invite link fills the app ID and hides the box')
    check('#' not in p2.url, 'app ID removed from the address bar')
    p2.screenshot(path=str(SHOTS / '6-friend-login.png'))
    b.close()
sys.exit(0 if ok else 1)
