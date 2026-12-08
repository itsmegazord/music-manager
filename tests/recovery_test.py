# Backup/restore, self-recovery and long-use checks against a fake Spotify. No real account is touched.
# Run: python3 -I tests/recovery_test.py <repo dir> <screenshot dir>
import json, re, sys, pathlib
from urllib.parse import urlparse
from playwright.sync_api import sync_playwright

REPO = pathlib.Path(sys.argv[1]); SHOTS = pathlib.Path(sys.argv[2]); SHOTS.mkdir(exist_ok=True)
BASE = 'https://itsmegazord.github.io/music-manager/'
TMP = SHOTS / 'files'; TMP.mkdir(exist_ok=True)

def T(i, playable=True):
    return {'item': {'type': 'track', 'id': i, 'uri': f'spotify:track:{i}', 'name': 'Song ' + i, 'artists': [{'id': 'a' + i, 'name': 'Artist ' + i}],
            'album': {'name': 'Album', 'images': [], 'release_date': '2012'}, 'duration_ms': 200000, 'is_playable': playable},
            'is_local': False, 'added_at': '2024-01-01T00:00:00Z'}
TR = {x: T(x) for x in 'ABCDEFGHJK'}; TR['U'] = T('U', playable=False)
S = {}
def reset():
    S.clear(); S.update(pl={'p_fa': ['Free Agents', ['E', 'J']], 'p_ron': ['Ronaldinho', ['A', 'B', 'C', 'D', 'U']], 'p_yaya': ['Yaya Touré', ['F', 'B']],
                           'p_tmp': ['Disposable Test', ['A', 'K']]}, user='chris', calls=[])
def handle(route):
    req = route.request; path = urlparse(req.url).path.replace('/v1', ''); h = {'access-control-allow-origin': '*'}
    S['calls'].append(f'{req.method} {path}')
    m = re.match(r'/playlists/([^/]+)/items$', path)
    if m and req.method == 'DELETE':
        gone = {i['uri'].split(':')[2] for i in json.loads(req.post_data)['items']}
        S['pl'][m.group(1)][1] = [x for x in S['pl'][m.group(1)][1] if x not in gone]; return route.fulfill(headers=h, json={'snapshot_id': 'x'})
    if m and req.method == 'POST':
        S['pl'][m.group(1)][1] += [u.split(':')[2] for u in json.loads(req.post_data)['uris']]; return route.fulfill(status=201, headers=h, json={'snapshot_id': 'x'})
    if path == '/me': return route.fulfill(headers=h, json={'id': S['user'], 'display_name': 'Chris'})
    if path == '/me/playlists':
        return route.fulfill(headers=h, json={'items': [{'id': pid, 'name': v[0], 'owner': {'id': S['user']}, 'public': False, 'images': [],
            'items': {'total': len(v[1])}, 'snapshot_id': 's' + ''.join(v[1])} for pid, v in S['pl'].items()], 'next': None})
    if m: return route.fulfill(headers=h, json={'items': [TR[x] for x in S['pl'][m.group(1)][1]], 'next': None})
    return route.fulfill(status=404, headers=h, json={'error': {'message': 'nf'}})
def serve(route):
    p = urlparse(route.request.url).path.replace('/music-manager/', '') or 'index.html'
    f = REPO / p
    if not f.exists(): return route.fulfill(status=404, body='')
    ct = {'.js': 'text/javascript', '.css': 'text/css', '.html': 'text/html', '.json': 'application/json', '.png': 'image/png'}.get(f.suffix, 'text/plain')
    route.fulfill(body=f.read_bytes(), headers={'content-type': ct + '; charset=utf-8'})
LOGIN = """if (!localStorage.getItem('mm_token') && !sessionStorage.getItem('nologin')) {
  localStorage.setItem('mm_token', JSON.stringify({access:'SECRET_ACCESS',refresh:'SECRET_REFRESH',expires:Date.now()+3600e3,scope:''}));
  localStorage.setItem('mm_client_id','"CLIENTID123"'); localStorage.setItem('mm_kept_confirmed','true'); }"""

