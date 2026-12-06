// Music Manager v1: swipe-clean your own Spotify playlists.
// Plain JS, no server. Tokens, settings and progress live only in this device's localStorage.

const SCOPES = [
  'user-read-private', 'user-read-email',
  'playlist-read-private', 'playlist-read-collaborative',
  'playlist-modify-private', 'playlist-modify-public',
  'streaming', 'user-read-playback-state', 'user-modify-playback-state'
].join(' ');
const API = 'https://api.spotify.com/v1';
const HOLDING_NAME = 'Music Manager Holding';
const REDIRECT_URI = location.origin + location.pathname.replace(/index\.html$/, '');

const $ = id => document.getElementById(id);
const LS = {
  get: k => { try { return JSON.parse(localStorage.getItem('mm_' + k)); } catch { return null; } },
  set: (k, v) => { try { localStorage.setItem('mm_' + k, JSON.stringify(v)); return true; } catch { toast('Storage full: progress may not save'); return false; } },
  del: k => { try { localStorage.removeItem('mm_' + k); } catch {} }
};
const sleep = ms => new Promise(r => setTimeout(r, ms));
const esc = s => String(s ?? '').replace(/[&<>"']/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
const fmtTime = ms => { const s = Math.max(0, Math.round(ms / 1000)); return `${Math.floor(s / 60)}:${String(s % 60).padStart(2, '0')}`; };
const settings = Object.assign({ autoplay: true, start: 0.33 }, LS.get('settings') || {});

let toastTimer;
function toast(msg, ms = 2800) {
  const t = $('toast'); t.textContent = msg; t.classList.remove('hidden');
  clearTimeout(toastTimer); toastTimer = setTimeout(() => t.classList.add('hidden'), ms);
}
function show(view) {
  document.querySelectorAll('.view').forEach(v => v.classList.toggle('active', v.id === 'v-' + view));
}

// ================= AUTH (PKCE) =================
function randomString(len) {
  const chars = 'ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789';
  return Array.from(crypto.getRandomValues(new Uint8Array(len)), x => chars[x % chars.length]).join('');
}
async function sha256b64url(str) {
  const hash = await crypto.subtle.digest('SHA-256', new TextEncoder().encode(str));
  return btoa(String.fromCharCode(...new Uint8Array(hash))).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '');
}
async function login() {
  const clientId = $('clientId').value.trim();
  if (!clientId) { toast('Paste your Spotify Client ID first'); return; }
  LS.set('client_id', clientId);
  const verifier = randomString(64), st = randomString(16);
  LS.set('verifier', verifier); LS.set('state', st);
  location.href = 'https://accounts.spotify.com/authorize?' + new URLSearchParams({
    response_type: 'code', client_id: clientId, scope: SCOPES, code_challenge_method: 'S256',
    code_challenge: await sha256b64url(verifier), redirect_uri: REDIRECT_URI, state: st
  });
}
async function tokenRequest(body) {
  const r = await fetch('https://accounts.spotify.com/api/token', {
    method: 'POST', headers: { 'Content-Type': 'application/x-www-form-urlencoded' }, body: new URLSearchParams(body)
  });
  const j = await r.json().catch(() => ({}));
  if (!r.ok) throw new Error(`Login error: ${j.error_description || j.error || r.status}`);
  LS.set('token', { access: j.access_token, refresh: j.refresh_token || (LS.get('token') || {}).refresh,
                    expires: Date.now() + (j.expires_in - 60) * 1000 });
}
async function handleRedirect() {
  const q = new URLSearchParams(location.search);
  if (!q.get('code') && !q.get('error')) return;
  history.replaceState(null, '', REDIRECT_URI);
  if (q.get('error')) { toast('Login cancelled'); return; }
  if (q.get('state') !== LS.get('state')) { toast('Login failed, please try again'); return; }
  try {
    await tokenRequest({ grant_type: 'authorization_code', code: q.get('code'), redirect_uri: REDIRECT_URI,
                         client_id: LS.get('client_id'), code_verifier: LS.get('verifier') });
  } catch (e) { toast(e.message, 5000); }
  LS.del('verifier'); LS.del('state');
}
let refreshing = null;
async function getToken() {
  const t = LS.get('token');
  if (!t) throw new Error('Not logged in');
  if (Date.now() < t.expires) return t.access;
  if (!refreshing) refreshing = tokenRequest({ grant_type: 'refresh_token', refresh_token: t.refresh, client_id: LS.get('client_id') })
    .finally(() => { refreshing = null; });
  try { await refreshing; } catch (e) { LS.del('token'); show('login'); throw e; }
  return LS.get('token').access;
}

// ================= API =================
async function api(method, path, body, attempt = 0) {
  let r;
  try {
    r = await fetch(path.startsWith('http') ? path : API + path, {
      method, headers: { Authorization: 'Bearer ' + await getToken(), 'Content-Type': 'application/json' },
      body: body ? JSON.stringify(body) : undefined
    });
  } catch (e) {
    if (attempt < 3) { await sleep(1000 * (attempt + 1)); return api(method, path, body, attempt + 1); }
    throw new Error('Network error. Check your connection.');
  }
  if (r.status === 401 && attempt === 0) { const t = LS.get('token'); if (t) { t.expires = 0; LS.set('token', t); } return api(method, path, body, 1); }
  if ((r.status === 429 || r.status >= 500) && attempt < 4) {
    const wait = Math.min(30, Number(r.headers.get('Retry-After')) || 2 ** attempt) * 1000;
    await sleep(wait); return api(method, path, body, attempt + 1);
  }
  const text = await r.text();
  let j = null; try { j = text ? JSON.parse(text) : null; } catch {}
  if (!r.ok) { const err = new Error((j && j.error && j.error.message) || `Spotify error ${r.status}`); err.status = r.status; throw err; }
  return j;
}
async function pageAll(url) {
  const out = [];
  while (url) { const j = await api('GET', url); out.push(...(j.items || []).filter(Boolean)); url = j.next; }
  return out;
}
const entryTrack = e => e && (e.item || e.track);
async function playlistUriCounts(pid) {
  const counts = new Map();
  for (const e of await pageAll(`/playlists/${pid}/items?limit=50`)) {
    const t = entryTrack(e); if (t && t.uri) counts.set(t.uri, (counts.get(t.uri) || 0) + 1);
  }
  return counts;
}

// ================= PLAYLIST PICKER =================
let me = null;
async function loadPicker() {
  show('picker');
  $('plList').innerHTML = '<p class="dim pad">Loading…</p>';
  try {
    me = me || await api('GET', '/me');
    const all = await pageAll('/me/playlists?limit=50');
    const owned = all.filter(p => p.owner && p.owner.id === me.id && p.name !== HOLDING_NAME && !p.name.startsWith('MM Test'));
    if (!owned.length) { $('plList').innerHTML = '<p class="dim pad">No playlists you own were found.</p>'; return; }
    $('plList').innerHTML = owned.map(p => {
      const s = LS.get('session_' + p.id);
      const n = (p.items || p.tracks || {}).total;
      const img = (p.images || [])[0]?.url;
      let tag = '';
      if (s) {
        const done = s.tracks.filter(t => s.decisions[t.uri] && s.decisions[t.uri] !== 'skip').length;
        tag = `<span class="tag">${done}/${s.tracks.length}</span>`;
      }
      return `<div class="item" data-id="${esc(p.id)}" data-name="${esc(p.name)}">
        ${img ? `<img src="${esc(img)}" alt="" loading="lazy">` : '<div class="ph"></div>'}
        <div class="meta"><div class="t ellipsis">${esc(p.name)}</div><div class="s">${n != null ? n + ' songs' : ''}</div></div>${tag}</div>`;
    }).join('');
    $('plList').querySelectorAll('.item').forEach(el => el.onclick = () => openSession(el.dataset.id, el.dataset.name));
  } catch (e) { $('plList').innerHTML = `<p class="dim pad">Couldn't load playlists: ${esc(e.message)}</p>`; }
}

// ================= SESSION =================
// session = { pid, name, tracks:[{uri,id,name,artist,album,year,art,dur,added,copies}], index,
//             decisions:{uri:'keep'|'remove'|'skip'}, history:[uri], applied:{uri:true} }
let S = null;
const save = () => S && LS.set('session_' + S.pid, S);

async function openSession(pid, name) {
  S = LS.get('session_' + pid);
  if (!S) {
    show('swipe'); $('swTitle').textContent = name; $('swProgress').textContent = 'Loading songs…';
    $('stack').innerHTML = '<div class="empty">Loading songs…</div>';
    try {
      const entries = await pageAll(`/playlists/${pid}/items?limit=50`);
      const byUri = new Map(); let skippedLocal = 0;
      for (const e of entries) {
        const t = entryTrack(e);
        if (!t || t.type !== 'track' || e.is_local || !t.uri || t.uri.startsWith('spotify:local')) { skippedLocal++; continue; }
        if (byUri.has(t.uri)) { byUri.get(t.uri).copies++; continue; }
        const imgs = (t.album && t.album.images) || [];
        byUri.set(t.uri, {
          uri: t.uri, id: t.id, name: t.name, artist: (t.artists || []).map(a => a.name).join(', '),
          album: t.album?.name || '', year: (t.album?.release_date || '').slice(0, 4),
          art: (imgs.find(i => i.width && i.width <= 320) || imgs[0] || {}).url || '',
          artBig: (imgs[0] || {}).url || '', dur: t.duration_ms || 0, added: e.added_at || null, copies: 1
        });
      }
      S = { pid, name, tracks: [...byUri.values()], index: 0, decisions: {}, history: [], applied: {}, created: Date.now() };
      save();
      if (skippedLocal) toast(`${skippedLocal} local files or episodes were left out`);
    } catch (e) { toast("Couldn't load songs: " + e.message, 5000); loadPicker(); return; }
  }
  S.name = name || S.name;
  show('swipe');
  renderCards();
}

function remaining() { return S.tracks.length - S.index; }
function counts() {
  let keep = 0, remove = 0, skip = 0, pending = 0;
  for (const t of S.tracks) {
    const d = S.decisions[t.uri];
    if (d === 'keep') keep++; else if (d === 'skip') skip++;
    else if (d === 'remove') { remove++; if (!S.applied[t.uri]) pending++; }
  }
  return { keep, remove, skip, pending };
}
function updateHeader() {
  const c = counts();
  $('swTitle').textContent = S.name;
  $('swProgress').textContent = `${Math.min(S.index + 1, S.tracks.length)} of ${S.tracks.length} · ${c.pending} to remove`;
  $('swBar').style.width = (S.tracks.length ? (S.index / S.tracks.length) * 100 : 0) + '%';
  $('btnReview').textContent = c.pending ? `Review (${c.pending})` : 'Review';
  $('btnUndo').disabled = !S.history.length;
}

function cardHTML(t, cls) {
  const facts = [];
  if (t.year) facts.push(esc(t.year));
  if (t.dur) facts.push(fmtTime(t.dur));
  if (t.added) facts.push('Added ' + new Date(t.added).toLocaleDateString(undefined, { month: 'short', day: 'numeric', year: 'numeric' }));
  const dup = t.copies > 1 ? `<span class="warn">In playlist ${t.copies}×</span>` : '';
  return `<div class="card ${cls}" data-uri="${esc(t.uri)}">
    <div class="art" style="background-image:url('${esc(t.artBig || t.art)}')">
      <div class="stamp keep">KEEP</div><div class="stamp remove">REMOVE</div><div class="stamp skip">SKIP</div>
    </div>
    <div class="info">
      <div class="title">${esc(t.name)}</div>
      <div class="artist ellipsis">${esc(t.artist)}${t.album ? ' · ' + esc(t.album) : ''}</div>
      <div class="facts">${facts.map(f => `<span>${f}</span>`).join('')}${dup}</div>
    </div></div>`;
}

function renderCards() {
  updateHeader();
  const stack = $('stack');
  if (S.index >= S.tracks.length) {
    const c = counts();
    stack.innerHTML = `<div class="empty"><div><div style="font-size:44px">✓</div><h2>All done</h2>
      <p>${c.keep} kept · ${c.pending} to remove · ${c.skip} skipped</p>
      ${c.pending ? '<button class="primary" id="btnEndReview">Review changes</button>' : ''}
      ${c.skip ? '<p><button id="btnRedoSkips">Go through skipped songs</button></p>' : ''}
      <p><button id="btnStartOver">Start over</button></p></div></div>`;
    $('btnEndReview') && ($('btnEndReview').onclick = openReview);
    $('btnRedoSkips') && ($('btnRedoSkips').onclick = redoSkips);
    $('btnStartOver').onclick = startOver;
    pause();
    return;
  }
  const cur = S.tracks[S.index], next = S.tracks[S.index + 1];
  stack.innerHTML = (next ? cardHTML(next, 'next') : '') + cardHTML(cur, 'top');
  attachSwipe(stack.querySelector('.card.top'));
  if (playerReady && settings.autoplay && userStartedPlayback) playCurrent();
  else setPlayIcon(false);
}

function decide(kind) {
  if (!S || S.index >= S.tracks.length) return;
  const t = S.tracks[S.index];
  S.decisions[t.uri] = kind;
  S.history.push(t.uri);
  if (S.history.length > 200) S.history.shift();
  S.index++;
  save();
}
function animateOut(card, kind) {
  const dx = kind === 'keep' ? 1 : kind === 'remove' ? -1 : 0;
  card.style.transition = 'transform .28s ease-out, opacity .28s';
  card.style.transform = kind === 'skip' ? 'translateY(-120%)' : `translateX(${dx * 140}%) rotate(${dx * 22}deg)`;
  card.style.opacity = '0';
  const stamp = card.querySelector('.stamp.' + kind); if (stamp) stamp.style.opacity = 1;
}
let busy = false;
function act(kind) {
  if (busy || !S || S.index >= S.tracks.length) return;
  busy = true;
  const card = $('stack').querySelector('.card.top');
  if (card) animateOut(card, kind);
  setTimeout(() => { decide(kind); renderCards(); busy = false; }, card ? 260 : 0);
}
function undo() {
  if (!S || !S.history.length || busy) return;
  const uri = S.history.pop();
  if (S.applied[uri]) { toast('That song was already moved. Add it back from Music Manager Holding in Spotify.', 4500); S.history.push(uri); return; }
  delete S.decisions[uri];
  const i = S.tracks.findIndex(t => t.uri === uri);
  if (i >= 0) S.index = i;
  save(); renderCards();
}
function redoSkips() {
  const i = S.tracks.findIndex(t => S.decisions[t.uri] === 'skip');
  if (i < 0) return;
  S.tracks.forEach(t => { if (S.decisions[t.uri] === 'skip') delete S.decisions[t.uri]; });
  // move undecided songs to the front of the remaining queue by re-ordering: decided first, then undecided
  const decided = S.tracks.filter(t => S.decisions[t.uri]);
  const undecided = S.tracks.filter(t => !S.decisions[t.uri]);
  S.tracks = decided.concat(undecided); S.index = decided.length; S.history = [];
  save(); renderCards();
}
function startOver() {
  if (counts().pending && !confirm('Discard your unapplied decisions for this playlist?')) return;
  LS.del('session_' + S.pid);
  const { pid, name } = S; S = null; openSession(pid, name);
}

// ---------- swipe gesture ----------
function attachSwipe(card) {
  if (!card) return;
  let sx = 0, sy = 0, dx = 0, dy = 0, dragging = false;
  const kStamp = card.querySelector('.stamp.keep'), rStamp = card.querySelector('.stamp.remove'), sStamp = card.querySelector('.stamp.skip');
  card.addEventListener('pointerdown', e => { if (busy) return; dragging = true; sx = e.clientX; sy = e.clientY; dx = dy = 0; card.setPointerCapture(e.pointerId); card.style.transition = 'none'; });
  card.addEventListener('pointermove', e => {
    if (!dragging) return;
    dx = e.clientX - sx; dy = e.clientY - sy;
    card.style.transform = `translate(${dx}px, ${Math.min(dy, 0) * 0.6}px) rotate(${dx / 18}deg)`;
    kStamp.style.opacity = Math.max(0, Math.min(1, dx / 90));
    rStamp.style.opacity = Math.max(0, Math.min(1, -dx / 90));
    sStamp.style.opacity = Math.abs(dx) < 50 ? Math.max(0, Math.min(1, -dy / 110)) : 0;
  });
  const end = () => {
    if (!dragging) return; dragging = false;
    const w = card.offsetWidth;
    if (dx > w * 0.28) return act('keep');
    if (dx < -w * 0.28) return act('remove');
    if (dy < -140 && Math.abs(dx) < 60) return act('skip');
    card.style.transition = 'transform .25s'; card.style.transform = '';
    [kStamp, rStamp, sStamp].forEach(s => s.style.opacity = 0);
  };
  card.addEventListener('pointerup', end); card.addEventListener('pointercancel', end);
}

// ================= PLAYBACK (Web Playback SDK) =================
let player = null, deviceId = null, playerReady = false, userStartedPlayback = false, playing = false, lastState = null, sdkLoading = null;
function setPlayIcon(p) { playing = p; $('btnPlay').textContent = p ? '❚❚' : '▶'; }
function initPlayer() {
  if (sdkLoading) return sdkLoading;
  sdkLoading = new Promise((resolve, reject) => {
    window.onSpotifyWebPlaybackSDKReady = () => {
      player = new Spotify.Player({ name: 'Music Manager', volume: 0.9,
        getOAuthToken: cb => getToken().then(cb).catch(() => toast('Please log in again')) });
      player.addListener('ready', ({ device_id }) => { deviceId = device_id; playerReady = true; resolve(); });
      player.addListener('not_ready', () => { playerReady = false; });
      player.addListener('initialization_error', ({ message }) => reject(new Error(message)));
      player.addListener('authentication_error', () => reject(new Error('Spotify login expired. Log out and back in.')));
      player.addListener('account_error', () => reject(new Error('Playback needs Spotify Premium.')));
      player.addListener('playback_error', ({ message }) => toast('Playback: ' + message));
      player.addListener('autoplay_failed', () => { setPlayIcon(false); toast('Tap ▶ to start audio'); });
      player.addListener('player_state_changed', s => { lastState = s; if (s) setPlayIcon(!s.paused); });
      player.connect();
    };
    const sc = document.createElement('script'); sc.src = 'https://sdk.scdn.co/spotify-player.js';
    sc.onerror = () => reject(new Error("Couldn't load the Spotify player"));
    document.body.appendChild(sc);
    setTimeout(() => reject(new Error('Player took too long to start')), 15000);
  }).catch(e => { sdkLoading = null; throw e; });
  return sdkLoading;
}
async function playCurrent() {
  const t = S && S.tracks[S.index]; if (!t || !deviceId) return;
  const pos = settings.start > 0 && t.dur > 60000 ? Math.floor(t.dur * settings.start) : 0;
  try {
    await api('PUT', `/me/player/play?device_id=${deviceId}`, { uris: [t.uri], position_ms: pos });
    setPlayIcon(true);
  } catch (e) { setPlayIcon(false); toast("Couldn't play: " + e.message); }
}
async function onPlayTap() {
  try {
    if (!playerReady) { $('ptime').textContent = 'Starting player…'; await initPlayer(); }
    if (player.activateElement) await player.activateElement(); // iOS: unlock audio from this tap
    const curUri = S && S.tracks[S.index]?.uri;
    const loaded = lastState && lastState.track_window?.current_track?.uri === curUri;
    if (!userStartedPlayback || !loaded) { userStartedPlayback = true; await playCurrent(); }
    else await player.togglePlay();
  } catch (e) { $('ptime').textContent = ''; toast(e.message, 4500); }
}
async function seekBy(ms) {
  if (!player || !lastState) return;
  const s = await player.getCurrentState(); if (!s) return;
  await player.seek(Math.max(0, Math.min(s.duration - 1000, s.position + ms)));
}
function pause() { if (player && playing) player.pause().catch(() => {}); }
setInterval(async () => {
  if (!player || !playerReady || !$('v-swipe').classList.contains('active')) return;
  const s = await player.getCurrentState().catch(() => null);
  if (s && s.track_window?.current_track) $('ptime').textContent = `${fmtTime(s.position)} / ${fmtTime(s.duration)}`;
}, 1000);

// ================= REVIEW + APPLY =================
function openReview() {
  pause();
  const list = S.tracks.filter(t => S.decisions[t.uri] === 'remove' && !S.applied[t.uri]);
  $('rvName').textContent = S.name;
  $('rvSub').textContent = `${list.length} song${list.length === 1 ? '' : 's'} to move`;
  $('rvList').innerHTML = list.length ? list.map(t => `<div class="item" data-uri="${esc(t.uri)}">
      ${t.art ? `<img src="${esc(t.art)}" alt="" loading="lazy">` : '<div class="ph"></div>'}
      <div class="meta"><div class="t ellipsis">${esc(t.name)}</div><div class="s ellipsis">${esc(t.artist)}${t.copies > 1 ? ` · ${t.copies} copies` : ''}</div></div></div>`).join('')
    : '<p class="dim pad">Nothing to remove yet. Swipe left on songs you don\'t want.</p>';
  $('rvList').querySelectorAll('.item').forEach(el => el.onclick = () => {
    const kept = el.classList.toggle('kept');
    S.decisions[el.dataset.uri] = kept ? 'keep' : 'remove'; save();
    const n = $('rvList').querySelectorAll('.item:not(.kept)').length;
    $('rvSub').textContent = `${n} song${n === 1 ? '' : 's'} to move`;
    $('btnApply').disabled = !n; $('btnApply').textContent = `Move ${n} song${n === 1 ? '' : 's'}`;
  });
  $('btnApply').disabled = !list.length;
  $('btnApply').textContent = `Move ${list.length} song${list.length === 1 ? '' : 's'}`;
  show('review');
}

function apLog(msg) { const d = document.createElement('div'); d.textContent = msg; $('apLog').appendChild(d); $('apLog').scrollTop = 1e9; }
async function getHoldingId() {
  let id = LS.get('holding_id');
  if (id) {
    try { const p = await api('GET', `/playlists/${id}?fields=id,owner(id)`); if (p && p.id) return id; } catch {}
  }
  me = me || await api('GET', '/me');
  const all = await pageAll('/me/playlists?limit=50');
  const found = all.find(p => p.name === HOLDING_NAME && p.owner?.id === me.id);
  if (found) { LS.set('holding_id', found.id); return found.id; }
  const created = await api('POST', '/me/playlists', { name: HOLDING_NAME, public: false,
    description: 'Songs removed with Music Manager. Re-add any you want to keep.' });
  apLog('Created private playlist "' + HOLDING_NAME + '".');
  LS.set('holding_id', created.id);
  return created.id;
}
const chunks = (arr, n) => Array.from({ length: Math.ceil(arr.length / n) }, (_, i) => arr.slice(i * n, i * n + n));

async function applyChanges() {
  const uris = S.tracks.filter(t => S.decisions[t.uri] === 'remove' && !S.applied[t.uri]).map(t => t.uri);
  if (!uris.length) return;
  show('apply');
  $('apLog').innerHTML = ''; $('apIcon').className = 'logo spin'; $('apIcon').textContent = '↻';
  $('apTitle').textContent = 'Moving songs…'; $('apMsg').textContent = "Keep the app open until this finishes.";
  $('btnApplyDone').classList.add('hidden'); $('btnApplyRetry').classList.add('hidden');
  let moved = 0;
  try {
    // 1. Holding playlist
    const hid = await getHoldingId();
    // 2. Add to holding, skipping songs already there (duplicate protection)
    let hold = await playlistUriCounts(hid);
    const toAdd = uris.filter(u => !hold.has(u));
    for (const c of chunks(toAdd, 100)) await api('POST', `/playlists/${hid}/items`, { uris: c });
    apLog(`Added ${toAdd.length} song(s) to Holding${uris.length - toAdd.length ? ` (${uris.length - toAdd.length} already there)` : ''}.`);
    // 3. Verify every song is in holding before touching the source
    hold = await playlistUriCounts(hid);
    const verified = uris.filter(u => hold.has(u));
    const missing = uris.filter(u => !hold.has(u));
    apLog(`Verified ${verified.length} of ${uris.length} in Holding.`);
    if (missing.length) apLog(`${missing.length} could not be verified and will NOT be removed.`);
    // 4. Remove verified songs from source (no snapshot_id: with it, Spotify silently ignored removals in testing)
    let src = await playlistUriCounts(S.pid);
    let targets = verified.filter(u => src.has(u));
    const alreadyGone = verified.filter(u => !src.has(u));
    for (let pass = 0; pass < 4 && targets.length; pass++) {
      for (const c of chunks(targets, 100)) await api('DELETE', `/playlists/${S.pid}/items`, { items: c.map(uri => ({ uri })) });
      await sleep(600);
      src = await playlistUriCounts(S.pid);
      const still = targets.filter(u => src.has(u));
      if (pass === 0 && still.length) apLog(`${still.length} song(s) still present (likely duplicates). Removing again…`);
      targets = still;
    }
    // 5. Record results
    for (const u of verified) if (!src.has(u)) { S.applied[u] = true; moved++; }
    save();
    apLog(`Removed ${moved - alreadyGone.length} song(s) from "${S.name}".${alreadyGone.length ? ` ${alreadyGone.length} were already gone.` : ''}`);
    const failed = uris.length - moved;
    if (failed) {
      $('apIcon').className = 'logo bad'; $('apIcon').textContent = '!';
      $('apTitle').textContent = `${moved} moved, ${failed} not moved`;
      $('apMsg').textContent = 'Nothing was deleted without a verified copy in Holding. You can try again safely.';
      $('btnApplyRetry').classList.remove('hidden');
    } else {
      $('apIcon').className = 'logo ok'; $('apIcon').textContent = '✓';
      $('apTitle').textContent = `${moved} song${moved === 1 ? '' : 's'} moved`;
      $('apMsg').textContent = `They're safe in "${HOLDING_NAME}" if you change your mind.`;
    }
  } catch (e) {
    save();
    $('apIcon').className = 'logo bad'; $('apIcon').textContent = '!';
    $('apTitle').textContent = 'Stopped';
    $('apMsg').textContent = `${e.message} Your songs are safe: removal only happens after they're verified in Holding. Try again to resume.`;
    $('btnApplyRetry').classList.remove('hidden');
  }
  $('btnApplyDone').classList.remove('hidden');
}

// ================= WIRING =================
$('btnLogin').onclick = login;
$('btnSettings').onclick = () => { $('optAuto').checked = settings.autoplay; $('optStart').value = String(settings.start); $('sheet').classList.remove('hidden'); };
$('btnCloseSheet').onclick = () => $('sheet').classList.add('hidden');
$('sheet').onclick = e => { if (e.target.id === 'sheet') $('sheet').classList.add('hidden'); };
$('optAuto').onchange = e => { settings.autoplay = e.target.checked; LS.set('settings', settings); };
$('optStart').onchange = e => { settings.start = Number(e.target.value); LS.set('settings', settings); };
$('btnLogout').onclick = () => { if (!confirm('Log out on this device? Your swipe progress is kept.')) return; LS.del('token'); me = null; $('sheet').classList.add('hidden'); show('login'); };
$('btnBack').onclick = () => { pause(); S = null; loadPicker(); };
$('btnReview').onclick = openReview;
$('btnReviewBack').onclick = () => { show('swipe'); renderCards(); };
$('btnApply').onclick = () => {
  const n = S.tracks.filter(t => S.decisions[t.uri] === 'remove' && !S.applied[t.uri]).length;
  if (confirm(`Move ${n} song${n === 1 ? '' : 's'} from "${S.name}" to "${HOLDING_NAME}"?`)) applyChanges();
};
$('btnApplyRetry').onclick = applyChanges;
$('btnApplyDone').onclick = () => { show('swipe'); renderCards(); };
$('btnKeep').onclick = () => act('keep');
$('btnRemove').onclick = () => act('remove');
$('btnSkip').onclick = () => act('skip');
$('btnUndo').onclick = undo;
$('btnPlay').onclick = onPlayTap;
$('btnBack15').onclick = () => seekBy(-15000);
$('btnFwd15').onclick = () => seekBy(15000);

(async () => {
  $('clientId').value = LS.get('client_id') || '';
  await handleRedirect();
  if (LS.get('token')) loadPicker(); else show('login');
})();
