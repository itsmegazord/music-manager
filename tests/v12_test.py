# 1.2.0 release checks against a fake Spotify. No real account is touched.
# Run: python3 -I tests/v12_test.py <repo dir> <screenshot dir>
import json, re, sys, pathlib, time
from urllib.parse import urlparse, parse_qs
from playwright.sync_api import sync_playwright

REPO = pathlib.Path(sys.argv[1]); SHOTS = pathlib.Path(sys.argv[2]); SHOTS.mkdir(exist_ok=True)
BASE = 'https://itsmegazord.github.io/music-manager/'

def T(id, name=None, artist=None):
    return {'item': {'type': 'track', 'id': id, 'uri': f'spotify:track:{id}', 'name': name or f'Song {id}',
            'artists': [{'id': 'a' + id, 'name': artist or f'Artist {id}'}], 'album': {'name': 'Album', 'images': [], 'release_date': '2012'},
            'duration_ms': 210000, 'is_playable': True}, 'is_local': False, 'added_at': '2024-01-01T00:00:00Z'}
TR = {x: T(x) for x in 'ABCDEFGH'}
TR['L'] = T('L', 'An Extremely Long Song Title That Keeps Going (feat. Somebody Famous) - 2011 Remastered Deluxe Edition', 'Artist With A Very Long Name, Another Artist, And A Third')

STATE = {}
def reset():
    STATE.clear()
    STATE.update(pl={'p_fa': ['Free Agents', ['E']], 'p_ron': ['Ronaldinho', ['L', 'A', 'B', 'C', 'D']], 'p_yaya': ['Yaya Touré', ['F', 'B']]},
                 snaps={}, mode=None, calls=[], posts=0, user='chris', other={'p_k': ['Kenna Mix', ['G', 'H']]})
    for p in STATE['pl']: STATE['snaps'][p] = 's0'
def bump(pid): STATE['snaps'][pid] = 's' + str(int(STATE['snaps'][pid][1:]) + 1)

def handle(route):
    req = route.request; u = urlparse(req.url); path = u.path.replace('/v1', '')
    STATE['calls'].append(f'{req.method} {path}')
    h = {'access-control-allow-origin': '*'}
    mode = STATE['mode']
    if mode == 'quota-after-post' and STATE['posts'] >= 1:
        return route.fulfill(status=429, headers=h, json={'error': {'status': 429, 'message': 'Too many requests', 'reason': 'QUOTA_EXCEEDED'}})
    m = re.match(r'/playlists/([^/]+)/items$', path)
    if m and req.method == 'POST':
        pid = m.group(1); STATE['posts'] += 1
        uris = json.loads(req.post_data)['uris']
        if mode == 'lost-applied':      # Spotify applies the add, the answer never arrives
            STATE['pl'][pid][1] += [x.split(':')[2] for x in uris]; bump(pid); STATE['mode'] = None
            return route.abort('connectionreset')
        if mode == 'lost-not-applied':
            STATE['mode'] = None; return route.abort('connectionreset')
        if mode == 'post-500':
            STATE['mode'] = None; return route.fulfill(status=502, headers=h, json={'error': {'message': 'bad gateway'}})
        STATE['pl'][pid][1] += [x.split(':')[2] for x in uris]; bump(pid)
        return route.fulfill(status=201, headers=h, json={'snapshot_id': STATE['snaps'][pid]})
    if m and req.method == 'DELETE':
        pid = m.group(1); gone = {i['uri'].split(':')[2] for i in json.loads(req.post_data)['items']}
        STATE['pl'][pid][1] = [x for x in STATE['pl'][pid][1] if x not in gone]; bump(pid)
        return route.fulfill(headers=h, json={'snapshot_id': STATE['snaps'][pid]})
    if path == '/me': return route.fulfill(headers=h, json={'id': STATE['user'], 'display_name': 'Chris Moreno' if STATE['user'] == 'chris' else 'Kenna'})
    if path == '/me/playlists':
        src = STATE['pl'] if STATE['user'] == 'chris' else STATE['other']
        return route.fulfill(headers=h, json={'items': [{'id': pid, 'name': v[0], 'owner': {'id': STATE['user']}, 'public': False, 'images': [],
            'items': {'total': len(v[1])}, 'snapshot_id': STATE['snaps'].get(pid, 's0')} for pid, v in src.items()], 'next': None})
    if m and req.method == 'GET':
        src = STATE['pl'] if m.group(1) in STATE['pl'] else STATE['other']
        return route.fulfill(headers=h, json={'items': [TR[x] for x in src[m.group(1)][1]], 'next': None})
    m2 = re.match(r'/playlists/([^/]+)$', path)
    if m2: return route.fulfill(headers=h, json={'id': m2.group(1), 'name': STATE['pl'][m2.group(1)][0]})
    return route.fulfill(status=404, headers=h, json={'error': {'message': 'nf'}})

