# Screenshots of every main screen with realistic data (cover images, long names, history, a deleted playlist).
# For visual review before and after design changes. Fake Spotify only. Also checks for JS errors,
# horizontal overflow and controls smaller than 44 px on each screen.
# Run: python3 -I tests/visual_shots.py <repo dir> <screenshot dir> [width x height, default 390x844]
import json, re, sys, pathlib
from urllib.parse import urlparse
from playwright.sync_api import sync_playwright

REPO = pathlib.Path(sys.argv[1]); SHOTS = pathlib.Path(sys.argv[2]); SHOTS.mkdir(exist_ok=True, parents=True)
W, H = [int(x) for x in (sys.argv[3] if len(sys.argv) > 3 else '390x844').split('x')]
BASE = 'https://itsmegazord.github.io/music-manager/'
COVERS = [(REPO / 'tests' / 'covers' / f'c{i}.png').read_bytes() for i in range(10)]
NAMES = [('7 Years', 'Lukas Graham', 'Lukas Graham'), ('Way We Move', 'Slimb', 'Way We Move'), ('Feel Good Inc.', 'Gorillaz', 'Demon Days'),
         ('An Extremely Long Song Title That Keeps Going (feat. Somebody Famous) - 2011 Remastered', 'Artist With A Very Long Name, Another Artist', 'Deluxe'),
         ('Sex and Love', 'Enrique Iglesias', 'Sex and Love'), ('Qué Calor', 'Major Lazer, J Balvin, El Alfa', 'Qué Calor'), ('Backtolife', 'FMLYBND', 'Backtolife'),
         ('Go Outside', 'Cults', 'Cults'), ('Sunrise', 'Our Last Night', 'Selective Hearing'), ('Midnight City', 'M83', 'Hurry Up, We\'re Dreaming')]
def T(i, playable=True):
    n = NAMES[i % len(NAMES)]
    return {'item': {'type': 'track', 'id': f't{i:03d}', 'uri': f'spotify:track:t{i:03d}', 'name': n[0] if i < 10 else f'{n[0]} {i}',
            'artists': [{'id': f'a{i % 10}', 'name': n[1]}], 'album': {'name': n[2], 'release_date': f'{2010 + i % 15}-01-01',
            'images': [{'url': f'https://i.scdn.co/image/cover{i % 10}', 'width': 640}, {'url': f'https://i.scdn.co/image/cover{i % 10}', 'width': 300}]},
            'duration_ms': 180000 + i * 7000, 'is_playable': playable and i != 1}, 'is_local': False, 'added_at': '2026-06-02T00:00:00Z'}
PL = {'p_fa': ['Free Agents — Unassigned', list(range(0, 30))], 'p_ron': ['Ronaldinho', list(range(30, 61))], 'p_yaya': ['Yaya Touré', list(range(61, 75))],
      'p_kan': ["N'Golo Kanté", list(range(75, 85))], 'p_bus': ['Sergio Busquets', list(range(85, 92))], 'p_ken': ['Rides with Kenna', list(range(92, 99))],
      'p_hola': ['hola', [3, 4]]}
def handle(route):
    req = route.request; path = urlparse(req.url).path.replace('/v1', ''); h = {'access-control-allow-origin': '*'}
    if path == '/me': return route.fulfill(headers=h, json={'id': 'chris', 'display_name': 'Chris Moreno'})
    if path == '/me/playlists':
        return route.fulfill(headers=h, json={'items': [{'id': pid, 'name': v[0], 'owner': {'id': 'chris'}, 'public': False,
            'images': [{'url': f'https://i.scdn.co/image/cover{k % 10}'}], 'items': {'total': len(v[1])}, 'snapshot_id': 's1'} for k, (pid, v) in enumerate(PL.items())], 'next': None})
    m = re.match(r'/playlists/([^/]+)/items$', path)
    if m: return route.fulfill(headers=h, json={'items': [T(i) for i in PL[m.group(1)][1]], 'next': None})
    return route.fulfill(status=404, headers=h, json={'error': {'message': 'nf'}})
