// Music Manager feasibility test. Plain JS, no dependencies, no server.
// Tokens live only in this browser's localStorage and are never logged.

const SCOPES = [
  'user-read-private', 'user-read-email',
  'playlist-read-private', 'playlist-read-collaborative',
  'playlist-modify-private', 'playlist-modify-public',
  'streaming', 'user-read-playback-state', 'user-modify-playback-state'
].join(' ');
const API = 'https://api.spotify.com/v1';
const REDIRECT_URI = location.origin + location.pathname.replace(/index\.html$/, '');
const LS = {
  get: k => { try { return JSON.parse(localStorage.getItem('mm_' + k)); } catch { return null; } },
  set: (k, v) => { try { localStorage.setItem('mm_' + k, JSON.stringify(v)); } catch {} },
  del: k => { try { localStorage.removeItem('mm_' + k); } catch {} }
};
const $ = id => document.getElementById(id);
const state = { me: null, tracks: [], deviceId: null, player: null };

// ---------- logging ----------
const lines = [];
function log(msg) {
  const t = new Date().toLocaleTimeString();
  lines.push(`[${t}] ${msg}`);
  $('log').textContent = lines.join('\n');
  $('log').scrollTop = 1e9;
}
function badge(id, cls, text) { const b = $(id); b.className = 'badge ' + cls; b.textContent = text; }
function header() {
  return `Music Manager test | ${new Date().toISOString()}\nUA: ${navigator.userAgent}\nStandalone (home screen): ${!!(navigator.standalone || matchMedia('(display-mode: standalone)').matches)}\nRedirect: ${REDIRECT_URI}\n`;
}

// ---------- PKCE auth ----------
function randomString(len) {
  const chars = 'ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789';
  const arr = crypto.getRandomValues(new Uint8Array(len));
  return Array.from(arr, x => chars[x % chars.length]).join('');
}
async function sha256b64url(str) {
  const hash = await crypto.subtle.digest('SHA-256', new TextEncoder().encode(str));
  return btoa(String.fromCharCode(...new Uint8Array(hash))).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '');
}
async function login() {
  const clientId = $('clientId').value.trim();
  if (!clientId) { alert('Paste your Client ID first.'); return; }
  LS.set('client_id', clientId);
  const verifier = randomString(64);
  const st = randomString(16);
  LS.set('verifier', verifier); LS.set('state', st);
  const params = new URLSearchParams({
    response_type: 'code', client_id: clientId, scope: SCOPES,
    code_challenge_method: 'S256', code_challenge: await sha256b64url(verifier),
    redirect_uri: REDIRECT_URI, state: st
  });
  location.href = 'https://accounts.spotify.com/authorize?' + params;
}
async function tokenRequest(body) {
  const r = await fetch('https://accounts.spotify.com/api/token', {
    method: 'POST', headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
    body: new URLSearchParams(body)
  });
  const j = await r.json().catch(() => ({}));
  if (!r.ok) throw new Error(`Token error ${r.status}: ${j.error || ''} ${j.error_description || ''}`);
  LS.set('token', {
    access: j.access_token,
    refresh: j.refresh_token || (LS.get('token') || {}).refresh,
    expires: Date.now() + (j.expires_in - 60) * 1000
  });
}
async function handleRedirect() {
  const q = new URLSearchParams(location.search);
  if (q.get('error')) { log('Login cancelled or failed: ' + q.get('error')); history.replaceState(null, '', REDIRECT_URI); return; }
  const code = q.get('code');
  if (!code) return;
  history.replaceState(null, '', REDIRECT_URI);
  if (q.get('state') !== LS.get('state')) { log('Login failed: state mismatch. Try again.'); return; }
  try {
    await tokenRequest({ grant_type: 'authorization_code', code, redirect_uri: REDIRECT_URI,
                         client_id: LS.get('client_id'), code_verifier: LS.get('verifier') });
    LS.del('verifier'); LS.del('state');
    log('Login OK (PKCE, no client secret).');
  } catch (e) { log('Login FAILED: ' + e.message); }
}
async function getToken() {
  const t = LS.get('token');
  if (!t) throw new Error('Not logged in');
  if (Date.now() < t.expires) return t.access;
  log('Access token expired, refreshing...');
  await tokenRequest({ grant_type: 'refresh_token', refresh_token: t.refresh, client_id: LS.get('client_id') });
  log('Token refresh OK.');
  return LS.get('token').access;
}