def serve(route):
    p = urlparse(route.request.url).path.replace('/music-manager/', '') or 'index.html'
    f = REPO / p
    if not f.exists(): return route.fulfill(status=404, body='')
    ct = {'.js': 'text/javascript', '.css': 'text/css', '.html': 'text/html', '.json': 'application/json', '.png': 'image/png'}.get(f.suffix, 'text/plain')
    route.fulfill(body=f.read_bytes(), headers={'content-type': ct + '; charset=utf-8'})

INIT = """if (!localStorage.getItem('mm_token')) {
  localStorage.setItem('mm_token', JSON.stringify({access:'SECRET_ACCESS',refresh:'SECRET_REFRESH',expires:Date.now()+3600e3,scope:'playlist-read-private'}));
  localStorage.setItem('mm_client_id', '"CLIENTID123"'); localStorage.setItem('mm_kept_confirmed', 'true'); }
window.__csp = []; document.addEventListener('securitypolicyviolation', e => window.__csp.push(e.violatedDirective + ' ' + e.blockedURI));"""

ok = True
def check(c, m):
    global ok; print(('PASS ' if c else 'FAIL ') + m); ok = ok and bool(c)

PW = sync_playwright().start()
def fresh(w=390, h=844, csp=True, init_extra=''):
    b = PW.chromium.launch()
    ctx = b.new_context(service_workers='block', bypass_csp=not csp, viewport={'width': w, 'height': h}, is_mobile=True, has_touch=True, device_scale_factor=2)
    ctx.route('https://itsmegazord.github.io/**', serve)
    ctx.route('https://api.spotify.com/**', handle)
    ctx.route('https://accounts.spotify.com/**', lambda r: r.abort())
    ctx.route('https://sdk.scdn.co/**', lambda r: (STATE['calls'].append('SDK LOAD'), r.abort()))
    ctx.route('https://open.spotify.com/**', lambda r: r.abort())
    ctx.add_init_script(INIT + init_extra)
    pg = ctx.new_page(); errs = []
    pg.on('pageerror', lambda e: errs.append(str(e)))
    pg.on('dialog', lambda d: d.accept())
    return b, pg, errs
def wait_home(pg): pg.wait_for_selector('#plList .pcard', timeout=30000); pg.wait_for_timeout(300)
def open_pl(pg, pid): pg.click(f'.pcard[data-id="{pid}"]'); pg.wait_for_selector('#stack .card.top', timeout=30000); pg.wait_for_timeout(500)
def api_calls(): return [c for c in STATE['calls'] if c != 'SDK LOAD']
def top_title(pg): return pg.inner_text('#stack .card.top .title')