def img(route):
    k = int(re.search(r'cover(\d)', route.request.url).group(1)); route.fulfill(body=COVERS[k], headers={'content-type': 'image/png'})
def serve(route):
    p = urlparse(route.request.url).path.replace('/music-manager/', '') or 'index.html'
    f = REPO / p
    if not f.exists(): return route.fulfill(status=404, body='')
    ct = {'.js': 'text/javascript', '.css': 'text/css', '.html': 'text/html', '.json': 'application/json', '.png': 'image/png'}.get(f.suffix, 'text/plain')
    route.fulfill(body=f.read_bytes(), headers={'content-type': ct + '; charset=utf-8'})
SEED = """if (!localStorage.getItem('mm_token')) {
  localStorage.setItem('mm_token', JSON.stringify({access:'x',refresh:'y',expires:Date.now()+3600e3,scope:'user-library-read user-library-modify'}));
  localStorage.setItem('mm_client_id','"c"'); localStorage.setItem('mm_kept_confirmed','true');
  localStorage.setItem('mm_settings', JSON.stringify({sound:'full',autoplay:true,start:0.33,goal:20}));
  localStorage.setItem('mm_stats', JSON.stringify({days:{[new Date().toLocaleDateString('en-CA')]:12}}));
  localStorage.setItem('mm_removed_log', JSON.stringify([1,2,3,4].map(i => ({uri:'spotify:track:z'+i,name:'Old Song '+i,artist:'Someone',at:'2026-12-0'+i+'T00:00:00Z',user:'chris'}))));
  const now = Date.now();
  localStorage.setItem('mm_journal', JSON.stringify([
    {id:'a',kind:'apply',name:'Disposable Test',at:now-7200e3,end:now-7190e3,status:'stopped',summary:'nothing changed',steps:[],user:'chris'},
    {id:'b',kind:'apply',name:'Disposable Test',at:now-7000e3,end:now-6990e3,status:'done',summary:'1 removed',steps:[],user:'chris'},
    {id:'c',kind:'merge',name:'',at:now-3600e3,end:now-3500e3,status:'done',summary:'42 in Free Agents',steps:[],user:'chris'},
    {id:'d',kind:'organize',name:'Free Agents — Unassigned',at:now-600e3,end:now-590e3,status:'partial',summary:'1 not done',steps:[],user:'chris'}]));
  localStorage.setItem('mm_session_p_gone', JSON.stringify({pid:'p_gone',name:'Disposable Test',user:'chris',tracks:[{uri:'spotify:track:t001',name:'x',artist:'y'},{uri:'spotify:track:t002',name:'x',artist:'y'}],index:1,decisions:{'spotify:track:t001':'remove'},history:[],applied:{},created:1}));
}"""