// ---------- API helper ----------
async function api(method, path, body, retried) {
  const r = await fetch(path.startsWith('http') ? path : API + path, {
    method, headers: { Authorization: 'Bearer ' + await getToken(), 'Content-Type': 'application/json' },
    body: body ? JSON.stringify(body) : undefined
  });
  if (r.status === 401 && !retried) { const t = LS.get('token'); t.expires = 0; LS.set('token', t); return api(method, path, body, true); }
  if (r.status === 429) throw new Error(`429 rate limited, retry after ${r.headers.get('Retry-After')}s`);
  const text = await r.text();
  let j = null; try { j = text ? JSON.parse(text) : null; } catch {}
  if (!r.ok) throw new Error(`${method} ${path.split('?')[0]} -> ${r.status} ${(j && j.error && j.error.message) || text.slice(0, 120)}`);
  return j;
}
async function getAllItems(playlistId, max = 200) {
  const out = []; let url = `/playlists/${playlistId}/items?limit=50`;
  while (url && out.length < max) {
    const j = await api('GET', url);
    out.push(...j.items);
    url = j.next;
  }
  return out;
}
const entryTrack = e => e.item || e.track; // `item` is current; `track` deprecated
const run = (id, fn) => async () => {
  const btn = $(id); btn.disabled = true;
  try { await fn(); } catch (e) { log('ERROR: ' + e.message); badge('b' + id.replace(/\D/g, '').slice(0, 1), 'fail', 'failed'); }
  btn.disabled = false;
};