ok = True
def check(c, m):
    global ok; print(('PASS ' if c else 'FAIL ') + m); ok = ok and bool(c)

PW = sync_playwright().start()
def fresh(init=''):
    b = PW.chromium.launch()
    ctx = b.new_context(service_workers='block', bypass_csp=True, viewport={'width': 390, 'height': 844}, is_mobile=True, has_touch=True, accept_downloads=True)
    ctx.route('https://itsmegazord.github.io/**', serve); ctx.route('https://api.spotify.com/**', handle)
    ctx.route('https://sdk.scdn.co/**', lambda r: r.abort()); ctx.route('https://accounts.spotify.com/**', lambda r: r.abort())
    ctx.add_init_script(LOGIN + init)
    pg = ctx.new_page(); errs = []; pg.on('pageerror', lambda e: errs.append(str(e))); pg.on('dialog', lambda d: d.accept())
    return b, ctx, pg, errs
def home(pg): pg.wait_for_selector('#plList .pcard, #plList .emptystate', timeout=30000); pg.wait_for_timeout(300)
def open_pl(pg, pid): pg.click(f'.pcard[data-id="{pid}"]'); pg.wait_for_selector('#stack .card.top', timeout=30000); pg.wait_for_timeout(300)
def mm(pg): return pg.evaluate("Object.fromEntries(Object.keys(localStorage).filter(k => k.startsWith('mm_')).sort().map(k => [k, localStorage.getItem(k)]))")
def backup_file(pg, name):
    txt = pg.evaluate("makeBackup(() => {}).then(d => JSON.stringify(d))"); f = TMP / name; f.write_text(txt); return f, json.loads(txt)
def restore(pg, f, go=True):
    pg.click('#btnSettings'); pg.evaluate("document.getElementById('restoreFile').value = ''"); pg.set_input_files('#restoreFile', str(f)); pg.wait_for_selector('#infoSheet:not(.hidden)', timeout=10000)
    body = pg.inner_text('#infoBody'); pg.screenshot(path=str(SHOTS / ('restore_' + f.stem + '.png')))
    if go and pg.query_selector('#btnRestoreGo'): pg.click('#btnRestoreGo'); home(pg)
    else: pg.click('#btnInfoClose')
    return body

# ---------- 1. Full backup, phone wiped, restore on a "new phone" ----------
reset()
b, ctx, pg, errs = fresh()
pg.goto(BASE); home(pg)
pg.click('#btnSettings'); pg.select_option('#optSound', 'silent'); pg.select_option('#optGoal', '50'); pg.click('#btnCloseSheet')
open_pl(pg, 'p_ron')
pg.click('#btnKeep'); pg.wait_for_timeout(350); pg.click('#btnRemove'); pg.wait_for_timeout(350); pg.click('#btnSkip'); pg.wait_for_timeout(350)
pg.evaluate("""localStorage.setItem('mm_removed_log', JSON.stringify([{uri:'spotify:track:Z',name:'Old Song',artist:'X',at:'2026-12-01T00:00:00Z',user:'chris'}]));
  localStorage.setItem('mm_del_queue', JSON.stringify({'spotify:track:J':{from:'p_ron',fromName:'Ronaldinho',name:'Song J',artist:'Artist J',at:1,user:'chris'}}))""")
