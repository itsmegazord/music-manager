// Music Manager v1: swipe-clean your own Spotify playlists.
// Plain JS, no server. Tokens, settings and progress live only in this device's localStorage.

const SCOPES = [
  'user-read-private', 'user-read-email',
  'playlist-read-private', 'playlist-read-collaborative',
  'playlist-modify-private', 'playlist-modify-public',
  'streaming', 'user-read-playback-state', 'user-modify-playback-state'
].join(' ');
const API = 'https://api.spotify.com/v1';
const HOLDING_NAME = 'Music Manager Holding';   // retired: its songs get merged into Free Agents
const FREE_AGENTS_NAME = 'Free Agents';
// Playlists that stay. Everything else gets merged into Free Agents. Can be changed per playlist on the merge screen.
const KEPT_NAMES = ['João Félix', 'Yaya Touré', 'Sergio Busquets', "N'Golo Kanté", 'Ben Yedder', 'Ronaldinho',
                    'Giovanni dos Santos', 'Dimitri Payet', 'Rides with Kenna'];
const REDIRECT_URI = location.origin + location.pathname.replace(/index\.html$/, '');

const $ = id => document.getElementById(id);
const LS = {
  get: k => { try { return JSON.parse(localStorage.getItem('mm_' + k)); } catch { return null; } },
  set: (k, v) => { try { localStorage.setItem('mm_' + k, JSON.stringify(v)); return true; } catch { toast('Storage full: progress may not save'); return false; } },
  del: k => { try { localStorage.removeItem('mm_' + k); } catch {} }
};
const normName = s => (s || '').normalize('NFD').replace(/[\u0300-\u036f]/g, '').replace(/[’‘`]/g, "'").replace(/\s+/g, ' ').trim().toLowerCase();
// "Free Agents", "Free Agents — Unassigned", "🆓 free agents" ...
const isInboxName = n => /^[^\p{L}\p{N}]*free\s*agents\b/iu.test((n || '').trim());
function isKept(p) {
  if (!p || isInboxName(p.name)) return false;
  const o = LS.get('kept_override') || {};
  if (p.id in o) return !!o[p.id];
  return KEPT_NAMES.some(k => normName(k) === normName(p.name));
}
const sleep = ms => new Promise(r => setTimeout(r, ms));
const esc = s => String(s ?? '').replace(/[&<>"']/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
const fmtTime = ms => { const s = Math.max(0, Math.round(ms / 1000)); return `${Math.floor(s / 60)}:${String(s % 60).padStart(2, '0')}`; };
const settings = Object.assign({ autoplay: true, start: 0.33, goal: 20 }, LS.get('settings') || {});

// ---------- look: colorful accents + blurred album art behind the app ----------
const PALETTE = ['#ff5f6d', '#ffb347', '#1ed760', '#4facfe', '#c471f5', '#f857a6', '#43e97b', '#fa709a', '#30cfd0', '#f6d365'];
const accent = s => { let h = 0; for (const c of String(s || '')) h = (h * 31 + c.codePointAt(0)) >>> 0; return PALETTE[h % PALETTE.length]; };
function setBg(url) {
  const bg = document.getElementById('bgArt'); if (!bg) return;
  bg.style.backgroundImage = url ? `url("${String(url).replace(/"/g, '')}")` : '';
  document.body.classList.toggle('has-art', !!url);
}

// ---------- progress stats: songs sorted per day, streak ----------
const dayKey = d => d.toLocaleDateString('en-CA');
function bumpStats(n) {
  const st = LS.get('stats') || { days: {} }; const k = dayKey(new Date());
  st.days[k] = Math.max(0, (st.days[k] || 0) + n); LS.set('stats', st);
}
function statsSummary() {
  const days = (LS.get('stats') || { days: {} }).days, d = new Date();
  const today = days[dayKey(d)] || 0;
  if (!today) d.setDate(d.getDate() - 1);
  let streak = 0; while (days[dayKey(d)]) { streak++; d.setDate(d.getDate() - 1); }
  return { today, streak };
}
function copyText(text) {
  return navigator.clipboard.writeText(text).catch(() => {
    const ta = document.createElement('textarea'); ta.value = text; ta.setAttribute('readonly', ''); ta.style.position = 'fixed'; ta.style.opacity = '0';
    document.body.appendChild(ta); ta.select(); ta.setSelectionRange(0, text.length); document.execCommand('copy'); ta.remove(); pinViewport();
  });
}