// ---------- Tests ----------
async function t1() {
  const me = await api('GET', '/me');
  state.me = me;
  log(`T1 account: id=${me.id}, product=${me.product}, country=${me.country}`);
  if (me.product === 'premium') badge('b1', 'pass', 'pass'); else badge('b1', 'warn', 'not premium');
}
async function t2() {
  if (!state.me) await t1();
  let url = '/me/playlists?limit=50', all = [];
  while (url) { const j = await api('GET', url); all.push(...j.items.filter(Boolean)); url = j.next; }
  const owned = all.filter(p => p.owner && p.owner.id === state.me.id && !p.name.startsWith('MM Test'));
  log(`T2 playlists: ${all.length} total in library, ${owned.length} owned by you.`);
  const sel = $('plSelect'); sel.innerHTML = '';
  owned.forEach(p => {
    const n = (p.items || p.tracks || {}).total;
    const o = document.createElement('option'); o.value = p.id; o.textContent = `${p.name}${n != null ? ` (${n})` : ''}`;
    sel.appendChild(o);
  });
  const saved = LS.get('source_pick'); if (saved && owned.some(p => p.id === saved)) sel.value = saved;
  sel.classList.remove('hidden');
  sel.onchange = () => LS.set('source_pick', sel.value);
  badge('b2', owned.length ? 'pass' : 'warn', owned.length ? 'pass' : 'none owned');
}
async function t3() {
  const id = $('plSelect').value; if (!id) throw new Error('Run test 2 and pick a playlist first.');
  LS.set('source_pick', id);
  const entries = await getAllItems(id, 50);
  const usable = entries.map(entryTrack).filter(t => t && t.type === 'track' && !t.is_local && t.uri && !t.uri.startsWith('spotify:local'));
  state.tracks = usable.slice(0, 3).map(t => ({ uri: t.uri, id: t.id, name: t.name,
    artist: (t.artists || []).map(a => a.name).join(', '), art: ((t.album || {}).images || []).slice(-1)[0]?.url }));
  LS.set('tracks', state.tracks);
  const shapeKey = entries[0] ? (entries[0].item ? 'item' : entries[0].track ? 'track' : 'unknown') : 'empty';
  log(`T3 read: GET /items returned ${entries.length} entries (field: ${shapeKey}); ${usable.length} usable songs.`);
  $('trackList').innerHTML = state.tracks.map((t, i) =>
    `<div class="row">${t.art ? `<img src="${t.art}" alt="">` : ''}<div>${i + 1}. ${esc(t.name)}<br><span class="a">${esc(t.artist)}</span></div></div>`).join('');
  badge('b3', state.tracks.length >= 3 ? 'pass' : 'warn', state.tracks.length >= 3 ? 'pass' : 'need 3 songs');
}
async function t4() {
  let ids = LS.get('test_ids') || {};
  for (const [key, name] of [['source', 'MM Test Source'], ['holding', 'MM Test Holding']]) {
    if (ids[key]) {
      try { await api('GET', `/playlists/${ids[key]}?fields=id,name`); log(`T4 reusing existing "${name}".`); continue; }
      catch { log(`T4 saved "${name}" not found, creating a new one.`); }
    }
    const p = await api('POST', '/me/playlists', { name, public: false, description: 'Disposable test playlist for Music Manager. Safe to delete.' });
    ids[key] = p.id; LS.set('test_ids', ids);
    log(`T4 created "${name}" (private).`);
  }
  badge('b4', 'pass', 'pass');
}
async function t5() {
  const ids = LS.get('test_ids'); const tr = state.tracks.length ? state.tracks : (LS.get('tracks') || []);
  if (!ids || tr.length < 3) throw new Error('Run tests 3 and 4 first.');
  const before = (await getAllItems(ids.source)).length;
  const uris = [tr[0].uri, tr[1].uri, tr[2].uri, tr[0].uri];
  const r = await api('POST', `/playlists/${ids.source}/items`, { uris });
  const after = await getAllItems(ids.source);
  const dupCount = after.filter(e => entryTrack(e)?.uri === tr[0].uri).length;
  log(`T5 add: POST /items OK (snapshot received: ${!!(r && r.snapshot_id)}). Source went ${before} -> ${after.length} songs; song 1 appears ${dupCount}x.`);
  badge('b5', after.length - before === 4 ? 'pass' : 'warn', after.length - before === 4 ? 'pass' : 'check log');
}
async function t6() {
  const ids = LS.get('test_ids'); const tr = state.tracks.length ? state.tracks : (LS.get('tracks') || []);
  if (!ids || !tr.length) throw new Error('Run tests 3 to 5 first.');
  const uri = tr[0].uri;
  const srcBefore = await getAllItems(ids.source);
  const srcCount = srcBefore.filter(e => entryTrack(e)?.uri === uri).length;
  if (!srcCount) throw new Error('Song 1 is not in MM Test Source. Run test 5 again.');
  // Step 1: add to holding only if not already there (duplicate protection)
  let hold = await getAllItems(ids.holding);
  if (hold.some(e => entryTrack(e)?.uri === uri)) log('T6 song 1 already in Holding, not adding again (duplicate protection).');
  else { await api('POST', `/playlists/${ids.holding}/items`, { uris: [uri] }); log('T6 added song 1 to Holding.'); }
  // Step 2: verify
  hold = await getAllItems(ids.holding);
  if (!hold.some(e => entryTrack(e)?.uri === uri)) { log('T6 STOP: song 1 not found in Holding after adding. Nothing removed.'); badge('b6', 'fail', 'failed safely'); return; }
  log('T6 verified song 1 is in Holding.');
  // Step 3: remove from source
  const snap = await api('GET', `/playlists/${ids.source}?fields=snapshot_id`);
  await api('DELETE', `/playlists/${ids.source}/items`, { items: [{ uri }], snapshot_id: snap.snapshot_id });
  const srcAfter = await getAllItems(ids.source);
  const left = srcAfter.filter(e => entryTrack(e)?.uri === uri).length;
  log(`T6 remove: DELETE /items OK. Song 1 in Source: ${srcCount} -> ${left}. Source total ${srcBefore.length} -> ${srcAfter.length}. ` +
      (left === 0 && srcCount > 1 ? 'NOTE: removing by URI removed ALL copies.' : ''));
  badge('b6', 'pass', 'pass');
}
// Diagnosis: did the earlier removal apply late, and does removal work without snapshot_id?
const sleep = ms => new Promise(r => setTimeout(r, ms));
async function t9() {
  const ids = LS.get('test_ids'); const tr = state.tracks.length ? state.tracks : (LS.get('tracks') || []);
  if (!ids || tr.length < 3) throw new Error('Run tests 3 to 5 first.');
  const countIn = async (pid, uri) => { const all = await getAllItems(pid); return { total: all.length, n: all.filter(e => entryTrack(e)?.uri === uri).length }; };
  let s1 = await countIn(ids.source, tr[0].uri);
  log(`T6b now: Source has ${s1.total} songs; song 1 appears ${s1.n}x (test 6 left it at 2x).`);
  const uri = tr[2].uri;
  let s3 = await countIn(ids.source, uri);
  if (!s3.n) { log('T6b song 3 not in Source. Run test 5 again, then this test.'); badge('b9', 'warn', 'rerun 5'); return; }
  // Safety rule: holding first, verify, then remove
  let h = await countIn(ids.holding, uri);
  if (!h.n) { await api('POST', `/playlists/${ids.holding}/items`, { uris: [uri] }); h = await countIn(ids.holding, uri); }
  if (!h.n) { log('T6b STOP: song 3 not verified in Holding. Nothing removed.'); badge('b9', 'fail', 'failed safely'); return; }
  log(`T6b song 3 verified in Holding. Source has song 3 ${s3.n}x. Removing WITHOUT snapshot_id...`);
  const r = await api('DELETE', `/playlists/${ids.source}/items`, { items: [{ uri }] });
  log(`T6b DELETE returned snapshot: ${!!(r && r.snapshot_id)}`);
  let removed = false;
  for (const wait of [0, 2000, 4000, 4000]) {
    await sleep(wait);
    const c = await countIn(ids.source, uri);
    log(`T6b +${wait / 1000}s check: Source ${c.total} songs, song 3 ${c.n}x.`);
    if (c.n === 0) { removed = true; break; }
  }
  badge('b9', removed ? 'pass' : 'fail', removed ? 'removed' : 'not removed');
  if (!removed) log('T6b: removal did not take effect. Please also open MM Test Source in the Spotify app and count the songs.');
}

