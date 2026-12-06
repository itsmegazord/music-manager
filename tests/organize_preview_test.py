import json, re, sys, pathlib
from urllib.parse import urlparse
from playwright.sync_api import sync_playwright

REPO = pathlib.Path(sys.argv[1])
SHOTS = pathlib.Path(sys.argv[2]); SHOTS.mkdir(exist_ok=True)
BASE = 'https://itsmegazord.github.io/music-manager/'

def T(id, name, artist, aid, playable=True, linked=None):
    t = {'type': 'track', 'id': id, 'uri': f'spotify:track:{id}', 'name': name,
         'artists': [{'id': aid, 'name': artist}], 'album': {'name': 'Alb', 'images': [], 'release_date': '2010'},
         'duration_ms': 200000, 'is_playable': playable}
    if linked: t['linked_from'] = {'uri': f'spotify:track:{linked}'}
    return {'item': t, 'is_local': False, 'added_at': '2024-01-01T00:00:00Z'}
LOCAL = {'item': {'type': 'track', 'uri': 'spotify:local:x:y:Mixtape:200', 'name': 'Mixtape', 'artists': [{'name': 'Me'}], 'album': {}}, 'is_local': True}

A = T('A', 'Filed Song', 'Artist Q', 'q')
D = T('D', 'Fits Two', 'Artist X', 'x')
F1 = T('F1', 'Song F - 2011 Remaster', 'Artist Z', 'z')
F2 = T('F2', 'Song F', 'Artist Z', 'z')
G = T('G', 'Emoji Only', 'Artist N', 'n')
E = T('E', 'In Inbox', 'Artist E', 'e')
U = T('U', 'Gone Song', 'Artist U', 'u', playable=False)
PL = {
  'p_moust': ('🥸', [A, A, D, F1, G, E, LOCAL, U]),
  'p_gor': ('🦍', []),
  'p_taco': ('🌮', [G]),
  'p_yaya': ('Yaya Touré', [A, T('X1', 'X one', 'Artist X', 'x')]),
  'p_ron': ('Ronaldinho', [T('X2', 'X two', 'Artist X', 'x'), T('X3', 'X three', 'Artist X', 'x')]),
  'p_bus': ('Sergio Busquets', [F2]),
  'p_fa': ('Free Agents (Unassigned)', [E, A, G]),
  'p_hold': ('Music Manager Holding', []),
}
writes = []      # every non-GET request
posts = []       # accepted POSTs (playlist id)
fail_once = {'p_yaya'}

def handle(route):
    req = route.request; u = urlparse(req.url)
    if req.method != 'GET':
        writes.append(f'{req.method} {u.path}')
        m = re.match(r'/v1/playlists/([^/]+)/items$', u.path)
        if req.method == 'POST' and m:
            pid = m.group(1)
            if pid in fail_once:
                fail_once.discard(pid)
                return route.fulfill(status=403, json={'error': {'message': 'simulated failure'}})
            uris = json.loads(req.post_data)['uris']; posts.append((pid, uris))
            by = {e['item']['uri']: e for pl in PL.values() for e in pl[1] if e.get('item', {}).get('uri')}
            PL[pid][1].extend(by[x] for x in uris)
            return route.fulfill(status=201, json={'snapshot_id': 's'})
        return route.fulfill(status=500, json={'error': {'message': 'write blocked in test'}})
    path = u.path.replace('/v1', '')
    if path == '/me': return route.fulfill(json={'id': 'chris'})
    if path == '/me/playlists':
        return route.fulfill(json={'items': [{'id': k, 'name': n, 'owner': {'id': 'chris'}, 'public': False,
            'images': [], 'items': {'total': len(es)}} for k, (n, es) in PL.items()], 'next': None})
    m = re.match(r'/playlists/([^/]+)/items', path)
    if m: return route.fulfill(json={'items': PL[m.group(1)][1], 'next': None})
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
    print(('PASS ' if cond else 'FAIL ') + msg); ok = ok and cond