# ---------- 1. CSP enforced: the app's own flows cause no violations ----------
reset()
b, pg, errs = fresh(csp=True)
pg.goto(BASE); wait_home(pg)
pg.screenshot(path=str(SHOTS / 'v12_home.png'))
open_pl(pg, 'p_ron')
pg.screenshot(path=str(SHOTS / 'v12_swipe_long_title.png'))
check('Extremely Long' in top_title(pg), 'long title shows on the card')
box = pg.eval_on_selector('#stack .card.top .title', 'e => [e.scrollWidth, e.clientWidth]')
check(box[0] <= box[1] + 1, f'long title wraps inside the card, no sideways overflow ({box})')
pg.click('#btnSettings') if pg.is_visible('#btnSettings') else None
csp = pg.evaluate('window.__csp')
check(csp == [], f'no Content-Security-Policy violations from the app ({csp})')
check(not errs, f'no JS errors ({errs})')
b.close()

# ---------- 2. Zero requests: cached browsing, silent swiping, undo, library, activity ----------
reset()
b, pg, errs = fresh(csp=False)
pg.goto(BASE); wait_home(pg)
open_pl(pg, 'p_ron'); pg.wait_for_timeout(800)
pg.click('#btnBack'); wait_home(pg)
STATE['calls'].clear(); pg.reload(); wait_home(pg)
home_calls = api_calls()
check(home_calls == ['GET /me/playlists'], f'a fresh launch asks Spotify once for the playlist list ({home_calls})')
STATE['calls'].clear()
pg.click('#btnSettings'); pg.select_option('#optSound', 'silent'); pg.click('#btnCloseSheet')
open_pl(pg, 'p_ron')
check(api_calls() == [], f'opening an unchanged saved playlist: zero Spotify requests ({api_calls()})')
check('SDK LOAD' not in STATE['calls'], 'silent mode never loads the Spotify player')
check(pg.is_hidden('#btnPlay'), 'silent mode hides the play button')
t1 = top_title(pg)
pg.click('#btnKeep'); pg.wait_for_timeout(400); pg.click('#btnRemove'); pg.wait_for_timeout(400); pg.click('#btnSkip'); pg.wait_for_timeout(400)
pg.click('#btnUndo'); pg.wait_for_timeout(400); pg.click('#btnUndo'); pg.wait_for_timeout(400)
check(api_calls() == [], f'silent swiping and local undo: zero Spotify requests ({api_calls()})')
check('Song A' in top_title(pg), f'undo returns to the right card ({top_title(pg)[:30]})')
pg.screenshot(path=str(SHOTS / 'v12_swipe_silent.png'))
pg.click('#btnRemove'); pg.wait_for_timeout(400); pg.click('#btnKeep'); pg.wait_for_timeout(400)   # A remove, B keep
pg.click('#btnBack'); pg.wait_for_timeout(600)
check(api_calls() == [], f'returning Home within two minutes: zero requests ({api_calls()})')
pg.screenshot(path=str(SHOTS / 'v12_home_after.png'))
dash = pg.inner_text('.dash')
check('continue' in dash.lower() and 'Ronaldinho' in dash, 'Home offers one Continue action for where you stopped')
check('to apply' in dash, 'Home shows pending changes')
pg.click('#tabbar [data-tab=library]'); pg.wait_for_timeout(400)
check('Song A' in pg.inner_text('#libList'), 'Library lists saved songs')
pg.fill('#libSearch', 'artist b'); pg.wait_for_timeout(300)
lib = pg.inner_text('#libList')
check('Song B' in lib and 'Song A' not in lib, 'Library search filters by artist')
check('Yaya' in lib, 'Library shows which playlists a song is in')
pg.fill('#libSearch', ''); pg.click('#libFilters [data-f=heard]'); pg.wait_for_timeout(200)
check('Song A' in pg.inner_text('#libList'), 'Heard filter lists songs you judged')
pg.screenshot(path=str(SHOTS / 'v12_library.png'))
pg.click('#tabbar [data-tab=activity]'); pg.wait_for_timeout(400)
act = pg.inner_text('#actBody')
check('Ronaldinho' in act and 'to remove' in act, 'Activity lists unapplied decisions per playlist')
check('requests today' in act, 'Activity shows Spotify usage counts')
pg.screenshot(path=str(SHOTS / 'v12_activity.png'))
check(api_calls() == [], f'Library and Activity: zero Spotify requests ({api_calls()})')
# decisions survive a restart
pg.reload(); wait_home(pg)
s = pg.evaluate("JSON.parse(localStorage.getItem('mm_session_p_ron'))")
check(s['decisions'].get('spotify:track:A') == 'remove' and s['decisions'].get('spotify:track:L') == 'keep', 'pending decisions survive an app restart')
# heard-before badge in another playlist
STATE['calls'].clear(); open_pl(pg, 'p_yaya')
pg.wait_for_timeout(300)
check('Heard before' not in pg.inner_text('#stack .card.top'), 'a song never judged has no Heard badge')
pg.click('#btnSkip'); pg.wait_for_timeout(400)   # F skipped -> B is next
check('Heard before · kept in Ronaldinho' in pg.inner_text('#stack .card.top'), 'a song kept elsewhere shows Heard before, kept in Ronaldinho')
check(not pg.evaluate("S.decisions['spotify:track:B']"), 'hearing it before does not decide it here')
pg.screenshot(path=str(SHOTS / 'v12_heard_badge.png'))
check(not errs, f'no JS errors ({errs})')
b.close()