let toastTimer;
function toast(msg, ms = 2800) {
  const t = $('toast'); t.textContent = msg; t.classList.remove('hidden');
  clearTimeout(toastTimer); toastTimer = setTimeout(() => t.classList.add('hidden'), ms);
}
function show(view) {
  document.body.dataset.view = view;
  if (view !== 'swipe') setBg(null);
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
let owned = [];                 // [{id, name}] playlists you own (for chips)
const plContents = new Map();   // pid -> Set of track URIs (for "already in" check)
async function loadContents(pid, force) {
  if (!force && plContents.has(pid)) return plContents.get(pid);
  const set = new Set((await playlistUriCounts(pid)).keys());
  plContents.set(pid, set);
  return set;
}
let contentsLoading = false;
async function loadAllContents() {
  if (contentsLoading) return; contentsLoading = true;
  try {
    for (const p of chipPlaylists()) {
      if (!plContents.has(p.id)) { try { await loadContents(p.id); } catch {} if (S) renderChips(); }
    }
  } finally { contentsLoading = false; }
}
async function loadPicker() {
  show('picker');
  $('plList').innerHTML = '<p class="dim pad">Loading…</p>';
  try {
    me = me || await api('GET', '/me');
    const all = await pageAll('/me/playlists?limit=50');
    const rank = p => isInboxName(p.name) ? 0 : isKept(p) ? 1 : 2;
    owned = all.filter(p => p.owner && p.owner.id === me.id && p.name !== HOLDING_NAME && !p.name.startsWith('MM Test'))
      .sort((a, b) => rank(a) - rank(b));
    LS.set('owned', owned.map(p => ({ id: p.id, name: p.name })));
    const first = (me.display_name || '').trim().split(/\s+/)[0];
    const hr = new Date().getHours();
    $('helloName').textContent = `${hr < 12 ? 'Good morning' : hr < 18 ? 'Good afternoon' : 'Good evening'}${first ? ', ' + first : ''}`;
    const st = statsSummary();
    $('helloStats').textContent = st.today || st.streak
      ? `${st.streak ? `🔥 ${st.streak}-day streak · ` : ''}${plural(st.today, 'song')} sorted today`
      : 'Sort a few songs to start a streak';
    if (!owned.length) { $('plList').innerHTML = '<p class="dim pad">No playlists you own were found.</p>'; return; }
    const card = (p, hero) => {
      const s = LS.get('session_' + p.id);
      const n = (p.items || p.tracks || {}).total;
      const img = (p.images || [])[0]?.url;
      let pct = 0, tag = '';
      if (s && s.tracks.length) {
        const done = s.tracks.filter(t => s.decisions[t.uri] && s.decisions[t.uri] !== 'skip').length;
        pct = Math.round(done / s.tracks.length * 100); tag = `<span class="ptag">${done}/${s.tracks.length}</span>`;
      }
      return `<div class="pcard ${hero ? 'hero' : ''}" data-id="${esc(p.id)}" data-name="${esc(p.name)}" style="--acc:${accent(p.name)}">
        <div class="pcov" ${img ? `style="background-image:url('${esc(img)}')"` : ''}>${img ? '' : `<span>${esc([...p.name][0] || '♪')}</span>`}</div>
        <div class="pbody"><div class="pname ellipsis">${esc(p.name)}</div>
        <div class="pmeta">${n != null ? plural(n, 'song') : ''}${hero ? ' · your review inbox' : ''}</div>
        ${pct ? `<div class="pbar"><div style="width:${pct}%"></div></div>` : ''}</div>${tag}</div>`;
    };
    const fa = owned.filter(p => isInboxName(p.name)), kept = owned.filter(isKept), rest = owned.filter(p => !isInboxName(p.name) && !isKept(p));
    $('plList').innerHTML = fa.map(p => card(p, true)).join('')
      + (kept.length ? `<h3 class="sec">Keepers</h3><div class="pgrid">${kept.map(p => card(p)).join('')}</div>` : '')
      + (rest.length ? `<h3 class="sec">${kept.length ? 'Everything else' : 'Your playlists'}</h3><div class="pgrid">${rest.map(p => card(p)).join('')}</div>` : '');
    $('plList').querySelectorAll('.pcard').forEach(el => el.onclick = () => openSession(el.dataset.id, el.dataset.name));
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
  S.adds = S.adds || {};             // uri -> [target playlist ids]
  S.addsApplied = S.addsApplied || {}; // `${uri}|${pid}` -> true
  if (!owned.length) owned = LS.get('owned') || [];
  sessionCount = 0; goalPending = false;
  show('swipe');
  renderCards();
  loadAllContents();
  initPlayer().catch(() => {});
}

// ---------- "Keep + add to" chips ----------
let sel = new Set();
function chipPlaylists() {
  const usage = LS.get('chip_usage') || {};
  return owned.filter(p => (!S || p.id !== S.pid) && isKept(p))
    .map(p => ({ id: p.id, name: p.name, n: usage[p.id] || 0 }))
    .sort((a, b) => b.n - a.n || a.name.localeCompare(b.name));
}
function renderChips() {
  const t = S && S.tracks[S.index];
  const box = $('chips');
  if (!t) { box.innerHTML = ''; return; }
  const scroll = box.scrollLeft;
  box.innerHTML = chipPlaylists().map(p => {
    const has = plContents.get(p.id)?.has(t.uri);
    return `<button class="chip ${sel.has(p.id) ? 'on' : ''} ${has ? 'has' : ''}" data-id="${esc(p.id)}" ${has ? 'disabled' : ''}>${has ? '✓ ' : ''}${esc(p.name)}</button>`;
  }).join('');
  box.scrollLeft = scroll;
  box.querySelectorAll('.chip').forEach(c => c.onclick = () => {
    sel.has(c.dataset.id) ? sel.delete(c.dataset.id) : sel.add(c.dataset.id);
    c.classList.toggle('on', sel.has(c.dataset.id));
  });
}

function remaining() { return S.tracks.length - S.index; }
function pendingAddTargets(uri) {
  if (S.decisions[uri] !== 'keep') return [];
  return (S.adds[uri] || []).filter(pid => !S.addsApplied[uri + '|' + pid]);
}
const faSession = () => !!S && isInboxName(S.name);
function counts() {
  let keep = 0, remove = 0, skip = 0, pending = 0, adds = 0;
  for (const t of S.tracks) {
    const d = S.decisions[t.uri];
    if (d === 'keep') { keep++; if (pendingAddTargets(t.uri).length) adds++; }
    else if (d === 'skip') skip++;
    else if (d === 'remove') { remove++; if (!S.applied[t.uri]) pending++; }
  }
  return { keep, remove, skip, pending, adds };
}
function updateHeader() {
  const c = counts();
  $('swTitle').textContent = S.name;
  $('swProgress').textContent = `${Math.min(S.index + 1, S.tracks.length)} of ${S.tracks.length} · ${c.pending} to remove${c.adds ? ` · ${c.adds} to add` : ''}`;
  $('swBar').style.width = (S.tracks.length ? (S.index / S.tracks.length) * 100 : 0) + '%';
  const total = c.pending + c.adds;
  const word = faSession() ? 'Done organizing' : 'Review';
  $('btnReview').textContent = total ? `${word} (${total})` : word;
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
      <p>${c.keep} kept · ${c.pending} to remove · ${c.adds} to add elsewhere · ${c.skip} skipped</p>
      ${c.pending || c.adds ? '<button class="primary" id="btnEndReview">Review changes</button>' : ''}
      ${c.skip ? '<p><button id="btnRedoSkips">Go through skipped songs</button></p>' : ''}
      <p><button id="btnStartOver">Start over</button></p></div></div>`;
    $('btnEndReview') && ($('btnEndReview').onclick = openReview);
    $('btnRedoSkips') && ($('btnRedoSkips').onclick = redoSkips);
    $('btnStartOver').onclick = startOver;
    sel = new Set(); renderChips();
    pause();
    return;
  }
  const cur = S.tracks[S.index], next = S.tracks[S.index + 1];
  setBg(cur.artBig || cur.art);
  stack.innerHTML = (next ? cardHTML(next, 'next') : '') + cardHTML(cur, 'top');
  attachSwipe(stack.querySelector('.card.top'));
  if (pausedAt && pausedAt.uri !== cur.uri) pausedAt = null;
  sel = new Set((S.adds[cur.uri] || []).filter(pid => !S.addsApplied[cur.uri + '|' + pid])); // restores picks after undo
  $('chips').scrollLeft = 0;
  renderChips();
  if (playerReady && settings.autoplay && userStartedPlayback) playCurrent();
  else setPlayIcon(false);
}

function decide(kind) {
  if (!S || S.index >= S.tracks.length) return;
  const t = S.tracks[S.index];
  S.decisions[t.uri] = kind;
  if (kind === 'keep' && sel.size) {
    S.adds[t.uri] = [...sel];
    const usage = LS.get('chip_usage') || {};
    sel.forEach(pid => usage[pid] = (usage[pid] || 0) + 1);
    LS.set('chip_usage', usage);
  } else if (!Object.keys(S.addsApplied).some(k => k.startsWith(t.uri + '|'))) delete S.adds[t.uri];
  S.history.push(t.uri);
  if (S.history.length > 200) S.history.shift();
  S.index++;
  save();
  if (kind !== 'skip') {
    bumpStats(1); sessionCount++;
    if (settings.goal && sessionCount % settings.goal === 0) goalPending = true;
  }
}
// ---------- session goal ("do 20 songs") ----------
let sessionCount = 0, goalPending = false;
function maybeCelebrate() {
  if (!goalPending) return; goalPending = false;
  const st = statsSummary();
  $('goalTitle').textContent = `${sessionCount} songs sorted`;
  $('goalMsg').textContent = `${st.streak > 1 ? `🔥 ${st.streak}-day streak. ` : ''}Take a break and apply what you've got, or keep going.`;
  pause();
  $('goalSheet').classList.remove('hidden');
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
  setTimeout(() => { decide(kind); renderCards(); busy = false; maybeCelebrate(); }, card ? 260 : 0);
}
function undo() {
  if (!S || !S.history.length || busy) return;
  const uri = S.history.pop();
  if (S.applied[uri] || (S.movedOut || {})[uri]) { toast(faSession() ? 'That change was already applied in Spotify.' : 'That song was already moved to Free Agents. Add it back from there.', 4500); S.history.push(uri); return; }
  if (Object.keys(S.addsApplied).some(k => k.startsWith(uri + '|'))) toast('Additions already applied for that song stay in place.');
  // keep S.adds[uri] so the chips re-light; decide() overwrites it
  if (S.decisions[uri] && S.decisions[uri] !== 'skip') { bumpStats(-1); sessionCount = Math.max(0, sessionCount - 1); }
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
// iOS rules this code follows:
//  - activateElement() must run synchronously inside the tap, before any await.
//  - The player is started in the background when a playlist opens, so it is ready before the first tap.
//  - If another app (e.g. Spotify) takes over playback, our device goes inactive; we then
//    re-send the track to our own device instead of calling resume on a dead session.
let player = null, deviceId = null, playerReady = false, userStartedPlayback = false, playing = false, lastState = null, sdkLoading = null;
let readyWaiters = [];
function setPlayIcon(p) { playing = p; $('btnPlay').textContent = p ? '❚❚' : '▶'; }
function waitReady(ms = 10000) {
  if (playerReady) return Promise.resolve();
  return new Promise((res, rej) => { readyWaiters.push(res); setTimeout(() => rej(new Error('Player not ready yet, tap ▶ again')), ms); });
}
function initPlayer() {
  if (sdkLoading) return sdkLoading;
  sdkLoading = new Promise((resolve, reject) => {
    window.onSpotifyWebPlaybackSDKReady = () => {
      player = new Spotify.Player({ name: 'Music Manager', volume: 0.9,
        getOAuthToken: cb => getToken().then(cb).catch(() => toast('Please log in again')) });
      player.addListener('ready', ({ device_id }) => {
        deviceId = device_id; playerReady = true; resolve();
        readyWaiters.splice(0).forEach(r => r());
        if (!userStartedPlayback) $('ptime').textContent = 'Tap ▶ to listen';
      });
      player.addListener('not_ready', () => { playerReady = false; });
      player.addListener('initialization_error', ({ message }) => reject(new Error(message)));
      player.addListener('authentication_error', () => toast('Spotify login expired. Log out and back in.', 4500));
      player.addListener('account_error', () => toast('Playback needs Spotify Premium.', 4500));
      player.addListener('playback_error', ({ message }) => toast('Playback: ' + message));
      player.addListener('autoplay_failed', () => { setPlayIcon(false); toast('Tap ▶ to start audio'); });
      player.addListener('player_state_changed', s => { lastState = s; setPlayIcon(!!(s && !s.paused)); if (s && s.paused && s.position > 0 && s.track_window?.current_track) pausedAt = { uri: s.track_window.current_track.uri, pos: s.position }; });
      player.connect();
    };
    const sc = document.createElement('script'); sc.src = 'https://sdk.scdn.co/spotify-player.js';
    sc.onerror = () => reject(new Error("Couldn't load the Spotify player"));
    document.body.appendChild(sc);
  }).catch(e => { sdkLoading = null; throw e; });
  return sdkLoading;
}
async function reconnect() {
  if (!player) return initPlayer();
  playerReady = false;
  try { player.disconnect(); } catch {}
  await player.connect();
  await waitReady(8000);
}
// Sends the current card's song to this app's player (also takes playback back from other devices).
let pausedAt = null; // { uri, pos } remembered when you pause, so resume continues from there
async function playCurrent(retry = true) {
  const t = S && S.tracks[S.index]; if (!t) return;
  if (!playerReady) { try { await waitReady(8000); } catch { if (retry) { await reconnect(); return playCurrent(false); } } }
  const pos = pausedAt && pausedAt.uri === t.uri && pausedAt.pos < t.dur - 3000 ? pausedAt.pos
    : settings.start > 0 && t.dur > 60000 ? Math.floor(t.dur * settings.start) : 0;
  try {
    await api('PUT', `/me/player/play?device_id=${deviceId}`, { uris: [t.uri], position_ms: pos });
    setPlayIcon(true);
  } catch (e) {
    if (retry && (e.status === 404 || e.status === 502)) { await reconnect().catch(() => {}); return playCurrent(false); }
    setPlayIcon(false); toast("Couldn't play: " + e.message);
  }
}
function onPlayTap() {
  // MUST be synchronous and first: unlocks audio on iOS for this tap.
  try { if (player && player.activateElement) player.activateElement(); } catch {}
  (async () => {
    try {
      if (!player) { $('ptime').textContent = 'Starting player…'; await initPlayer(); try { player.activateElement && player.activateElement(); } catch {} }
      const curUri = S && S.tracks[S.index]?.uri;
      if (playing) {
        const st = await player.getCurrentState().catch(() => null);
        if (st && st.track_window?.current_track?.uri === curUri) pausedAt = { uri: curUri, pos: st.position };
        await player.pause(); setPlayIcon(false); return;
      }
      userStartedPlayback = true;
      const s = playerReady ? await player.getCurrentState().catch(() => null) : null; // null = our device isn't the active one
      if (s && s.track_window?.current_track?.uri === curUri) {
        await player.resume();
        let ok = false;
        for (let i = 0; i < 6 && !ok; i++) { await sleep(300); const s2 = await player.getCurrentState().catch(() => null); ok = !!(s2 && !s2.paused); }
        if (!ok) await playCurrent(); // resume didn't take: re-send the song at the paused position
      } else await playCurrent();
    } catch (e) { toast(e.message, 4000); }
  })();
}
async function seekBy(ms) {
  if (!player) return;
  const s = await player.getCurrentState(); if (!s) { toast('Tap ▶ first'); return; }
  await player.seek(Math.max(0, Math.min(s.duration - 1000, s.position + ms)));
}
function pause() { if (player && playing) player.pause().catch(() => {}); }
setInterval(async () => {
  if (!player || !playerReady || !$('v-swipe').classList.contains('active')) return;
  const s = await player.getCurrentState().catch(() => null);
  if (s && s.track_window?.current_track) $('ptime').textContent = `${fmtTime(s.position)} / ${fmtTime(s.duration)}`;
  else if (userStartedPlayback && playing) setPlayIcon(false); // another device took over
}, 1000);

// ================= iOS LAYOUT FIX =================
// Home-screen apps on iOS can end up with the page shifted after the keyboard, a login redirect,
// a confirm dialog or switching apps, making taps land above the button. Keep the page pinned.
function pinViewport() { if (window.scrollX || window.scrollY) window.scrollTo(0, 0); }
['resize', 'orientationchange', 'pageshow', 'focusout'].forEach(ev => window.addEventListener(ev, () => setTimeout(pinViewport, 60)));
window.visualViewport && window.visualViewport.addEventListener('resize', () => setTimeout(pinViewport, 60));
document.addEventListener('visibilitychange', () => { if (!document.hidden) setTimeout(pinViewport, 60); });
window.addEventListener('scroll', pinViewport, { passive: true });

// ================= REVIEW + APPLY =================
const plName = pid => (owned.find(p => p.id === pid) || {}).name || 'playlist';
const plural = (n, w) => `${n} ${w}${n === 1 ? '' : 's'}`;
function reviewCounts() {
  const rem = S.tracks.filter(t => S.decisions[t.uri] === 'remove' && !S.applied[t.uri]).length;
  const out = faSession() ? S.tracks.filter(t => S.decisions[t.uri] === 'keep' && (S.adds[t.uri] || []).length && !(S.movedOut || {})[t.uri]).length : 0;
  let adds = 0; for (const t of S.tracks) adds += pendingAddTargets(t.uri).length;
  return { rem, adds, out };
}
function refreshReviewButton() {
  const { rem, adds, out } = reviewCounts();
  const parts = [];
  if (adds) parts.push(`add ${plural(adds, 'song')}`);
  if (rem) parts.push(faSession() ? `delete ${rem}` : `move ${rem}`);
  if (out && !adds) parts.push(`file ${out}`);
  $('btnApply').disabled = !(rem || adds || out);
  $('btnApply').textContent = parts.length ? 'Apply: ' + parts.join(', ') : 'Nothing to apply';
  $('btnApply').classList.toggle('danger', !!rem);
  $('rvSub').textContent = `${plural(rem, 'removal')} · ${plural(adds, 'addition')}`;
}
function openReview() {
  pause();
  const remList = S.tracks.filter(t => S.decisions[t.uri] === 'remove' && !S.applied[t.uri]);
  const addList = S.tracks.filter(t => pendingAddTargets(t.uri).length);
  const row = (t, extra) => `<div class="item" data-uri="${esc(t.uri)}">
      ${t.art ? `<img src="${esc(t.art)}" alt="" loading="lazy">` : '<div class="ph"></div>'}
      <div class="meta"><div class="t ellipsis">${esc(t.name)}</div><div class="s ellipsis">${esc(t.artist)}</div>${extra}</div></div>`;
  const fa = faSession();
  $('rvAddHead').textContent = fa ? 'Move out of Free Agents' : 'Add to other playlists';
  $('rvAddNote').textContent = fa ? 'Copied to these playlists, checked, then taken out of Free Agents. Tap a song to cancel.' : 'Tap a song to cancel its additions.';
  $('rvRemHead').textContent = fa ? 'Delete from your playlists' : 'Send to Free Agents';
  $('rvRemNote').innerHTML = fa ? 'Taken out of <b>Free Agents</b>, so they won\'t be in any of your playlists. The songs stay on Spotify. Tap a song to keep it instead.'
    : `Copied to <b>Free Agents</b>, checked, then removed from <b>${esc(S.name)}</b>. Tap a song to keep it instead.`;
  ['rvAddHead', 'rvAddNote', 'rvAdds'].forEach(id => $(id).classList.toggle('hidden', !addList.length));
  ['rvRemHead', 'rvRemNote', 'rvList'].forEach(id => $(id).classList.toggle('hidden', !remList.length));
  $('rvAdds').innerHTML = addList.map(t => row(t, `<div class="to ellipsis">+ ${pendingAddTargets(t.uri).map(p => esc(plName(p))).join(', ')}</div>`)).join('');
  $('rvList').innerHTML = remList.map(t => row(t, t.copies > 1 ? `<div class="s">${t.copies} copies</div>` : '')).join('');
  if (!addList.length && !remList.length) $('rvAdds').innerHTML = '<p class="dim">Nothing to apply yet.</p>', $('rvAdds').classList.remove('hidden');
  // tap an addition row: cancel its unapplied additions (tap again to restore)
  $('rvAdds').querySelectorAll('.item').forEach(el => {
    const saved = [...(S.adds[el.dataset.uri] || [])];
    el.onclick = () => {
      const off = el.classList.toggle('kept');
      S.adds[el.dataset.uri] = off ? saved.filter(p => S.addsApplied[el.dataset.uri + '|' + p]) : saved;
      save(); refreshReviewButton();
    };
  });
  // tap a removal row: keep it instead
  $('rvList').querySelectorAll('.item').forEach(el => el.onclick = () => {
    const kept = el.classList.toggle('kept');
    S.decisions[el.dataset.uri] = kept ? 'keep' : 'remove'; save(); refreshReviewButton();
  });
  refreshReviewButton();
  show('review');
}

function apLog(msg) { const d = document.createElement('div'); d.textContent = msg; $('apLog').appendChild(d); $('apLog').scrollTop = 1e9; }
// Finds your Free Agents playlist, or creates a private one if it doesn't exist.
async function getFreeAgentsId() {
  let id = LS.get('fa_id');
  if (id) {
    try { const p = await api('GET', `/playlists/${id}?fields=id,name`); if (p && p.id && isInboxName(p.name)) return id; } catch {}
  }
  me = me || await api('GET', '/me');
  const all = (await pageAll('/me/playlists?limit=50')).filter(p => p.owner?.id === me.id);
  const found = all.find(p => p.name === FREE_AGENTS_NAME) || all.find(p => isInboxName(p.name));
  if (found) { LS.set('fa_id', found.id); return found.id; }
  const created = await api('POST', '/me/playlists', { name: FREE_AGENTS_NAME, public: false,
    description: "Songs that don't have a playlist yet. Sorted with Music Manager." });
  apLog(`Created private playlist "${FREE_AGENTS_NAME}".`);
  LS.set('fa_id', created.id);
  return created.id;
}
const chunks = (arr, n) => Array.from({ length: Math.ceil(arr.length / n) }, (_, i) => arr.slice(i * n, i * n + n));

// Adds songs to a playlist, skipping ones already there, then verifies. Returns the set of verified URIs.
async function addVerified(pid, uris) {
  let have = await loadContents(pid, true);
  const toAdd = uris.filter(u => !have.has(u));
  for (const c of chunks(toAdd, 100)) await api('POST', `/playlists/${pid}/items`, { uris: c });
  have = await loadContents(pid, true);
  return { added: toAdd.length, already: uris.length - toAdd.length, verified: new Set(uris.filter(u => have.has(u))) };
}

// Removes every copy of these songs from a playlist and re-reads until they're gone (up to 4 passes).
// Callers must only pass songs that are already verified somewhere else (or that you chose to delete).
// No snapshot_id: with it, Spotify silently ignored removals in testing.
async function removeAllCopies(pid, uris) {
  let src = await playlistUriCounts(pid);
  const already = uris.filter(u => !src.has(u)).length;
  let targets = uris.filter(u => src.has(u));
  for (let pass = 0; pass < 4 && targets.length; pass++) {
    for (const c of chunks(targets, 100)) await api('DELETE', `/playlists/${pid}/items`, { items: c.map(uri => ({ uri })) });
    await sleep(600);
    src = await playlistUriCounts(pid);
    targets = targets.filter(u => src.has(u));
  }
  plContents.set(pid, new Set(src.keys()));
  return { gone: new Set(uris.filter(u => !src.has(u))), already };
}

// A list on this device of songs you deleted from Free Agents, so you can find them again.
function logRemoved(tracks) {
  const log = LS.get('removed_log') || [];
  const at = new Date().toISOString();
  tracks.forEach(t => log.push({ uri: t.uri, name: t.name, artist: t.artist, at }));
  LS.set('removed_log', log.slice(-2000));
}

async function applyChanges() {
  const fa = faSession();
  const remUris = S.tracks.filter(t => S.decisions[t.uri] === 'remove' && !S.applied[t.uri]).map(t => t.uri);
  S.movedOut = S.movedOut || {};
  const byTarget = new Map();
  for (const t of S.tracks) for (const pid of pendingAddTargets(t.uri)) {
    if (!byTarget.has(pid)) byTarget.set(pid, []); byTarget.get(pid).push(t.uri);
  }
  const needsMoveOut = () => fa ? S.tracks.filter(t => S.decisions[t.uri] === 'keep' && (S.adds[t.uri] || []).length
    && S.adds[t.uri].every(pid => S.addsApplied[t.uri + '|' + pid]) && !S.movedOut[t.uri]).map(t => t.uri) : [];
  if (!remUris.length && !byTarget.size && !needsMoveOut().length) return;
  show('apply');
  $('apLog').innerHTML = ''; $('apIcon').className = 'logo spin'; $('apIcon').textContent = '↻';
  $('apTitle').textContent = 'Applying changes…'; $('apMsg').textContent = 'Keep the app open until this finishes.';
  $('btnApplyDone').classList.add('hidden'); $('btnApplyRetry').classList.add('hidden');
  let addOk = 0, addFail = 0, moved = 0, remFail = 0, outOk = 0, outFail = 0;
  try {
    // 1. Additions (copies), each verified
    for (const [pid, uris] of byTarget) {
      const r = await addVerified(pid, uris);
      for (const u of uris) { if (r.verified.has(u)) { S.addsApplied[u + '|' + pid] = true; addOk++; } else addFail++; }
      save();
      apLog(`"${plName(pid)}": added ${r.added}${r.already ? `, ${r.already} already there` : ''}.`);
    }
    // 2. Free Agents only: songs whose copies are ALL verified leave Free Agents
    const outUris = needsMoveOut();
    if (outUris.length) {
      const g = await removeAllCopies(S.pid, outUris);
      for (const u of outUris) { if (g.gone.has(u)) { S.movedOut[u] = true; outOk++; } else outFail++; }
      save();
      apLog(`Took ${outOk} out of "${S.name}" (now in their playlists).`);
    }
    // 3. Removals
    if (remUris.length) {
      let ok = remUris;
      if (!fa) {   // copy to Free Agents first, verify, and only then remove from this playlist
        const faId = await getFreeAgentsId();
        const h = await addVerified(faId, remUris);
        ok = remUris.filter(u => h.verified.has(u));
        apLog(`Free Agents: added ${h.added}${h.already ? `, ${h.already} already there` : ''}. Verified ${ok.length} of ${remUris.length}.`);
        if (ok.length < remUris.length) apLog(`${remUris.length - ok.length} could not be verified and will NOT be removed.`);
      }
      const g = await removeAllCopies(S.pid, ok);
      const gone = S.tracks.filter(t => ok.includes(t.uri) && g.gone.has(t.uri));
      gone.forEach(t => { S.applied[t.uri] = true; });
      if (fa) logRemoved(gone);
      moved = gone.length;
      remFail = remUris.length - moved;
      save();
      apLog(fa ? `Deleted ${moved} from "${S.name}".` : `Removed ${moved} from "${S.name}" (safe in Free Agents).`);
    }
    const summary = [];
    if (addOk) summary.push(plural(addOk, 'addition'));
    if (outOk) summary.push(`${outOk} out of Free Agents`);
    if (moved) summary.push(fa ? `${moved} deleted` : `${moved} sent to Free Agents`);
    const bad = addFail + remFail + outFail;
    if (bad) {
      $('apIcon').className = 'logo bad'; $('apIcon').textContent = '!';
      $('apTitle').textContent = `${bad} change${bad === 1 ? '' : 's'} didn't go through`;
      $('apMsg').textContent = 'Nothing was taken out of a playlist without a verified copy first. Trying again is safe.';
      $('btnApplyRetry').classList.remove('hidden');
    } else {
      $('apIcon').className = 'logo ok'; $('apIcon').textContent = '✓';
      $('apTitle').textContent = summary.join(' · ') || 'Done';
      $('apMsg').textContent = fa ? 'Every change was checked in Spotify afterward.' : (moved ? 'Removed songs are in Free Agents if you change your mind.' : 'All done.');
    }
  } catch (e) {
    save();
    $('apIcon').className = 'logo bad'; $('apIcon').textContent = '!';
    $('apTitle').textContent = 'Stopped';
    $('apMsg').textContent = `${e.message} Nothing is taken out of a playlist until its copy is verified. Try again to resume.`;
    $('btnApplyRetry').classList.remove('hidden');
  }
  $('btnApplyDone').classList.remove('hidden');
}

// Names of old setup/test playlists, kept out of lists and exports.
const isTestName = n => /^(Swipe Test|Swipe Extra|MM Test)/.test(n || '');

// ================= EXPORT PLAYLISTS (for ChatGPT) =================
// Read-only: lists each playlist you own with song count, visibility, description, top artists and release years.
function decodeEntities(str) { const t = document.createElement('textarea'); t.innerHTML = str || ''; return t.value; }
async function exportPlaylists() {
  const btn = $('btnExport'); btn.disabled = true;
  try {
    me = me || await api('GET', '/me');
    const all = await pageAll('/me/playlists?limit=50');
    const mine = all.filter(p => p.owner?.id === me.id && !isTestName(p.name));
    const out = [`My Spotify playlists (${mine.length}), exported ${new Date().toLocaleDateString()}`, ''];
    let i = 0;
    for (const p of mine) {
      btn.textContent = `Reading ${++i} of ${mine.length}…`;
      let tracks = [];
      try { tracks = (await pageAll(`/playlists/${p.id}/items?limit=50`)).map(entryTrack).filter(t => t && t.type === 'track'); } catch {}
      const artists = new Map();
      tracks.forEach(t => { const a = t.artists?.[0]?.name; if (a) artists.set(a, (artists.get(a) || 0) + 1); });
      const top = [...artists].sort((a, b) => b[1] - a[1]).slice(0, 6).map(([a, n]) => `${a} (${n})`).join(', ');
      const years = tracks.map(t => parseInt((t.album?.release_date || '').slice(0, 4))).filter(Boolean).sort((a, b) => a - b);
      const yr = years.length ? `${years[0]}-${years[years.length - 1]}, median ${years[Math.floor(years.length / 2)]}` : 'n/a';
      const desc = decodeEntities(p.description).trim();
      out.push(`${i}. ${p.name}${p.name === HOLDING_NAME ? ' [holding area for removed songs]' : ''}`);
      out.push(`   ${plural(tracks.length, "song")}, ${p.public ? 'public' : 'private'}${p.collaborative ? ', collaborative' : ''}`);
      if (desc) out.push(`   Description: ${desc}`);
      if (top) out.push(`   Top artists: ${top}`);
      out.push(`   Release years: ${yr}`);
      out.push('');
    }
    $('exportText').value = out.join('\n');
    $('sheet').classList.add('hidden');
    $('exportSheet').classList.remove('hidden');
  } catch (e) { toast("Export failed: " + e.message, 5000); }
  finally { btn.disabled = false; btn.textContent = 'Export my playlists'; }
}
async function copyExport() {
  const ta = $('exportText');
  try { await navigator.clipboard.writeText(ta.value); toast('Copied. Paste it into ChatGPT.'); }
  catch { ta.removeAttribute('readonly'); ta.focus(); ta.select(); ta.setSelectionRange(0, ta.value.length); document.execCommand('copy'); ta.setAttribute('readonly', ''); ta.blur(); pinViewport(); toast('Copied. Paste it into ChatGPT.'); }
}

// ================= BACKUP =================
// Read-only. Saves every playlist you own (names + every song) to a file you keep, and a compact copy on this phone.
async function makeBackup(progress) {
  me = me || await api('GET', '/me');
  const mine = (await pageAll('/me/playlists?limit=50')).filter(p => p.owner?.id === me.id);
  const out = { app: 'Music Manager', version: 1, at: new Date().toISOString(), user: me.id, playlists: [] };
  let i = 0;
  for (const p of mine) {
    progress(`Reading ${++i} of ${mine.length}…`);
    const items = await pageAll(`/playlists/${p.id}/items?limit=50`);
    out.playlists.push({ id: p.id, name: p.name, description: decodeEntities(p.description || ''), public: !!p.public,
      songs: items.map(e => { const t = entryTrack(e); return t ? { uri: t.uri, name: t.name, artist: (t.artists || []).map(a => a.name).join(', '),
        added: e.added_at || null, ...(e.is_local || t.is_local ? { local: true } : {}) } : null; }).filter(Boolean) });
  }
  LS.set('backup_last', { at: out.at, playlists: out.playlists.map(p => ({ id: p.id, name: p.name, uris: p.songs.map(x => x.uri) })) });
  return out;
}
const backupInfo = () => { const b = LS.get('backup_last'); return b ? { at: new Date(b.at), songs: b.playlists.reduce((a, p) => a + p.uris.length, 0), lists: b.playlists.length } : null; };
// Two taps: the first reads everything (slow), the second hands the file to iOS (must happen right after a tap).
function wireBackupButton(btn) {
  let file = null;
  const idle = btn.textContent;
  btn.onclick = async () => {
    if (file) {
      try {
        if (navigator.canShare && navigator.canShare({ files: [file] })) { await navigator.share({ files: [file], title: 'Music Manager backup' }); }
        else { const a = document.createElement('a'); a.href = URL.createObjectURL(file); a.download = file.name; document.body.appendChild(a); a.click(); a.remove(); }
        toast('Backup saved. A copy is also kept on this phone.');
      } catch (e) { if (e.name !== 'AbortError') toast("Couldn't open the share sheet: " + e.message, 4500); }
      pinViewport(); return;
    }
    btn.disabled = true;
    try {
      const data = await makeBackup(m => btn.textContent = m);
      const n = data.playlists.reduce((a, p) => a + p.songs.length, 0);
      file = new File([JSON.stringify(data, null, 1)], `music-manager-backup-${dayKey(new Date())}.json`, { type: 'application/json' });
      btn.textContent = `Save file (${plural(data.playlists.length, 'playlist')}, ${plural(n, 'song')})`;
      btn.classList.add('primary');
      toast('Backup ready. Tap again to save it to Files.');
    } catch (e) { btn.textContent = idle; toast('Backup failed: ' + e.message, 5000); }
    finally { btn.disabled = false; }
  };
}

// ================= RECENTLY DELETED =================
function openDeleted() {
  const log = LS.get('removed_log') || [];
  const items = log.map((x, i) => ({ ...x, i })).reverse();
  $('deletedList').innerHTML = items.length ? items.map(x => `<div class="item"><div class="meta">
      <div class="t ellipsis">${esc(x.name)}</div><div class="s ellipsis">${esc(x.artist)} · ${new Date(x.at).toLocaleDateString()}</div></div>
      ${x.restored ? '<span class="tag">Back</span>' : `<button class="pill" data-i="${x.i}">Put back</button>`}</div>`).join('')
    : '<p class="dim">Nothing deleted yet.</p>';
  $('deletedList').querySelectorAll('[data-i]').forEach(b => b.onclick = async () => {
    b.disabled = true; b.textContent = '…';
    try {
      const all = LS.get('removed_log') || [], x = all[+b.dataset.i];
      const r = await addVerified(await getFreeAgentsId(), [x.uri]);
      if (!r.verified.has(x.uri)) throw new Error("couldn't confirm it");
      x.restored = true; LS.set('removed_log', all); toast(`"${x.name}" is back in Free Agents`); openDeleted();
    } catch (e) { toast("Couldn't put it back: " + e.message, 4500); b.disabled = false; b.textContent = 'Put back'; }
  });
  $('sheet').classList.add('hidden');
  $('deletedSheet').classList.remove('hidden');
}

// ================= WIRING =================
$('btnDeleted').onclick = openDeleted;
wireBackupButton($('btnBackup'));
$('btnDeletedClose').onclick = () => $('deletedSheet').classList.add('hidden');
$('optGoal').onchange = e => { settings.goal = Number(e.target.value); LS.set('settings', settings); };
$('btnGoalReview').onclick = () => { $('goalSheet').classList.add('hidden'); openReview(); };
$('btnGoalMore').onclick = () => $('goalSheet').classList.add('hidden');
$('btnInvite').onclick = async () => {
  const cid = LS.get('client_id'); if (!cid) { toast('Log in first'); return; }
  await copyText(REDIRECT_URI + '#cid=' + encodeURIComponent(cid));
  toast('Invite link copied. Also add their Spotify email in your Spotify developer dashboard (up to 5 people in total).', 6500);
};
$('btnShowCid').onclick = () => { $('clientId').classList.remove('hidden'); $('btnShowCid').classList.add('hidden'); };
$('btnExport').onclick = exportPlaylists;
$('btnExportCopy').onclick = copyExport;
$('btnExportClose').onclick = () => $('exportSheet').classList.add('hidden');
$('btnLogin').onclick = login;
$('btnSettings').onclick = () => { $('optAuto').checked = settings.autoplay; $('optStart').value = String(settings.start); $('optGoal').value = String(settings.goal);
  const nDel = (LS.get('removed_log') || []).filter(x => !x.restored).length; $('btnDeleted').textContent = nDel ? `Recently deleted (${nDel})` : 'Recently deleted'; $('sheet').classList.remove('hidden'); };
$('btnCloseSheet').onclick = () => $('sheet').classList.add('hidden');
$('sheet').onclick = e => { if (e.target.id === 'sheet') $('sheet').classList.add('hidden'); };
$('optAuto').onchange = e => { settings.autoplay = e.target.checked; LS.set('settings', settings); };
$('optStart').onchange = e => { settings.start = Number(e.target.value); LS.set('settings', settings); };
$('btnLogout').onclick = () => { if (!confirm('Log out on this device? Your swipe progress is kept.')) return; LS.del('token'); me = null; $('sheet').classList.add('hidden'); show('login'); };
$('btnBack').onclick = () => { pause(); S = null; loadPicker(); };
$('btnReview').onclick = openReview;
$('btnReviewBack').onclick = () => { show('swipe'); renderCards(); };
$('btnApply').onclick = () => {
  const { rem, adds, out } = reviewCounts();
  const parts = [];
  if (adds) parts.push(faSession() ? `copy ${plural(out, 'song')} into your playlists, then take them out of Free Agents` : `add ${plural(adds, 'song')} to other playlists`);
  if (rem) parts.push(faSession() ? `delete ${plural(rem, 'song')} from Free Agents (they won't be in any of your playlists)` : `move ${plural(rem, 'song')} from "${S.name}" to Free Agents`);
  const ok = confirm(parts.join(' and ').replace(/^./, c => c.toUpperCase()) + '?'); pinViewport(); if (ok) applyChanges();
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
  // Invite links look like .../music-manager/#cid=<Client ID>. The part after # never leaves the phone.
  const hp = new URLSearchParams(location.hash.slice(1));
  if (hp.get('cid')) { LS.set('client_id', hp.get('cid').trim()); history.replaceState(null, '', REDIRECT_URI); }
  $('clientId').value = LS.get('client_id') || '';
  if ($('clientId').value) { $('clientId').classList.add('hidden'); $('btnShowCid').classList.remove('hidden'); }
  await handleRedirect();
  if (LS.get('token')) loadPicker(); else show('login');
})();