with sync_playwright() as pw:
    b = pw.chromium.launch()
    ctx = b.new_context(viewport={'width': 390, 'height': 844}, device_scale_factor=2, is_mobile=True, has_touch=True)
    ctx.route('https://itsmegazord.github.io/**', serve)
    ctx.route('https://api.spotify.com/**', handle)
    ctx.route('https://accounts.spotify.com/**', lambda r: (writes.append('AUTH ' + r.request.method), r.abort()))
    ctx.route('https://sdk.scdn.co/**', lambda r: r.abort())
    ctx.add_init_script("""localStorage.setItem('mm_token', JSON.stringify({access:'x',refresh:'y',expires:Date.now()+3600e3}));
                           localStorage.setItem('mm_client_id', '"cid"');""")
    pg = ctx.new_page(); errs = []
    pg.on('pageerror', lambda e: errs.append(str(e)))
    pg.on('dialog', lambda d: d.accept())
    pg.goto(BASE); pg.wait_for_selector('#plList .item')
    check(pg.is_visible('#btnOrganize'), 'Organize button on picker')
    pg.click('#btnOrganize'); pg.wait_for_selector('#orgSrcList .item')
    names = pg.eval_on_selector_all('#orgSrcList .item .t', 'els => els.map(e => e.textContent)')
    check(names[:2] == ['Free Agents (Unassigned)', '🥸'], f'Free Agents inbox then 🥸 listed first ({names[:3]})')
    txt = pg.inner_text('#orgSrcList')
    check('Empty emoji playlists' in txt and txt.index('🦍') > txt.index('Empty emoji playlists'), '🦍 shown separately as empty')
    check('Music Manager Holding' not in txt, 'Holding excluded from Organize')
    check('No playlist named' not in txt, 'Free Agents with a longer name is recognized (no false warning)')
    check(txt.index('Review inbox') < txt.index('Emoji playlists'), 'Free Agents shown in its own Review inbox section')
    pg.screenshot(path=str(SHOTS / '1-source.png'))

    pg.click('#orgSrcList .item:has-text("🥸")'); pg.wait_for_selector('#orgList .item')
    pg.click('#orgFilters .chip[data-f=all]')
    rows = {pg.inner_text(f'#orgList .item >> nth={i} >> .t'): pg.inner_text(f'#orgList .item >> nth={i}') for i in range(pg.locator('#orgList .item').count())}
    print(json.dumps(rows, ensure_ascii=False, indent=1))
    check('✓ In Yaya Touré' in rows['Filed Song'], 'already-filed song shows its home')
    check('✓ In Free Agents' in rows['In Inbox'], 'song already in Free Agents counts as having a home')
    check('✓ In Free Agents' in rows['Emoji Only'], 'emoji-only song already in Free Agents counts as having a home')
    check('Possible match' in rows['Song F - 2011 Remaster'], 'unresolved match flagged, not treated as filed')
    check('Local file' in rows['Mixtape'], 'local file flagged')
    check('Unavailable' in rows['Gone Song'], 'unavailable track flagged')
    check(len(rows) == 7, 'duplicate A collapsed into one row')
    summ = pg.inner_text('#orgSummary')
    check('Not ready to retire' in summ, 'retirement check says not ready: ' + summ.replace('\n', ' | '))

    # multi-destination song: pick two, Done
    pg.click('#orgList .item:has-text("Fits Two")'); pg.wait_for_selector('#orgSheet:not(.hidden)')
    sheet = pg.text_content('#orgSheetBody')
    check('Might fit' in sheet and 'Yaya Touré' in sheet and 'Ronaldinho' in sheet, 'multi-fit song suggests Yaya and Ronaldinho')
    check('Free Agents' in sheet, 'Free Agents offered as review inbox')
    pg.screenshot(path=str(SHOTS / '3-sheet.png'))
    pg.click('#orgSheetBody .opt:has-text("Ronaldinho")'); pg.click('#orgSheetBody .opt:has-text("Yaya")')
    pg.click('#btnOrgSheetDone')
    # emoji-only song: open, pick inbox, then CANCEL -> no draft
    pg.click('#orgList .item:has-text("Song F")'); pg.click('#orgSheetBody .opt:has-text("Free Agents")'); pg.click('#btnOrgSheetCancel')
    draft = pg.evaluate("JSON.parse(localStorage.getItem('mm_org_draft_p_moust'))")
    check(draft == {'spotify:track:D': ['p_ron', 'p_yaya']} or sorted(draft.get('spotify:track:D', [])) == ['p_ron', 'p_yaya'] and len(draft) == 1, f'draft holds only confirmed picks: {draft}')
    pg.screenshot(path=str(SHOTS / '2-preview.png'))
    pg.click('#btnOrgBatch'); bt = pg.text_content('#orgBatchBody')
    check('Ronaldinho' in bt and 'nothing is removed' in bt.lower(), 'batch preview lists additions and says copies only')
    check(pg.is_visible('#btnOrgApply'), 'Apply button shown when draft has picks')
    pg.screenshot(path=str(SHOTS / '4-batch.png'))
    # cancel path first: Close then Clear draft must not write
    pg.click('#btnOrgBatchClose'); pg.click('#btnOrgClear')
    check(not writes, f'preview, cancel and clear sent zero writes ({writes})')
    check(pg.evaluate("localStorage.getItem('mm_org_draft_p_moust')") is None, 'Clear draft (cancel) removes local draft')
    # re-pick and APPLY: Ronaldinho succeeds, Yaya fails once
    pg.click('#orgList .item:has-text("Fits Two")')
    pg.click('#orgSheetBody .opt:has-text("Ronaldinho")'); pg.click('#orgSheetBody .opt:has-text("Yaya")'); pg.click('#btnOrgSheetDone')
    pg.click('#btnOrgBatch'); pg.click('#btnOrgApply')
    pg.wait_for_selector('#btnApplyDone:not(.hidden)')
    t1 = pg.inner_text('#v-apply'); print(t1.replace('\n', ' | '))
    check("1 copy didn't go through" in t1 and pg.is_visible('#btnApplyRetry'), 'partial failure reported with Try again')
    d1 = pg.evaluate("JSON.parse(localStorage.getItem('mm_org_draft_p_moust'))")
    check(d1 == {'spotify:track:D': ['p_yaya']}, f'only the failed copy stays in draft ({d1})')
    pg.click('#btnApplyRetry'); pg.wait_for_selector('#btnApplyDone:not(.hidden)')
    t2 = pg.inner_text('#v-apply'); print(t2.replace('\n', ' | '))
    check('Copied 1 song' in t2, 'retry succeeds')
    cnt = lambda pid: sum(1 for e in PL[pid][1] if e['item']['uri'] == 'spotify:track:D')
    check(cnt('p_ron') == 1 and cnt('p_yaya') == 1, 'each destination has the song exactly once (no duplicates)')
    check([p for p, _ in posts] == ['p_ron', 'p_yaya'], f'retry did not re-post to Ronaldinho ({posts})')
    check(all(w.startswith('POST') for w in writes), f'only POST additions, no deletes/renames ({writes})')
    pg.screenshot(path=str(SHOTS / '6-applied.png'))
    pg.click('#btnApplyDone'); pg.wait_for_selector('#orgList .item')
    pg.click('#orgFilters .chip[data-f=all]')
    check('✓ In Yaya Touré, Ronaldinho' in pg.inner_text('#orgList .item:has-text("Fits Two")') or '✓ In Ronaldinho, Yaya Touré' in pg.inner_text('#orgList .item:has-text("Fits Two")'), 'after Done, song shows both new homes (re-read from Spotify)')
    check(pg.evaluate("localStorage.getItem('mm_org_draft_p_moust')") in (None, '{}'), 'draft empty after full success')
    # Free Agents as a source
    pg.click('#btnOrgBack'); pg.wait_for_selector('#orgSrcList .item')
    pg.click('#orgSrcList .item:has-text("Free Agents")'); pg.wait_for_selector('#orgList .item')
    pg.click('#orgFilters .chip[data-f=all]')
    fa_rows = pg.inner_text('#orgList'); fa_sum = pg.inner_text('#orgSummary')
    print(fa_sum.replace('\n', ' | ')); print(fa_rows.replace('\n', ' | '))
    check('1 song already in a playlist' in fa_sum and '2 true free agents' in fa_sum, 'Free Agents source: filed vs true free agents counted')
    check('can leave Free Agents' in fa_rows and 'Free agent: in no playlist yet' in fa_rows, 'Free Agents source: per-song labels')
    pg.click('#orgList .item:has-text("Emoji Only")'); sh = pg.text_content('#orgSheetBody')
    check('Review inbox' not in sh, 'inbox not offered as a destination for its own songs')
    pg.click('#btnOrgSheetCancel')
    pg.screenshot(path=str(SHOTS / '5-freeagents.png'))
    # Swipe flow still works on the same playlist
    pg.click('#btnOrgBack'); pg.click('#btnOrgSrcBack'); pg.wait_for_selector('#plList .item')
    pg.click('#plList .item:has-text("🥸")'); pg.wait_for_selector('.card.top')
    check(pg.is_visible('#btnKeep'), 'existing swipe flow still loads')
    sw = pg.evaluate("document.getElementById('btnApplyDone').onclick === SWIPE_APPLY_BTNS[0] && document.getElementById('btnApplyRetry').onclick === applyChanges")
    check(sw, 'swipe flow Apply/Retry buttons restored after Organize apply')
    check(not pg.locator('#btnMakeTest, #btnCleanTest').count(), 'setup test buttons removed from Settings')
    check(not errs, f'no JS errors ({errs})')
    b.close()
sys.exit(0 if ok else 1)