# ---------- 3. Lost answer to an add that Spotify DID apply: no duplicate, source removed only after verify ----------
reset()
b, pg, errs = fresh(csp=False)
pg.goto(BASE); wait_home(pg); open_pl(pg, 'p_ron')
pg.click('#btnKeep'); pg.wait_for_timeout(350); pg.click('#btnRemove'); pg.wait_for_timeout(350)  # L keep, A remove
STATE['mode'] = 'lost-applied'; STATE['posts'] = 0; STATE['calls'].clear()
pg.click('#btnReview'); pg.click('#btnApply'); pg.wait_for_selector('#btnApplyDone:not(.hidden)', timeout=30000)
check(STATE['posts'] == 1, f'the add whose answer was lost was not sent again ({STATE["posts"]} adds)')
check(STATE['pl']['p_fa'][1].count('A') == 1, f'no duplicate in Free Agents ({STATE["pl"]["p_fa"][1]})')
check('A' not in STATE['pl']['p_ron'][1], 'after re-reading Spotify the copy was confirmed, then A left Ronaldinho')
seq = [c for c in STATE['calls'] if 'p_fa' in c or 'p_ron' in c]
ip = seq.index('POST /playlists/p_fa/items'); idel = seq.index('DELETE /playlists/p_ron/items')
check(any(c == 'GET /playlists/p_fa/items' for c in seq[ip + 1:idel]), 'Free Agents was re-read between the lost add and the removal')
j = pg.evaluate("JSON.parse(localStorage.getItem('mm_journal'))")
check(j and j[-1]['kind'] == 'apply' and j[-1]['status'] == 'done', f'journal records the run as done ({j[-1]["status"] if j else None})')
b.close()

# ---------- 4. Lost answer to an add Spotify did NOT apply: nothing removed, retry adds once ----------
reset()
b, pg, errs = fresh(csp=False)
pg.goto(BASE); wait_home(pg); open_pl(pg, 'p_ron')
pg.click('#btnKeep'); pg.wait_for_timeout(350); pg.click('#btnRemove'); pg.wait_for_timeout(350)
STATE['mode'] = 'lost-not-applied'; STATE['posts'] = 0
pg.click('#btnReview'); pg.click('#btnApply'); pg.wait_for_selector('#btnApplyDone:not(.hidden)', timeout=30000)
check(STATE['posts'] == 1, f'no blind retry of the add ({STATE["posts"]})')
check('A' in STATE['pl']['p_ron'][1], 'the song stays in Ronaldinho because its copy is not confirmed')
check(pg.is_visible('#btnApplyRetry'), 'Try again is offered')
pg.click('#btnApplyRetry'); pg.wait_for_selector('#btnApplyDone:not(.hidden)', timeout=30000); pg.wait_for_timeout(300)
check(STATE['pl']['p_fa'][1].count('A') == 1 and 'A' not in STATE['pl']['p_ron'][1], f'retry: copied once, then removed ({STATE["pl"]["p_fa"][1]})')
b.close()