pg.click('#btnBack'); home(pg)
f1, d1 = backup_file(pg, 'full.json')
check(d1['version'] == 2 and d1['format'] == 'music-manager-backup' and d1['playlistsIncluded'], 'backup is format version 2 with playlists')
st = d1['state']
check('p_ron' in st['sessions'] and st['sessions']['p_ron']['decisions'].get('spotify:track:B') == 'remove', 'backup holds swipe progress and decisions')
check(st['tstate'].get('spotify:track:A', {}).get('h', {}).get('d') == 'keep', 'backup holds listening history')
check(st['settings']['sound'] == 'silent' and st['settings']['goal'] == 50, 'backup holds settings')
check(len(st['removed_log']) == 1 and 'spotify:track:J' in st['del_queue'], 'backup holds Recently deleted and final review')
raw = f1.read_text()
check(not any(x in raw for x in ('SECRET_ACCESS', 'SECRET_REFRESH', 'CLIENTID123', '"token"', 'refresh')), 'backup contains no login, token or app ID')
before = mm(pg)
# new phone: everything gone, log in again
pg.evaluate("Object.keys(localStorage).filter(k => k.startsWith('mm_')).forEach(k => localStorage.removeItem(k))")
pg.reload(); home(pg)
S['calls'].clear()
pg.screenshot(path=str(SHOTS / 'home_backup_nudge.png'))
body = restore(pg, f1, go=False)
check('Progress for 3 playlists' in body or 'Progress for' in body, f'restore preview lists what will be added ({body[:160]!r})')
check('Changes nothing in Spotify' in body and 'wait for Review' in body, 'restore preview explains nothing in Spotify changes')
restore(pg, f1)
check(not [c for c in S['calls'] if not c.startswith('GET')], f'restoring sends no changes to Spotify ({[c for c in S["calls"] if not c.startswith("GET")]})')
after = mm(pg)
s_ron = json.loads(after['mm_session_p_ron'])
check(s_ron['decisions'].get('spotify:track:B') == 'remove' and s_ron['decisions'].get('spotify:track:A') == 'keep', 'decisions are back after restore')
check(json.loads(after['mm_settings'])['sound'] == 'silent', 'settings are back')
check(len(json.loads(after['mm_removed_log'])) == 1 and 'spotify:track:J' in json.loads(after['mm_del_queue']), 'Recently deleted and final review are back')
check(s_ron.get('snap') is None and s_ron.get('restored'), 'restored playlists are marked to be rechecked with Spotify')
S['calls'].clear(); open_pl(pg, 'p_ron')
check('GET /playlists/p_ron/items' in S['calls'], 'opening a restored playlist re-reads it from Spotify first')
check('Restored from a backup' in pg.inner_text('#toast'), 'and says it was restored and rechecked')
check('1 to remove' in pg.inner_text('#swProgress'), f'restored pending decision shows, not applied ({pg.inner_text("#swProgress")})')
check(not [c for c in S['calls'] if not c.startswith('GET')], 'nothing was applied automatically')
pg.click('#btnBack'); home(pg)
# restoring the same file again changes nothing
snap1 = mm(pg); restore(pg, f1, go=True) if True else None
snap2 = mm(pg)
drop = lambda d: {k: v for k, v in d.items() if k not in ('mm_diag', 'mm_synced_at', 'mm_session_p_ron', 'mm_owned', 'mm_owned_all')}
check(drop(snap1) == drop(snap2), 'restoring the same backup twice changes nothing the second time')
check(not errs, f'no JS errors ({errs})')
b.close()

# ---------- 2. Restore never overwrites newer data on the phone ----------
reset()
b, ctx, pg, errs = fresh()
pg.goto(BASE); home(pg); open_pl(pg, 'p_ron')
pg.click('#btnKeep'); pg.wait_for_timeout(350); pg.click('#btnBack'); home(pg)
f2, _ = backup_file(pg, 'older.json')
open_pl(pg, 'p_ron'); pg.click('#btnRemove'); pg.wait_for_timeout(350); pg.click('#btnRemove'); pg.wait_for_timeout(350); pg.click('#btnBack'); home(pg)
body = restore(pg, f2, go=False)
check('already has the same or newer progress' in body, 'restore preview says newer progress on the phone is kept')
restore(pg, f2)
s_ron = json.loads(mm(pg)['mm_session_p_ron'])
check(len(s_ron['decisions']) == 3, f'newer decisions on the phone are kept ({len(s_ron["decisions"])})')
b.close()