// Playback: Web Playback SDK
function t7a() {
  $('t7a').disabled = true;
  log('T7 loading Web Playback SDK...');
  window.onSpotifyWebPlaybackSDKReady = () => {
    const player = new Spotify.Player({ name: 'Music Manager Test', getOAuthToken: cb => getToken().then(cb).catch(e => log('T7 token: ' + e.message)), volume: 0.8 });
    state.player = player;
    player.addListener('ready', ({ device_id }) => { state.deviceId = device_id; log('T7 player ready (device registered).'); badge('b7', 'warn', 'ready, tap play'); $('t7b').disabled = false; $('t7c').disabled = false; });
    player.addListener('not_ready', () => log('T7 player went offline.'));
    player.addListener('initialization_error', ({ message }) => { log('T7 initialization_error: ' + message); badge('b7', 'fail', 'init error'); });
    player.addListener('authentication_error', ({ message }) => { log('T7 authentication_error: ' + message); badge('b7', 'fail', 'auth error'); });
    player.addListener('account_error', ({ message }) => { log('T7 account_error: ' + message); badge('b7', 'fail', 'account error'); });
    player.addListener('playback_error', ({ message }) => log('T7 playback_error: ' + message));
    player.addListener('autoplay_failed', () => log('T7 autoplay_failed: browser blocked audio, tap Pause/resume.'));
    player.addListener('player_state_changed', s => { if (s) log(`T7 state: ${s.paused ? 'paused' : 'playing'} "${s.track_window.current_track?.name}" at ${Math.round(s.position / 1000)}s`); });
    player.connect().then(ok => log('T7 connect() returned ' + ok));
  };
  const s = document.createElement('script'); s.src = 'https://sdk.scdn.co/spotify-player.js';
  s.onerror = () => { log('T7 could not load SDK script.'); badge('b7', 'fail', 'load error'); };
  document.body.appendChild(s);
}
async function t7b() {
  const tr = state.tracks.length ? state.tracks : (LS.get('tracks') || []);
  if (!tr[1]) throw new Error('Run test 3 first.');
  if (state.player.activateElement) await state.player.activateElement(); // required on iOS: unlock audio from a tap
  await api('PUT', `/me/player/play?device_id=${state.deviceId}`, { uris: [tr[1].uri] });
  log(`T7 play request sent for "${tr[1].name}". Do you hear it? If not, tap Pause/resume once.`);
  badge('b7', 'warn', 'listen');
}
async function t7c() { if (state.player.activateElement) await state.player.activateElement(); await state.player.togglePlay(); log('T7 toggled play/pause.'); }
async function t8() {
  const tr = state.tracks.length ? state.tracks : (LS.get('tracks') || []);
  if (!tr[1]) throw new Error('Run test 3 first.');
  const devs = await api('GET', '/me/player/devices');
  const others = (devs.devices || []).filter(d => d.id !== state.deviceId && d.name !== 'Music Manager Test');
  const phone = others.find(d => d.type === 'Smartphone') || others.find(d => d.is_active);
  log(`T8 devices visible (excluding this page): ${others.map(d => `${d.type}${d.is_active ? '*' : ''}`).join(', ') || 'none'}`);
  if (!phone) { log('T8 no Spotify device found. Open the Spotify app, play anything, then retry.'); badge('b8', 'warn', 'open spotify'); return; }
  await api('PUT', `/me/player/play?device_id=${phone.id}`, { uris: [tr[1].uri] });
  log(`T8 sent "${tr[1].name}" to your ${phone.type}. Did it play?`);
  badge('b8', 'warn', 'listen');
}
function t8b() {
  const tr = state.tracks.length ? state.tracks : (LS.get('tracks') || []);
  if (!tr[1]) { log('Run test 3 first.'); return; }
  log('T8 opened song link in Spotify.');
  location.href = 'https://open.spotify.com/track/' + tr[1].id;
}