# ---------- 5. Spotify 502 on an add: not retried; quota mid-apply: stops, source intact ----------
reset()
b, pg, errs = fresh(csp=False)
pg.goto(BASE); wait_home(pg); open_pl(pg, 'p_ron')
pg.click('#btnKeep'); pg.wait_for_timeout(350); pg.click('#btnRemove'); pg.wait_for_timeout(350)
STATE['mode'] = 'post-500'; STATE['posts'] = 0
pg.click('#btnReview'); pg.click('#btnApply'); pg.wait_for_selector('#btnApplyDone:not(.hidden)', timeout=60000)
check(STATE['posts'] == 1, f'a 5xx on an add is not retried blindly ({STATE["posts"]})')
check('A' in STATE['pl']['p_ron'][1], 'source untouched after the failed add')
pg.click('#btnApplyDone')
STATE['mode'] = 'quota-after-post'; STATE['posts'] = 1; STATE['calls'].clear()
pg.click('#btnReview'); pg.click('#btnApply'); pg.wait_for_selector('#btnApplyDone:not(.hidden)', timeout=30000)
n = len(STATE['calls'])
check(n == 1, f'quota hit mid-apply: exactly one request, then the app stops asking ({STATE["calls"]})')
check('A' in STATE['pl']['p_ron'][1], 'quota mid-apply: nothing removed')
pg.wait_for_timeout(1500)
check(len(STATE['calls']) == n, 'no retry storm afterwards')
pg.click('#btnApplyDone'); pg.click('#btnBack'); pg.wait_for_timeout(800)
check('paused' in pg.inner_text('.syncline').lower(), f'Home shows Spotify is paused ({pg.inner_text(".syncline")})')
pg.screenshot(path=str(SHOTS / 'v12_home_paused.png'))
b.close()

# ---------- 6. Interrupted run shows in Activity; Finish safely reopens the review ----------
reset()
b, pg, errs = fresh(csp=False)
pg.goto(BASE); wait_home(pg); open_pl(pg, 'p_ron')
pg.click('#btnRemove'); pg.wait_for_timeout(350)
pg.evaluate("""localStorage.setItem('mm_journal', JSON.stringify([{id:'x1',kind:'apply',title:'Applying',pid:'p_ron',name:'Ronaldinho',
  at:Date.now()-600000,beat:Date.now()-600000,status:'running',steps:['Free Agents: 1 of 1 copied.']}]))""")
pg.click('#btnBack'); pg.reload(); wait_home(pg)
check("didn't finish" in pg.inner_text('.dash'), 'Home warns about a run that did not finish')
pg.click('#tabbar [data-tab=activity]'); pg.wait_for_timeout(300)
check('Finish safely' in pg.inner_text('#actBody'), 'Activity offers Finish safely')
pg.screenshot(path=str(SHOTS / 'v12_activity_interrupted.png'))
STATE['calls'].clear()
pg.click('[data-finish=x1]'); pg.wait_for_selector('#v-review.active', timeout=10000)
check(not any(c.startswith(('POST', 'DELETE')) for c in STATE['calls']), 'Finish safely changes nothing until you confirm')
# diagnostics: no secrets or names
d = pg.evaluate('diagnosticsText()')
bad = [x for x in ('SECRET_ACCESS', 'SECRET_REFRESH', 'CLIENTID123', 'chris', 'Chris', 'Ronaldinho', 'Song ', 'spotify:track', 'p_ron') if x in d]
check(not bad, f'diagnostics export has no tokens, IDs or names ({bad})')
check('"requests"' in d and 'todayByOperation' in d, 'diagnostics export has request counts by operation')
check(not errs, f'no JS errors ({errs})')
b.close()