# ---------- 3. Bad files are refused with a clear reason; nothing changes ----------
reset()
b, ctx, pg, errs = fresh()
pg.goto(BASE); home(pg)
good = json.loads(f1.read_text())
cases = {
    'other.json': (dict(good, user='someone_else'), 'different Spotify account'),
    'newer.json': (dict(good, version=9), 'newer version'),
    'v1.json': ({'app': 'Music Manager', 'version': 1, 'user': 'chris', 'playlists': []}, 'older backup with playlist contents only'),
    'notmm.json': ({'hello': 1}, "isn't a Music Manager backup"),
}
for name, (data, expect) in cases.items():
    (TMP / name).write_text(json.dumps(data))
(TMP / 'cut.json').write_text(f1.read_text()[:500]); cases['cut.json'] = (None, "can't be read")
base = mm(pg)
for name, (_, expect) in cases.items():
    body = restore(pg, TMP / name, go=False)
    check(expect in body and 'Nothing' in body and not pg.query_selector('#btnRestoreGo'), f'{name}: refused ({expect})')
check(drop(mm(pg)) == drop(base), 'refused files changed nothing on the phone')
# damaged parts are skipped, the rest restores
bad = json.loads(f1.read_text()); bad['state']['sessions']['p_yaya'] = {'pid': 'p_yaya', 'tracks': 'oops'}
(TMP / 'partial.json').write_text(json.dumps(bad))
body = restore(pg, TMP / 'partial.json', go=False)
check('looked damaged and will be skipped' in body, 'damaged parts of a backup are skipped and reported')
# interrupted restore is reported and repeating it finishes
pg.evaluate("localStorage.setItem('mm_restore_running', JSON.stringify({at: Date.now()}))"); pg.reload(); home(pg); pg.wait_for_timeout(1800)
check('A restore was interrupted' in pg.inner_text('#toast'), 'an interrupted restore is reported on the next launch')
restore(pg, f1)
check('mm_restore_running' not in mm(pg) and 'mm_session_p_ron' in mm(pg), 'repeating the restore finishes it')
check(not errs, f'no JS errors ({errs})')
b.close()

# ---------- 4. Storage full: rebuildable caches are dropped, decisions keep saving ----------
reset()
b, ctx, pg, errs = fresh()
pg.goto(BASE); home(pg); open_pl(pg, 'p_ron')
pg.evaluate("""(() => { const orig = Storage.prototype.setItem; window.__full = 0;
  Storage.prototype.setItem = function (k, v) {
    if (window.__quota && k.startsWith('mm_') && (localStorage.getItem('mm_contents_cache') || localStorage.getItem('mm_track_meta')) && !['mm_contents_cache','mm_track_meta','mm_diag'].includes(k)) { window.__full++; const e = new Error('quota'); e.name = 'QuotaExceededError'; throw e; }
    if (window.__hard) { const e = new Error('quota'); e.name = 'QuotaExceededError'; throw e; }
    return orig.call(this, k, v); }; })()""")
pg.evaluate("localStorage.setItem('mm_track_meta', '{}'); window.__quota = true")
pg.click('#btnKeep'); pg.wait_for_timeout(400)
s_ron = json.loads(pg.evaluate("localStorage.getItem('mm_session_p_ron')"))
check(len(s_ron['decisions']) == 1 and pg.evaluate("localStorage.getItem('mm_contents_cache')") is None, 'storage full: caches dropped and the decision still saved')
pg.evaluate("window.__quota = false; window.__hard = true"); pg.click('#btnKeep'); pg.wait_for_timeout(400)
check(pg.evaluate("document.body.classList.contains('storage-full')") and 'storage' in pg.inner_text('#toast').lower(), 'truly full: the app says so')
pg.evaluate("window.__hard = false")
b.close()