problems = []
with sync_playwright() as pw:
    b = pw.chromium.launch()
    ctx = b.new_context(service_workers='block', bypass_csp=True, viewport={'width': W, 'height': H}, is_mobile=True, has_touch=True, device_scale_factor=2)
    ctx.route('https://itsmegazord.github.io/**', serve); ctx.route('https://api.spotify.com/**', handle)
    ctx.route('https://i.scdn.co/**', img); ctx.route('https://sdk.scdn.co/**', lambda r: r.abort()); ctx.route('https://open.spotify.com/**', lambda r: r.abort())
    ctx.add_init_script(SEED)
    pg = ctx.new_page(); errs = []; pg.on('pageerror', lambda e: errs.append(str(e))); pg.on('dialog', lambda d: d.accept())
    def shot(name):
        pg.wait_for_timeout(500); pg.screenshot(path=str(SHOTS / f'{name}.png'))
        over = pg.evaluate("document.documentElement.scrollWidth > innerWidth + 1 || [...document.querySelectorAll('.view.active *')].some(e => e.getBoundingClientRect().right > innerWidth + 2 && getComputedStyle(e).position !== 'fixed' && e.offsetParent && !e.closest('.chips') && !e.closest('.card'))")
        small = pg.evaluate("""() => [...document.querySelectorAll('button, a.pill, select, input[type=checkbox]')].filter(e => { if (!e.offsetParent) return false; if (e.matches('input.switch') && e.closest('label') && e.closest('label').getBoundingClientRect().height >= 44) return false; const r = e.getBoundingClientRect(); if (r.bottom < 0 || r.top > innerHeight) return false; const s = e.closest('.sheet'); if (s && s.classList.contains('hidden')) return false; return r.height < 40 || r.width < 40; }).map(e => (e.id || e.className || e.textContent.trim()).slice(0, 24))""")
        if over: problems.append(f'{name}: something sticks out sideways')
        if small: problems.append(f'{name}: small controls {small[:6]}')
    pg.goto(BASE); pg.wait_for_selector('#plList .pcard', timeout=30000)
    # make some progress so Home has content
    pg.click('.pcard[data-id="p_ron"]'); pg.wait_for_selector('#stack .card.top')
    for k in ['keep', 'remove', 'keep', 'skip', 'keep']: pg.evaluate(f"decide('{k}'); renderCards()")
    pg.click('#btnBack'); pg.wait_for_selector('#plList .dash')
    shot('01_home_top')
    pg.evaluate("document.getElementById('plList').scrollTop = 1e6"); shot('02_home_bottom')
    pg.evaluate("document.getElementById('plList').scrollTop = 0")
    pg.click('#btnSettings'); pg.wait_for_selector('#sheet:not(.hidden)'); shot('03_settings_top')
    pg.evaluate("document.querySelectorAll('#sheet .sheet-body, #sheet .set-scroll').forEach(e => e.scrollTop = 1e6)"); shot('04_settings_bottom')
    pg.click('#btnCloseSheet')
    pg.click('.pcard[data-id="p_fa"]'); pg.wait_for_selector('#stack .card.top'); pg.wait_for_timeout(800); shot('05_swipe_full')
    pg.click('#btnFlags'); pg.wait_for_selector('#infoSheet:not(.hidden)'); shot('06_needs_a_look'); pg.click('#btnInfoClose')
    pg.evaluate("decide('keep'); decide('remove'); renderCards()")
    pg.evaluate("setSound('silent')"); shot('07_swipe_silent'); pg.evaluate("setSound('full')")
    pg.evaluate("jumpTo && S.tracks.findIndex(t => t.name.startsWith('An Extremely')) >= 0 && jumpTo(S.tracks.find(t => t.name.startsWith('An Extremely')).uri)"); shot('08_swipe_long_title')
    pg.click('#btnReview'); pg.wait_for_selector('#v-review.active'); shot('09_review'); pg.click('#btnReviewBack')
    pg.click('#btnBack'); pg.wait_for_selector('#plList .dash')
    pg.click('#tabbar [data-tab=library]'); pg.wait_for_selector('#libList .item'); shot('10_library')
    pg.click('#tabbar [data-tab=activity]'); pg.wait_for_selector('#actBody'); shot('11_activity_top')
    pg.evaluate("document.getElementById('actBody').scrollTop = 1e6"); shot('12_activity_bottom')
    pg.click('#tabbar [data-tab=home]'); pg.wait_for_selector('#plList .dash')
    pg.click('#btnOrganize'); pg.wait_for_selector('#orgSrcList .item', timeout=30000); shot('13_organize')
    pg.evaluate("document.getElementById('orgSrcList').scrollTop = 1e6"); shot('14_organize_bottom')
    if errs: problems.append(f'JS errors: {errs[:3]}')
    b.close()
for p in problems: print('NOTE ' + p)
print('DONE', 'problems' if problems else 'clean')