# ---------- 7. Data from 1.1.2 is kept (migration) ----------
reset()
OLD = """if (!localStorage.getItem('mm_migr')) { localStorage.setItem('mm_migr','1');
 localStorage.setItem('mm_settings', JSON.stringify({autoplay:false,start:0.5,goal:10}));
 localStorage.setItem('mm_session_p_ron', JSON.stringify({pid:'p_ron',name:'Ronaldinho',tracks:[
   {uri:'spotify:track:L',id:'L',name:'x',artist:'y',copies:1},{uri:'spotify:track:A',id:'A',name:'Song A',artist:'Artist A',copies:1},
   {uri:'spotify:track:B',id:'B',name:'Song B',artist:'Artist B',copies:1},{uri:'spotify:track:C',id:'C',name:'Song C',artist:'Artist C',copies:1},
   {uri:'spotify:track:D',id:'D',name:'Song D',artist:'Artist D',copies:1}],
   index:2,decisions:{'spotify:track:L':'keep','spotify:track:A':'remove'},history:['spotify:track:L','spotify:track:A'],applied:{},created:1,snap:'s0'}));
 localStorage.setItem('mm_stats', JSON.stringify({days:{}})); localStorage.setItem('mm_removed_log', JSON.stringify([{uri:'spotify:track:Z',name:'Old',artist:'Gone',at:'2026-12-06T00:00:00Z'}])); }"""
b, pg, errs = fresh(csp=False, init_extra=OLD)
pg.goto(BASE); wait_home(pg)
open_pl(pg, 'p_ron')
check('Song B' in top_title(pg), 'a 1.1.2 session resumes at the same song')
s = pg.evaluate("JSON.parse(localStorage.getItem('mm_session_p_ron'))")
check(s['decisions'].get('spotify:track:A') == 'remove', '1.1.2 decisions kept')
st = pg.evaluate("JSON.parse(localStorage.getItem('mm_settings'))")
check(st['goal'] == 10 and st['start'] == 0.5 and st['autoplay'] is False, f'1.1.2 settings kept ({st})')
check(pg.evaluate("settings.sound") == 'full', 'new sound setting defaults to Full songs')
pg.click('#btnBack'); pg.wait_for_timeout(400); pg.click('#btnSettings'); pg.wait_for_timeout(200)
check(re.search(r'Recently deleted\s*\(?1\)?', pg.inner_text('#btnDeleted')), 'Recently deleted list kept')
check(not errs, f'no JS errors ({errs})')
b.close()

# ---------- 8. Accessibility + small screen ----------
reset()
b, pg, errs = fresh(375, 667, csp=False)
pg.goto(BASE); wait_home(pg)
pg.screenshot(path=str(SHOTS / 'v12_home_se.png'))
small = pg.evaluate("""() => [...document.querySelectorAll('#v-picker.active button, #tabbar button')].filter(e => e.offsetParent)
   .map(e => { const r = e.getBoundingClientRect(); return [e.id || e.className || e.textContent.trim().slice(0, 12), Math.round(r.width), Math.round(r.height)]; })
   .filter(([, w, h]) => w < 44 || h < 40)""")
check(small == [], f'Home and tab bar buttons are big enough to tap ({small})')
open_pl(pg, 'p_ron')
pg.screenshot(path=str(SHOTS / 'v12_swipe_se.png'))
small = pg.evaluate("""() => [...document.querySelectorAll('#v-swipe .actions button, #v-swipe .player button, #btnBack, #btnReview')].filter(e => e.offsetParent)
   .map(e => { const r = e.getBoundingClientRect(); return [e.id, Math.round(r.width), Math.round(r.height)]; }).filter(([, w, h]) => w < 44 || h < 40)""")