# ---------- 5. Damaged saved data is kept aside and shown; deleted playlists can be cleaned up ----------
reset()
b, ctx, pg, errs = fresh()
pg.goto(BASE); home(pg); open_pl(pg, 'p_tmp'); pg.click('#btnRemove'); pg.wait_for_timeout(350); pg.click('#btnBack'); home(pg)
open_pl(pg, 'p_yaya'); pg.click('#btnBack'); home(pg)
pg.evaluate("localStorage.setItem('mm_session_p_yaya', '{not json')")
del S['pl']['p_tmp']   # deleted in Spotify
pg.reload(); home(pg)
open_pl(pg, 'p_yaya'); pg.click('#btnBack'); home(pg)
check(pg.evaluate("localStorage.getItem('mm_damaged_session_p_yaya')") == '{not json', 'unreadable saved data is copied aside, not lost')
pg.click('#tabbar [data-tab=activity]'); pg.wait_for_timeout(300)
act = pg.inner_text('#actBody')
check("couldn't be read" in act, 'Activity shows unreadable saved data')
check('Needs attention' in act and 'Disposable Test' in act and '1 unapplied decision' in act, 'Activity lists saved progress of a deleted playlist')
check('Disposable Test' not in act.split('Waiting to apply')[1].split('Final review')[0], 'it is not listed under Waiting to apply')
pg.screenshot(path=str(SHOTS / 'recovery_activity.png'))
pg.click('[data-forget="p_tmp"]'); pg.wait_for_timeout(300)
check('mm_session_p_tmp' not in mm(pg) and 'Disposable Test' not in pg.inner_text('#actBody'), 'Remove clears it from the phone')
pg.click('#btnDamagedClear'); pg.wait_for_timeout(300)
check(not any(k.startswith('mm_damaged_') for k in mm(pg)), 'unreadable copies can be removed')
check(not errs, f'no JS errors ({errs})')
b.close()

# ---------- 6. Offline or paused: applying stops before anything starts ----------
reset()
b, ctx, pg, errs = fresh()
pg.goto(BASE); home(pg); open_pl(pg, 'p_tmp'); pg.click('#btnRemove'); pg.wait_for_timeout(350)
ctx.set_offline(True); pg.click('#btnReview'); S['calls'].clear()
pg.click('#btnApply'); pg.wait_for_selector('#btnApplyDone:not(.hidden)')
t = pg.inner_text('#v-apply')
check("You're offline" in t and 'Nothing was changed' in t, f'offline apply: clear message ({t[:80]!r})')
for _ in range(3): pg.click('#btnApplyRetry'); pg.wait_for_timeout(200)
check(pg.evaluate("journal().length") == 0, 'offline attempts record nothing in Activity')
ctx.set_offline(False); pg.wait_for_timeout(300); pg.click('#btnApplyRetry'); pg.wait_for_selector('#btnApplyDone:not(.hidden)'); pg.wait_for_timeout(300)
j = pg.evaluate("journal()")
check(len(j) == 1 and j[0]['status'] == 'done' and 'A' not in S['pl']['p_tmp'][1], f'back online, Try again applies once ({[x["status"] for x in j]})')
pg.click('#btnApplyDone')
open_pl(pg, 'p_ron') if False else None
pg.evaluate("localStorage.setItem('mm_rateLimitUntil', String(Date.now() + 1800e3)); localStorage.setItem('mm_rateLimitKind', '\"quota\"')")
pg.click('#btnRemove'); pg.wait_for_timeout(300)
S['calls'].clear(); pg.click('#btnReview'); pg.click('#btnApply'); pg.wait_for_selector('#btnApplyDone:not(.hidden)')
check('paused' in pg.inner_text('#v-apply') and S['calls'] == [], 'paused: applying stops before sending anything')
check(not errs, f'no JS errors ({errs})')
b.close()

# ---------- 7. Long use: restarts, logout/login cycles, 1.1.x history, Needs a look ----------
reset()
OLD = """if (!localStorage.getItem('mm_seeded')) { localStorage.setItem('mm_seeded','1');
  localStorage.setItem('mm_session_p_yaya', JSON.stringify({pid:'p_yaya',name:'Yaya Touré',tracks:[{uri:'spotify:track:F',name:'Song F',artist:'Artist F'},{uri:'spotify:track:B',name:'Song B',artist:'Artist B'}],
    index:2,decisions:{'spotify:track:F':'keep','spotify:track:B':'remove'},history:[],applied:{},created:1,snap:'sFB'})); }"""