function esc(s) { return String(s || '').replace(/[&<>"]/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' }[c])); }

// ---------- wiring ----------
function refreshUI() {
  const loggedIn = !!LS.get('token');
  $('redirect').textContent = REDIRECT_URI;
  $('clientId').value = LS.get('client_id') || '';
  $('btnLogin').classList.toggle('hidden', loggedIn);
  $('btnLogout').classList.toggle('hidden', !loggedIn);
  $('clientId').classList.toggle('hidden', loggedIn);
  badge('b-setup', loggedIn ? 'pass' : '', loggedIn ? 'logged in' : 'needed');
  ['t1', 't2', 't3', 't4', 't5', 't6', 't9', 't7a', 't8', 't8b'].forEach(id => $(id).disabled = !loggedIn);
  if (LS.get('tracks')) state.tracks = LS.get('tracks');
}
$('btnLogin').onclick = login;
$('btnLogout').onclick = () => { LS.del('token'); log('Logged out on this device.'); refreshUI(); };
$('t1').onclick = run('t1', t1); $('t2').onclick = run('t2', t2); $('t3').onclick = run('t3', t3);
$('t4').onclick = run('t4', t4); $('t5').onclick = run('t5', t5); $('t6').onclick = run('t6', t6);
$('t7a').onclick = t7a; $('t7b').onclick = run('t7b', t7b); $('t7c').onclick = run('t7c', t7c);
$('t8').onclick = run('t8', t8); $('t9').onclick = run('t9', t9); $('t8b').onclick = t8b;
$('btnCopy').onclick = async () => {
  const text = header() + lines.join('\n');
  try { await navigator.clipboard.writeText(text); alert('Copied. Paste it to Claude.'); }
  catch { prompt('Copy this:', text); }
};

(async () => { log('Page loaded.'); await handleRedirect(); refreshUI(); })();