check(small == [], f'swipe controls are big enough to tap ({small})')
unnamed = pg.evaluate("""() => [...document.querySelectorAll('button')].filter(e => e.offsetParent && !(e.getAttribute('aria-label') || e.textContent.trim())).map(e => e.id)""")
check(unnamed == [], f'every visible button has a name for VoiceOver ({unnamed})')
vis = pg.evaluate("""() => { const r = document.getElementById('btnKeep').getBoundingClientRect(); return r.bottom <= innerHeight && r.top > innerHeight * 0.6; }""")
check(vis, 'Keep and Remove sit in the bottom third, in thumb reach, on a small phone')
check(not errs, f'no JS errors ({errs})')
b.close()

# ---------- 9. Preview mode: no Web API playback calls ----------
reset()
b, pg, errs = fresh(csp=False)
pg.goto(BASE); wait_home(pg)
pg.click('#btnSettings'); pg.select_option('#optSound', 'preview'); pg.click('#btnCloseSheet')
STATE['calls'].clear(); open_pl(pg, 'p_ron'); pg.click('#btnPlay'); pg.wait_for_timeout(500); pg.click('#btnKeep'); pg.wait_for_timeout(500)
check(not any('/me/player' in c for c in STATE['calls']) and 'SDK LOAD' not in STATE['calls'], f'preview mode: no player, no playback requests ({STATE["calls"]})')
check(pg.evaluate("JSON.parse(localStorage.getItem('mm_settings')).sound") == 'preview', 'sound mode is remembered')
check(pg.get_attribute('#lnkSpotify', 'href').startswith('https://open.spotify.com/track/'), 'Open in Spotify links to the song on the card')
b.close()

# ---------- 10. Two Spotify accounts on one phone: nothing leaks between them ----------
reset()
b, pg, errs = fresh(csp=False)
pg.goto(BASE); wait_home(pg); open_pl(pg, 'p_ron')
pg.click('#btnKeep'); pg.wait_for_timeout(350); pg.click('#btnRemove'); pg.wait_for_timeout(350)
pg.evaluate("""localStorage.setItem('mm_removed_log', JSON.stringify([{uri:'spotify:track:Z',name:'Chris Deleted Song',artist:'X',at:new Date().toISOString(),user:'chris'}]));
  localStorage.setItem('mm_del_queue', JSON.stringify({'spotify:track:C':{from:'p_ron',fromName:'Ronaldinho',name:'Song C',artist:'Artist C',at:1}}));
  localStorage.setItem('mm_journal', JSON.stringify([{id:'j1',kind:'apply',pid:'p_ron',name:'Ronaldinho',at:1,beat:1,status:'running',steps:[]}]));""")
pg.click('#btnBack'); wait_home(pg)
check('chris' == pg.evaluate("JSON.parse(localStorage.getItem('mm_account_first'))"), 'the first account after the update owns the older data')
# Kenna logs in on the same phone (a login clears the remembered profile, as handleRedirect does)
STATE['user'] = 'kenna'; pg.evaluate("localStorage.removeItem('mm_me')"); pg.reload(); pg.wait_for_selector('#plList .pcard', timeout=30000); pg.wait_for_timeout(400)
home = pg.inner_text('#plList')
check('Kenna Mix' in home and 'Ronaldinho' not in home, f'the second account sees only its own playlists')
check("didn't finish" not in home, "the other account's interrupted run is not shown")
stats = pg.inner_text('.stats3')
check('0\nto apply' in stats and '0\nfinal review' in stats, f'no pending changes or final review from the other account ({stats!r})')
pg.click('#btnSettings'); pg.wait_for_timeout(200)
check(pg.inner_text('#btnDeleted').strip() == 'Recently deleted', 'Recently deleted shows nothing from the other account')
pg.click('#btnDeleted'); check('Chris Deleted Song' not in pg.inner_text('#deletedList'), 'the other account cannot Put back those songs')
pg.click('#btnDeletedClose')
pg.click('#tabbar [data-tab=library]'); pg.wait_for_timeout(300)
lib = pg.inner_text('#libList')
check('Song A' not in lib and 'Extremely Long' not in lib, 'Library shows nothing from the other account')
pg.click('#tabbar [data-tab=activity]'); pg.wait_for_timeout(300)
act = pg.inner_text('#actBody')
check('Ronaldinho' not in act and 'Finish safely' not in act, 'Activity shows nothing from the other account')
# Chris logs back in: everything is still there
STATE['user'] = 'chris'; pg.evaluate("localStorage.removeItem('mm_me')"); pg.reload(); wait_home(pg)
home = pg.inner_text('#plList')
check("didn't finish" in home and 'Ronaldinho' in home, 'back on the first account, its data is all there')
pg.click('#btnSettings'); check(re.search(r'Recently deleted\s*\(?1\)?', pg.inner_text('#btnDeleted')), 'and its Recently deleted list')
pg.click('#btnCloseSheet')
# a pause during a login switch never shows the other account's saved playlists
STATE['user'] = 'kenna'; pg.evaluate("localStorage.removeItem('mm_me'); localStorage.setItem('mm_rateLimitUntil', String(Date.now()+1800e3))"); pg.reload()
pg.wait_for_timeout(2500)
check('Ronaldinho' not in pg.inner_text('#plList'), 'during a pause right after a different login, the saved list of the other account is not shown')
check(not errs, f'no JS errors ({errs})')
b.close()