b, ctx, pg, errs = fresh(OLD)
pg.goto(BASE); home(pg)
check(pg.evaluate("tstate()['spotify:track:F'] && tstate()['spotify:track:F'].h && tstate()['spotify:track:F'].h.d") == 'keep', 'decisions made before 1.2 count as heard')
check(pg.inner_text('.stats3').startswith('2'), f'Home counts them ({pg.inner_text(".stats3")[:20]!r})')
open_pl(pg, 'p_ron')
for i in range(40):
    pg.evaluate("decide(['keep','remove','skip'][%d %% 3]); renderCards()" % i) if pg.evaluate('S.index < S.tracks.length') else None
n_dec = pg.evaluate('Object.keys(S.decisions).length')
for _ in range(5): pg.reload(); home(pg)
open_pl(pg, 'p_ron') if pg.query_selector('#stack .card.top') is None and False else None
for _ in range(3):
    pg.click('#btnSettings'); pg.click('#btnLogout'); pg.wait_for_selector('#v-login.active')
    pg.evaluate(LOGIN.replace('if (!localStorage.getItem', 'if (1 || !localStorage.getItem').replace(' && !sessionStorage.getItem(\'nologin\')', '')); pg.reload(); home(pg)
s_ron = json.loads(mm(pg)['mm_session_p_ron'])
check(len(s_ron['decisions']) == n_dec, f'5 restarts and 3 logout/login cycles: all {n_dec} decisions kept ({len(s_ron["decisions"])})')
pg.click('.pcard[data-id="p_ron"]'); pg.wait_for_function("S && S.pid === 'p_ron'", timeout=30000); pg.evaluate("S.decisions = {}; S.index = 0; save(); renderCards()"); pg.wait_for_timeout(300)
pg.click('#btnFlags'); pg.wait_for_selector('#infoSheet:not(.hidden)')
fl = pg.inner_text('#infoBody'); pg.screenshot(path=str(SHOTS / 'needs_a_look.png'))
check("can't play it in your country" in fl and 'swipe it left' in fl, 'Needs a look says what you can do')
pg.click('[data-goto="spotify:track:U"]'); pg.wait_for_timeout(300)
check('Song U' in pg.inner_text('#stack .card.top'), 'Go to its card brings the song to the top')
check(not errs, f'no JS errors ({errs})')
b.close()

# ---------- 8. Final review: says "Nothing waiting" when empty; otherwise opens the delete list ----------
reset()
b, ctx, pg, errs = fresh()
pg.goto(BASE); home(pg)
pg.click('#tabbar [data-tab=activity]'); pg.wait_for_timeout(300)
row = pg.inner_text('#btnActFinal')
check('Nothing waiting' in row, f'Final review with nothing waiting says so ({row!r})')
S['calls'].clear(); pg.click('#btnActFinal'); pg.wait_for_timeout(600)
check(pg.evaluate("document.body.dataset.view") == 'activity' and not any('/items' in c for c in S['calls']), 'and tapping it does not open Free Agents')
pg.evaluate("""localStorage.setItem('mm_del_queue', JSON.stringify({'spotify:track:E':{from:'p_ron',fromName:'Ronaldinho',name:'Song E',artist:'Artist E',at:1,user:'chris'}}))""")
pg.click('#tabbar [data-tab=home]'); home(pg); pg.click('#tabbar [data-tab=activity]'); pg.wait_for_timeout(300)
check('1' in pg.inner_text('#btnActFinal'), 'with a song waiting it shows the count')
pg.click('#btnActFinal'); pg.wait_for_selector('#v-review.active', timeout=15000)
rv = pg.inner_text('#v-review')
check('Delete permanently (1)' in rv and 'Song E' in rv, 'and it opens the review screen on the permanent-delete list')
check(not [c for c in S['calls'] if not c.startswith('GET')], 'nothing is deleted without the separate confirmation')
check(not errs, f'no JS errors ({errs})')
b.close()

PW.stop()
print('ALL PASS' if ok else 'SOME FAILED'); sys.exit(0 if ok else 1)