# ---------- 11. An update can't cut off a running change ----------
reset()
b, pg, errs = fresh(csp=False)
pg.goto(BASE); wait_home(pg); open_pl(pg, 'p_ron')
pg.click('#btnRemove'); pg.wait_for_timeout(350)
pg.evaluate("journalBegin('apply', 'test', {}); document.getElementById('updateBar').classList.remove('hidden')")
url = pg.url; pg.click('#btnUpdate'); pg.wait_for_timeout(600)
check(pg.url == url and 'Reload when they finish' in pg.inner_text('#toast'), 'Reload is refused while changes are being applied')
pg.evaluate("journalEnd('done', 'x')"); pg.click('#btnUpdate'); pg.wait_for_load_state(); wait_home(pg)
s = pg.evaluate("JSON.parse(localStorage.getItem('mm_session_p_ron'))")
check(s['decisions'].get('spotify:track:L') == 'remove', 'after the update reload, unapplied decisions are still there')
b.close()

# ---------- 12. Backup has no credentials; Erase removes everything on the phone ----------
reset()
b, pg, errs = fresh(csp=False)
pg.goto(BASE); wait_home(pg)
bk = pg.evaluate("makeBackup(() => {}).then(d => JSON.stringify(d))")
check(not any(x in bk for x in ('SECRET_ACCESS', 'SECRET_REFRESH', 'CLIENTID123')), 'backup file contains no login or app ID')
d = json.loads(bk)
check(sorted(p['id'] for p in d['playlists']) == ['p_fa', 'p_ron', 'p_yaya'] and all(s.get('uri') for p in d['playlists'] for s in p['songs']),
      'backup lists every owned playlist with every song link (enough to rebuild them)')
pg.evaluate("localStorage.setItem('mm_session_p_ron', '{}'); localStorage.setItem('mm_removed_log', '[]'); localStorage.setItem('mm_journal', '[]')")
pg.click('#btnSettings')
with pg.expect_navigation(): pg.click('#btnErase')
pg.wait_for_timeout(800)
left = sorted(pg.evaluate("Object.keys(localStorage).filter(k => k.startsWith('mm_'))"))
# the test's own setup puts back a fake login on every page load; nothing else may survive
check(set(left) <= {'mm_token', 'mm_client_id', 'mm_kept_confirmed', 'mm_owned', 'mm_owned_user', 'mm_me', 'mm_account_first', 'mm_synced_at', 'mm_diag', 'mm_owned_all', 'mm_heard_backfill_chris'} and not {'mm_session_p_ron', 'mm_removed_log', 'mm_journal'} & set(left),
      f'Erase removes the app\'s data on this phone ({left})')
check(not errs, f'no JS errors ({errs})')
b.close()

PW.stop()
print('ALL PASS' if ok else 'SOME FAILED'); sys.exit(0 if ok else 1)
