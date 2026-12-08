// Music Manager v1: swipe-clean your own Spotify playlists.
// Plain JS, no server. Tokens, settings and progress live only in this device's localStorage.

const SCOPES = [
  'user-read-private', 'user-read-email',
  'playlist-read-private', 'playlist-read-collaborative',
  'playlist-modify-private', 'playlist-modify-public',
  'streaming', 'user-read-playback-state', 'user-modify-playback-state',
  'user-library-read', 'user-library-modify'   // Liked Songs (added in 1.1; needs one new login)
].join(' ');
const API = 'https://api.spotify.com/v1';
const APP_VERSION = '1.3.2';   // keep in sync with version.json
const HOLDING_NAME = 'Music Manager Holding';   // retired: its songs get merged into Free Agents
const FREE_AGENTS_NAME = 'Free Agents';
// Playlists that stay. Everything else gets merged into Free Agents. Can be changed per playlist on the merge screen.
const KEPT_NAMES = ['João Félix', 'Yaya Touré', 'Sergio Busquets', "N'Golo Kanté", 'Ben Yedder', 'Ronaldinho',
                    'Giovanni dos Santos', 'Dimitri Payet', 'Rides with Kenna'];
const REDIRECT_URI = location.origin + location.pathname.replace(/index\.html$/, '');

const $ = id => document.getElementById(id);
// Things that can be rebuilt from Spotify at any time. When storage is full these are dropped first,
// so your decisions, progress and history keep saving.
const REBUILDABLE = ['contents_cache', 'track_meta', 'diag'];
let storageFull = false;
const LS = {
  get: k => {
    let raw = null;
    try { raw = localStorage.getItem('mm_' + k); } catch { return null; }
    if (raw == null) return null;
    try { return JSON.parse(raw); }
    catch {   // unreadable: keep a copy instead of letting it be overwritten, and say so once
      try { if (!localStorage.getItem('mm_damaged_' + k)) localStorage.setItem('mm_damaged_' + k, raw); } catch {}
      setTimeout(() => toast('Some saved data on this phone was damaged. A copy was kept; see Activity.', 5000), 0);
      return null;
    }
  },
  set: (k, v) => {
    const str = JSON.stringify(v);
    try { localStorage.setItem('mm_' + k, str); if (storageFull) { storageFull = false; document.body.classList.remove('storage-full'); } return true; }
    catch {
      for (const r of REBUILDABLE) if (r !== k) { try { localStorage.removeItem('mm_' + r); } catch {} }
      try { localStorage.setItem('mm_' + k, str); return true; } catch {}
      storageFull = true; document.body.classList.add('storage-full');
      toast("This phone's storage for Music Manager is full. Your latest change is kept until you close the app. Save a backup in Settings.", 7000);
      return false;
    }
  },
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
// Liked Songs needs the two library permissions; logins from before 1.1 don't have them.
const hasLiked = () => { const sc = (LS.get('token') || {}).scope || ''; return sc.includes('user-library-read') && sc.includes('user-library-modify'); };
const sleep = ms => new Promise(r => setTimeout(r, ms));
const esc = s => String(s ?? '').replace(/[&<>"']/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
const fmtTime = ms => { const s = Math.max(0, Math.round(ms / 1000)); return `${Math.floor(s / 60)}:${String(s % 60).padStart(2, '0')}`; };
const settings = Object.assign({ autoplay: true, start: 0.33, goal: 20, sound: 'full' }, LS.get('settings') || {});
// Sound modes: 'full' = whole songs through the Spotify player (Premium), 'preview' = Spotify's embedded 30-second
// previews (no Web API calls), 'silent' = no audio and no player at all, for songs you already know.
const SOUND_MODES = ['full', 'preview', 'silent'];
const SOUND_LABEL = { full: 'Full songs', preview: '30s previews', silent: 'Silent' };
if (!SOUND_MODES.includes(settings.sound)) settings.sound = 'full';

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
  if (!r.ok) {
    const why = j.error === 'invalid_grant' ? 'Your Spotify sign-in expired.'
      : j.error === 'invalid_client' ? "This app ID isn't recognized by Spotify. Check the Client ID or ask for a new invite link."
      : `Spotify sign-in failed (${j.error_description || j.error || r.status}).`;
    throw new Error(why);
  }
  LS.set('token', { access: j.access_token, refresh: j.refresh_token || (LS.get('token') || {}).refresh,
                    scope: j.scope || (LS.get('token') || {}).scope || '',
                    expires: Date.now() + (j.expires_in - 60) * 1000 });
}
async function handleRedirect() {
  const q = new URLSearchParams(location.search);
  if (!q.get('code') && !q.get('error')) return;
  history.replaceState(null, '', REDIRECT_URI);
  if (q.get('error')) { toast(q.get('error') === 'access_denied' ? 'Login cancelled.' : "Spotify didn't let you in. If a friend invited you, ask them to add your Spotify email to their app.", 6000); return; }
  if (q.get('state') !== LS.get('state')) { toast('Login failed, please try again'); return; }
  try {
    await tokenRequest({ grant_type: 'authorization_code', code: q.get('code'), redirect_uri: REDIRECT_URI,
                         client_id: LS.get('client_id'), code_verifier: LS.get('verifier') });
  } catch (e) { toast(e.message, 5000); }
  LS.del('verifier'); LS.del('state'); LS.del('me');   // a fresh login may be a different account
}
let refreshing = null;
// Several copies of the app (a Safari tab and the Home Screen app) share one login. Only one refreshes at a time;
// the others wait and pick up the new token, so a used refresh token is never sent twice.
async function getToken() {
  let t = LS.get('token');
  if (!t) throw new Error('Not logged in');
  if (Date.now() < t.expires) return t.access;
  const lock = Number(LS.get('refresh_lock')) || 0;
  if (!refreshing && Date.now() - lock < 10000) {
    for (let i = 0; i < 20; i++) { await sleep(500); t = LS.get('token'); if (t && Date.now() < t.expires) return t.access; }
  }
  if (!refreshing) {
    const used = t.refresh; LS.set('refresh_lock', Date.now());
    refreshing = tokenRequest({ grant_type: 'refresh_token', refresh_token: used, client_id: LS.get('client_id') })
      .catch(e => { const now = LS.get('token'); if (now && now.refresh !== used && Date.now() < now.expires) return; throw e; })   // another copy already refreshed
      .finally(() => { refreshing = null; LS.del('refresh_lock'); });
  }
  try { await refreshing; } catch (e) { LS.del('token'); show('login'); toast(e.message + ' Please log in again.', 6000); throw e; }
  return LS.get('token').access;
}

// ================= API =================
// Spotify 429s come in two kinds:
//  - rate limit: too many calls in ~30 seconds. Short Retry-After waits are retried quietly.
//  - usage budget (Development Mode quota, body reason "QUOTA_EXCEEDED"): retrying only spends more.
// Any 429 that isn't a short, readable wait stops all calls on this phone. Spotify's own wait is used when
// readable; otherwise the pause grows each time the block is still there (strikes), and resets after a success.
// Calls are also spaced out a little so big merges and Liked Songs reads don't burst.
const MIN_GAP_MS = 150, MAX_QUIET_WAIT_S = 20;
const RATE_STEPS_S = [300, 900, 3600, 3 * 3600];              // 5 min, 15 min, 1 h, 3 h
const QUOTA_STEPS_S = [1800, 3600, 3 * 3600, 6 * 3600];       // 30 min, 1 h, 3 h, 6 h
let lastCallAt = 0;
function coolUntil() { return Number(LS.get('rateLimitUntil')) || 0; }
function fmtWait(ms) {
  const m = Math.ceil(ms / 60000);
  if (m <= 1) return 'about a minute';
  if (m < 60) return `about ${m} minutes`;
  const h = Math.round(m / 60);
  return `about ${h} hour${h === 1 ? '' : 's'}`;
}
function rateLimitError() {
  const until = coolUntil(), left = until - Date.now();
  const at = new Date(until).toLocaleTimeString([], { hour: 'numeric', minute: '2-digit' });
  const told = LS.get('rateLimitTold') !== false;
  const msg = LS.get('rateLimitKind') === 'quota'
    ? `Spotify's usage limit for this app is used up for now. ${told ? 'The app' : "Spotify doesn't say when it resets, so the app"} won't ask Spotify again for ${fmtWait(left)} (until ${at}). Your playlists are fine.`
    : told ? `Spotify asked the app to pause for ${fmtWait(left)} (until ${at}). The app won't ask again before then. Your playlists are fine.`
    : `Spotify asked the app to slow down without saying for how long. The app will wait ${fmtWait(left)} (until ${at}) before asking again. Your playlists are fine.`;
  const err = new Error(msg);
  err.status = 429; err.rateLimited = true; return err;
}
// ---------- diagnostics: counts only, never tokens, IDs of songs or playlists, or names ----------
// Kept on this phone so you can see what the app asks Spotify for, and export it for troubleshooting.
const DIAG_EVENTS = 40;
let diagMem = null, diagTimer = null;
function diagGet() {
  if (!diagMem) diagMem = Object.assign({ since: Date.now(), day: dayKey(new Date()), total: 0, today: 0, ops: {}, todayOps: {},
    hits: 0, misses: 0, events: [], lastOk: 0, deduped: 0 }, LS.get('diag') || {});
  const d = dayKey(new Date());
  if (diagMem.day !== d) { diagMem.day = d; diagMem.today = 0; diagMem.todayOps = {}; }
  return diagMem;
}
function diagSave() { clearTimeout(diagTimer); diagTimer = setTimeout(() => LS.set('diag', diagGet()), 400); }
window.addEventListener('pagehide', () => { if (diagMem) LS.set('diag', diagMem); });
// "/playlists/3cEYpj.../items?limit=50" -> "GET /playlists/{id}/items"
function opKey(method, path) {
  const p = String(path).replace(API, '').split('?')[0]
    .replace(/^\/(playlists|tracks|albums|artists|users)\/[^/]+/, '/$1/{id}');
  return method + ' ' + p;
}
function diagCount(method, path) {
  const d = diagGet(), k = opKey(method, path);
  d.total++; d.today++; d.ops[k] = (d.ops[k] || 0) + 1; d.todayOps[k] = (d.todayOps[k] || 0) + 1; diagSave();
}
function diagEvent(kind, detail) {
  const d = diagGet(); d.events.push({ at: Date.now(), kind, detail: String(detail || '').slice(0, 120) });
  if (d.events.length > DIAG_EVENTS) d.events.splice(0, d.events.length - DIAG_EVENTS); diagSave();
}
function diagCache(hit) { const d = diagGet(); hit ? d.hits++ : d.misses++; diagSave(); }

// One Spotify request. Rules:
//  - While a pause is on, nothing is sent (every copy of the app on this phone reads the same pause).
//  - Identical reads already in flight are shared, not sent twice.
//  - Reads and idempotent writes (DELETE, PUT) may be retried after a network error or a Spotify 5xx.
//  - POST (adding songs, creating a playlist) is NEVER retried blindly: if the answer is lost we can't know
//    whether Spotify applied it. It fails with err.uncertain = true and callers re-read Spotify before going on.
const inflight = new Map();
let lastNetErrAt = 0;
function api(method, path, body, attempt = 0) {
  if (method === 'GET' && attempt === 0) {
    const key = path.startsWith('http') ? path : API + path;
    if (inflight.has(key)) { diagGet().deduped++; return inflight.get(key); }
    const p = apiSend(method, path, body, 0).finally(() => inflight.delete(key));
    inflight.set(key, p); return p;
  }
  // Any change to a playlist (even one whose answer was lost) makes everything remembered about it stale.
  const m = method !== 'GET' && String(path).match(/\/playlists\/([^/?]+)\/items/);
  if (method !== 'GET' && !String(path).includes('/me/player')) ownedAt = 0;
  if (m) invalidatePlaylist(m[1]);
  return apiSend(method, path, body, attempt).finally(() => { if (m) invalidatePlaylist(m[1]); });
}
function invalidatePlaylist(pid) {
  snapsAt = 0; ownedAt = 0;
  const c = LS.get('contents_cache'); if (c && c[pid]) { delete c[pid]; LS.set('contents_cache', c); }
}
async function apiSend(method, path, body, attempt) {
  if (coolUntil() > Date.now()) throw rateLimitError();
  if (navigator.onLine === false) { lastNetErrAt = Date.now(); const e = new Error('Network error. You seem to be offline.'); e.offline = true; throw e; }
  const gap = lastCallAt + MIN_GAP_MS - Date.now();
  if (gap > 0) await sleep(gap);
  if (coolUntil() > Date.now()) throw rateLimitError();   // another copy of the app may have hit a pause meanwhile
  lastCallAt = Date.now();
  const retryable = method !== 'POST';
  journalBeat();
  const token = await getToken();   // sign-in problems are thrown as they are, never retried here
  let r;
  try {
    diagCount(method, path);
    r = await fetch(path.startsWith('http') ? path : API + path, {
      method, headers: { Authorization: 'Bearer ' + token, 'Content-Type': 'application/json' },
      body: body ? JSON.stringify(body) : undefined
    });
  } catch (e) {
    if (retryable && attempt < 3) { await sleep(1000 * (attempt + 1)); return apiSend(method, path, body, attempt + 1); }
    diagEvent('network', opKey(method, path)); lastNetErrAt = Date.now();
    const err = new Error(retryable ? 'Network error. Check your connection.' : "The connection dropped before Spotify answered. The app will check Spotify before trying again.");
    err.uncertain = !retryable; err.offline = true; throw err;
  }
  if (r.status === 401 && attempt === 0) { const t = LS.get('token'); if (t) { t.expires = 0; LS.set('token', t); } return apiSend(method, path, body, 1); }
  if (r.status === 429) {
    const ra = Number(r.headers.get('Retry-After'));   // seconds; may be unreadable from a web page
    let reason = ''; try { reason = ((await r.clone().json()) || {}).error?.reason || ''; } catch {}
    const quota = reason === 'QUOTA_EXCEEDED';
    if (!quota && ra > 0 && ra <= MAX_QUIET_WAIT_S && attempt < 3) { diagEvent('rate-short', `wait ${ra}s`); await sleep((ra + 1) * 1000); return apiSend(method, path, body, attempt + 1); }
    const strikes = Number(LS.get('rlStrikes')) || 0;
    const steps = quota ? QUOTA_STEPS_S : RATE_STEPS_S;
    const wait = ra > 0 ? Math.max(ra, quota ? steps[0] : 0) : steps[Math.min(strikes, steps.length - 1)];
    LS.set('rlStrikes', strikes + 1);
    LS.set('rateLimitKind', quota ? 'quota' : 'rate');
    LS.set('rateLimitUntil', Date.now() + wait * 1000);
    LS.set('rateLimitTold', ra > 0);   // whether Spotify said how long; otherwise the wait is our own guess
    diagEvent(quota ? 'quota' : 'rate', `${opKey(method, path)} · pause ${Math.round(wait / 60)} min${ra > 0 ? ' (Spotify said)' : ' (app chose)'}`);
    throw rateLimitError();
  }
  if (r.status >= 500) {
    if (retryable && attempt < 4) {
      const wait = Math.min(30, Number(r.headers.get('Retry-After')) || 2 ** attempt) * 1000;
      await sleep(wait); return apiSend(method, path, body, attempt + 1);
    }
    diagEvent('server', `${opKey(method, path)} ${r.status}`);
    if (!retryable) { const err = new Error(`Spotify had a problem (${r.status}). The app will check Spotify before trying again.`); err.status = r.status; err.uncertain = true; throw err; }
  }
  const text = await r.text();
  let j = null; try { j = text ? JSON.parse(text) : null; } catch {}
  if (!r.ok) { const err = new Error((j && j.error && j.error.message) || `Spotify error ${r.status}`); err.status = r.status; throw err; }
  if (LS.get('rlStrikes')) LS.del('rlStrikes');   // Spotify answered normally: next pause starts short again
  diagGet().lastOk = Date.now(); diagSave();
  if (method !== 'GET' && jCur && !String(path).includes('/me/player')) jCur.wrote = true;   // something really changed in Spotify
  return j;
}

// ================= OPERATION JOURNAL =================
// Every confirmed change to Spotify is written here before it starts and updated as it goes, so an app that
// was closed, lost signal or hit a pause mid-way shows up in Activity as "Interrupted" with a safe way to finish.
// Finishing always starts by re-reading Spotify; nothing is repeated blindly.
let jCur = null, jBeatAt = 0;
const journal = () => LS.get('journal') || [];
function journalBegin(kind, title, ctx) {
  const j = journal();
  jCur = { id: Date.now().toString(36) + Math.random().toString(36).slice(2, 6), kind, title, ...ctx, user: acct(),
           at: Date.now(), beat: Date.now(), status: 'running', steps: [] };
  j.push(jCur); LS.set('journal', j.slice(-60));
}
function journalWrite() { if (!jCur) return; const j = journal(); const i = j.findIndex(x => x.id === jCur.id); if (i >= 0) j[i] = jCur; else j.push(jCur); LS.set('journal', j.slice(-60)); }
function journalStep(msg) { if (!jCur) return; jCur.steps.push(msg); if (jCur.steps.length > 30) jCur.steps.splice(0, jCur.steps.length - 30); jCur.beat = Date.now(); journalWrite(); }
function journalBeat() { if (jCur && Date.now() - jBeatAt > 5000) { jBeatAt = Date.now(); jCur.beat = Date.now(); journalWrite(); } }
// 'partial' only if something was really changed in Spotify; a run that changed nothing is 'stopped'.
const jStatus = bad => !bad ? 'done' : jCur && jCur.wrote ? 'partial' : 'stopped';
function journalEnd(status, summary) { if (!jCur) return; jCur.status = status; jCur.summary = summary || ''; jCur.end = Date.now(); journalWrite(); jCur = null; }
// A run still marked "running" whose last sign of life is old was cut off (app closed, phone locked, crash).
const JOURNAL_STALE_MS = 90 * 1000;
const interrupted = () => journal().filter(x => isMine(x.user) && x.status === 'running' && Date.now() - (x.beat || x.at) > JOURNAL_STALE_MS && (!jCur || jCur.id !== x.id));
function dismissJournal(id) { const j = journal(); const x = j.find(e => e.id === id); if (x) { x.status = 'dismissed'; LS.set('journal', j); } }
async function pageAll(url) {
  const out = [];
  while (url) { const j = await api('GET', url); out.push(...(j.items || []).filter(Boolean)); url = j.next; }
  return out;
}
const entryTrack = e => e && (e.item || e.track);
const normTitle = s => (s || '').toLowerCase()
  .replace(/\s*[\(\[][^\)\]]*[\)\]]/g, '')          // (feat. X), [Remastered]
  .replace(/\s+-\s+.*$/, '')                          // " - 2011 Remaster", " - Live"
  .replace(/[^\p{L}\p{N}]+/gu, '');
const normArtist = s => (s || '').toLowerCase().replace(/[^\p{L}\p{N}]+/gu, '');
// Reads a playlist with availability info (market=from_token); falls back to a plain read if Spotify refuses it.
async function readPlaylistItems(pid) {
  try { return await pageAll(`/playlists/${pid}/items?limit=50&market=from_token`); }
  catch (e) { if (e.status === 400) return pageAll(`/playlists/${pid}/items?limit=50`); throw e; }
}

// ================= CROSS-PLAYLIST MEMORY (on this phone) =================
// tstate[uri].placed[pid] = you filed this song into that keeper from Free Agents (so its keeper session won't ask again).
// delQueue[uri] = rejected in a keeper, copy verified in Free Agents, waiting for your final delete review.
const tstate = () => LS.get('tstate') || {};
function markPlaced(uri, pid) { const t = tstate(); (t[uri] = t[uri] || {}).placed = Object.assign(t[uri].placed || {}, { [pid]: Date.now() }); LS.set('tstate', t); }
// Listening history across every playlist: you heard (and judged) this song once. It never decides a song's place
// in another playlist by itself; it's shown on the card so you can decide without listening again.
function markHeard(uri, d, pid) {
  const t = tstate(); const x = (t[uri] = t[uri] || {});
  x.h = { at: Date.now(), d, pid, ...(me && me.id ? { u: me.id } : {}) }; LS.set('tstate', t);
}
// Decisions made before listening history existed (1.1.x) count as heard, once per account.
function backfillHeard() {
  const flag = 'heard_backfill_' + acct(); if (!acct() || LS.get(flag)) return;
  const t = tstate(); let n = 0;
  try {
    for (let i = 0; i < localStorage.length; i++) {
      const k = localStorage.key(i); if (!k || !k.startsWith('mm_session_')) continue;
      const s = LS.get(k.slice(3)); if (!s || !s.decisions || !isMine(s.user)) continue;
      for (const [u, d] of Object.entries(s.decisions)) {
        if ((d === 'keep' || d === 'remove') && !(t[u] && t[u].h)) { (t[u] = t[u] || {}).h = { at: s.updated || s.created || 0, d, pid: s.pid, u: acct() }; n++; }
      }
    }
  } catch {}
  if (n) LS.set('tstate', t);
  LS.set(flag, true);
}
const heardInfo = uri => { const h = (tstate()[uri] || {}).h; return h && isMine(h.u) ? h : null; };
const delQueue = () => LS.get('del_queue') || {};
// ---------- accounts on this phone ----------
// Everything the app saves is tagged with the Spotify account it belongs to. Data saved before 1.2.0 has no tag and
// belongs to the first account seen after the update (account_first). Another account never sees or acts on it.
const acct = () => (me && me.id) || (LS.get('me') || {}).id || null;
function isMine(u) {
  const cur = acct(); if (!cur) return false;
  return u ? u === cur : (LS.get('account_first') || cur) === cur;
}
const userKey = k => { const a = acct(); return a && a !== LS.get('account_first') ? `${k}__${a}` : k; };   // legacy keys stay for the first account
function setQueued(uri, info) { const q = delQueue(); if (info) q[uri] = Object.assign(info, me && me.id && !info.user ? { user: me.id } : {}); else delete q[uri]; LS.set('del_queue', q); }
// Entries saved by another Spotify account on this phone are left alone.
const mineQ = x => !x || isMine(x.user);
async function playlistUriCounts(pid) {
  const counts = new Map(), meta = LS.get('track_meta') || {};
  let metaChanged = false;
  for (const e of await pageAll(`/playlists/${pid}/items?limit=50`)) {
    const t = entryTrack(e); if (!t || !t.uri) continue;
    counts.set(t.uri, (counts.get(t.uri) || 0) + 1);
    if (!meta[t.uri] && t.name) { meta[t.uri] = trackMeta(t); metaChanged = true; }
  }
  if (metaChanged) LS.set('track_meta', meta);
  return counts;
}
// Small per-song details kept on this phone so Library and search work without asking Spotify: [name, artist, small art].
function trackMeta(t) {
  const imgs = (t.album && t.album.images) || [];
  return [t.name || '', (t.artists || []).map(a => a.name).join(', '), packImg((imgs.find(i => i.width && i.width <= 320) || imgs[imgs.length - 1] || {}).url || '')];
}

// ================= PLAYLIST PICKER =================
let me = null;
let owned = [];                 // [{id, name, snap}] playlists you own (for chips)
let ownedFresh = false;         // owned (and its snapshot ids) came from Spotify during this visit
const plContents = new Map();   // pid -> Set of track URIs (for "already in" check)
// Spotify gives every playlist a snapshot id that changes whenever its songs change. Keeper contents are
// remembered on this phone with that id and only re-read when it changes. Safety checks before changing
// playlists (force) always read Spotify directly.
const snapOf = pid => (owned.find(p => p.id === pid) || {}).snap || null;
// force: true = always read Spotify (used right after our own writes, to verify them).
// force: 'fresh' = ask Spotify for the current snapshot ids first (one short call for all playlists), then only
//   re-read playlists whose snapshot changed. Used for safety checks before changes: as current as a full re-read.
async function loadContents(pid, force) {
  if (!force && plContents.has(pid)) return plContents.get(pid);
  if (force === 'fresh') await refreshSnapshots();
  const snap = snapOf(pid), cache = LS.get('contents_cache') || {};
  if (force !== true && snap && cache[pid] && cache[pid].snap === snap) {
    diagCache(true);
    const set = new Set(cache[pid].uris); plContents.set(pid, set); return set;
  }
  diagCache(false);
  const set = new Set((await playlistUriCounts(pid)).keys());
  plContents.set(pid, set);
  if (force !== true && snap && (ownedFresh || force === 'fresh')) { const c = LS.get('contents_cache') || {}; c[pid] = { snap, uris: [...set] }; LS.set('contents_cache', c); }
  return set;
}
// Current snapshot ids for every playlist you own. Shared by all checks within 20 seconds.
let snapsAt = 0, snapsP = null;
async function refreshSnapshots() {
  if (Date.now() - snapsAt < 20000) return;
  if (!snapsP) snapsP = (async () => {
    const all = await pageAll('/me/playlists?limit=50');
    const by = new Map(all.map(p => [p.id, p.snapshot_id || null]));
    owned.forEach(p => { if (by.has(p.id)) p.snap = by.get(p.id); });
    snapsAt = Date.now();
  })().finally(() => { snapsP = null; });
  return snapsP;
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
let ownedAt = 0;   // when the playlist list last came from Spotify during this visit
async function loadPicker() {
  show('picker');
  if (!$('plList').querySelector('.pcard')) $('plList').innerHTML = '<div class="skeleton"></div><div class="skeleton short"></div><div class="skeleton"></div>';
  try {
    let notice = '';
    try {
      // Coming back to Home within two minutes reuses the list instead of asking Spotify again.
      if (ownedFresh && owned.length && Date.now() - ownedAt < 120000) throw Object.assign(new Error('recent'), { recent: true });
      me = me || (LS.get('me') && LS.get('me').id ? LS.get('me') : null) || await api('GET', '/me');
      const all = await pageAll('/me/playlists?limit=50');
      LS.set('owned_all', { user: me.id, ids: all.filter(p => p.owner && p.owner.id === me.id).map(p => p.id) });   // to spot saved progress of deleted playlists
      const rank = p => isInboxName(p.name) ? 0 : isKept(p) ? 1 : 2;
      owned = all.filter(p => p.owner && p.owner.id === me.id && p.name !== HOLDING_NAME && !p.name.startsWith('MM Test'))
        .sort((a, b) => rank(a) - rank(b))
        .map(p => ({ id: p.id, name: p.name, snap: p.snapshot_id || null, owner: { id: p.owner.id },
          images: (p.images || []).slice(0, 1).map(i => ({ url: i.url })), items: { total: (p.items || p.tracks || {}).total } }));
      ownedFresh = true; ownedAt = Date.now(); snapsAt = Date.now();
      if (!LS.get('account_first')) LS.set('account_first', me.id);
      backfillHeard();
      LS.set('owned', owned); LS.set('owned_user', me.id); LS.set('me', { id: me.id, display_name: me.display_name }); LS.set('synced_at', Date.now());
    } catch (e) {
      // Paused or offline: show the playlists saved on this phone so swiping can continue.
      if (!e.recent) {
        const who = (LS.get('me') || {}).id, ou = LS.get('owned_user');
        const cached = who && (!ou ? who === (LS.get('account_first') || who) : ou === who) ? LS.get('owned') : null;   // never show another account's list
        if (!(e.rateLimited || e.offline || e.message.startsWith('Network')) || !cached || !cached.length) throw e;
        owned = cached; ownedFresh = false; me = me || LS.get('me') || {};
        notice = `<div class="sumcard notice" role="status"><div class="tiny">${esc(e.message)} You can still swipe saved playlists. ${e.rateLimited ? 'Full songs and applying changes come back when the pause ends.' : 'Applying changes comes back when you\'re online.'}</div></div>`;
      }
    }
    const first = (me.display_name || '').trim().split(/\s+/)[0];
    const hr = new Date().getHours();
    $('helloName').textContent = first ? `${hr < 12 ? 'Morning' : hr < 18 ? 'Hi' : 'Evening'}, ${first}` : 'Your music';
    const st = statsSummary();
    $('helloStats').textContent = st.today || st.streak
      ? `${st.streak ? `🔥 ${st.streak}-day streak · ` : ''}${plural(st.today, 'song')} sorted today`
      : 'Sort a few songs to start a streak';
    if (!owned.length) { $('plList').innerHTML = '<p class="dim pad">No playlists you own were found.</p>'; return; }
    const card = (p, hero) => {
      const s = readSession('session_' + p.id);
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
        <div class="pmeta">${n != null ? plural(n, 'song') : ''}${hero ? (Object.keys(delQueue()).length ? ` · ${Object.keys(delQueue()).length} waiting for final review` : ' · your review inbox') : ''}</div>
        ${pct ? `<div class="pbar"><div style="width:${pct}%"></div></div>` : ''}</div>${tag}</div>`;
    };
    const fa = owned.filter(p => isInboxName(p.name)), kept = owned.filter(isKept), rest = owned.filter(p => !isInboxName(p.name) && !isKept(p));
    $('plList').innerHTML = notice + dashHTML() + (hasLiked() || notice ? '' : `<div class="sumcard connect"><div><b>Connect Liked Songs</b></div>
        <div class="tiny">So liked songs that aren't in a playlist get sorted too, and deleted songs lose their heart. Needs one quick login.</div>
        <button id="btnConnectLiked" class="primary">Connect (log in again)</button></div>`)
      + fa.map(p => card(p, true)).join('')
      + (kept.length ? `<h3 class="sec">Keepers</h3><div class="pgrid">${kept.map(p => card(p)).join('')}</div>` : '')
      + (rest.length ? `<h3 class="sec">${kept.length ? 'Everything else' : 'Your playlists'}</h3><div class="pgrid">${rest.map(p => card(p)).join('')}</div>` : '');
    $('plList').querySelectorAll('.pcard').forEach(el => el.onclick = () => openSession(el.dataset.id, el.dataset.name));
    if ($('btnConnectLiked')) $('btnConnectLiked').onclick = login;   // your progress stays on this phone
    wireDash();
  } catch (e) {
    const paused = e.rateLimited, off = e.offline || /^Network/.test(e.message);
    $('plList').innerHTML = `<div class="emptystate" role="status"><div class="es-art" aria-hidden="true"></div>
      <h3>${paused ? 'Spotify has paused the app' : off ? "You're offline" : "Couldn't load your playlists"}</h3>
      <p class="dim">${esc(e.message)}</p>
      ${paused ? '<p class="tiny dim">Playlists you open once are saved on this phone, so next time you can keep swiping during a pause.</p>'
        : '<button class="primary" id="btnHomeRetry">Try again</button>'}</div>`;
    if ($('btnHomeRetry')) $('btnHomeRetry').onclick = loadPicker;
  }
}

// ================= SESSION =================
// session = { pid, name, tracks:[{uri,id,name,artist,album,year,art,artBig,dur,added,copies,mk,unavailable,maybeDup}],
//   index (current card), decisions:{uri:'keep'|'remove'|'skip'}, history:[uri], applied:{uri}, adds:{uri:[pid]},
//   addsApplied:{'uri|pid'}, movedOut:{uri}, auto:{uri} (kept because you filed it here earlier), queued:{uri:pid},
//   flagged:[{uri,name,artist,reason,card}] (shown in "Needs a look") }
let S = null;
// Sessions are saved compactly: song IDs, image-address prefixes and empty fields are rebuilt on load.
// Older versions still read this form (missing fields are treated as empty), so rollback stays safe.
const IMG_PREFIX = 'https://i.scdn.co/image/';
const packImg = u => u && u.startsWith(IMG_PREFIX) ? u.slice(IMG_PREFIX.length) : (u || '');
const unpackImg = u => !u ? '' : /^https?:/.test(u) ? u : IMG_PREFIX + u;
function packTrack(t) {
  const o = { uri: t.uri, name: t.name, artist: t.artist };
  if (t.album) o.album = t.album; if (t.year) o.year = t.year;
  const a = packImg(t.art), ab = packImg(t.artBig); if (a) o.art = a; if (ab && ab !== a) o.artBig = ab;
  if (t.dur) o.dur = t.dur; if (t.added) o.added = t.added;
  if (t.copies > 1) o.copies = t.copies; if (t.unavailable) o.unavailable = true; if (t.maybeDup) o.maybeDup = t.maybeDup;
  return o;
}
function unpackTrack(t) {
  const art = unpackImg(t.art);
  return Object.assign({}, t, { id: t.id || (t.uri || '').split(':')[2] || '', art, artBig: unpackImg(t.artBig) || art,
    copies: t.copies || 1, unavailable: !!t.unavailable, maybeDup: t.maybeDup || 0 });
}
function readSession(key) {
  const s = LS.get(key); if (!s || !Array.isArray(s.tracks)) return s && typeof s === 'object' ? Object.assign(s, { tracks: [] }) : null;
  s.tracks = s.tracks.filter(t => t && t.uri).map(unpackTrack);
  return s;
}
const save = () => S && (S.updated = Date.now(), LS.set('session_' + S.pid, Object.assign({}, S, { tracks: S.tracks.map(packTrack) })));
let openSeq = 0;

// Playlist entries -> swipe cards + a "needs a look" group. Nothing is silently dropped.
function buildFromEntries(entries) {
  const byUri = new Map(), flagged = [];
  for (const e of entries) {
    const t = entryTrack(e);
    if (!t) { flagged.push({ uri: null, name: 'Unknown item', artist: '', reason: 'Spotify returned no details for this item.' }); continue; }
    const artist = (t.artists || []).map(a => a.name).join(', ');
    if (e.is_local || t.is_local || (t.uri || '').startsWith('spotify:local')) { flagged.push({ uri: t.uri || null, name: t.name, artist, reason: "Local file: it can't be played or moved by this app. Manage it in Spotify." }); continue; }
    if (t.type && t.type !== 'track') { flagged.push({ uri: t.uri || null, name: t.name, artist, reason: 'Podcast episode, not a song. Left as is.' }); continue; }
    const uri = t.linked_from?.uri || t.uri;
    if (!uri) { flagged.push({ uri: null, name: t.name, artist, reason: 'Unavailable: Spotify gave no song ID.' }); continue; }
    if (byUri.has(uri)) { byUri.get(uri).copies++; continue; }
    const imgs = (t.album && t.album.images) || [];
    byUri.set(uri, {
      uri, id: t.id, name: t.name, artist, album: t.album?.name || '', year: (t.album?.release_date || '').slice(0, 4),
      art: (imgs.find(i => i.width && i.width <= 320) || imgs[0] || {}).url || '', artBig: (imgs[0] || {}).url || '',
      dur: t.duration_ms || 0, added: e.added_at || null, copies: 1, mk: normTitle(t.name) + '|' + normArtist(t.artists?.[0]?.name),
      unavailable: t.is_playable === false
    });
  }
  const groups = new Map();
  for (const t of byUri.values()) { if (!groups.has(t.mk)) groups.set(t.mk, []); groups.get(t.mk).push(t); }
  for (const t of byUri.values()) {
    const g = groups.get(t.mk); t.maybeDup = g.length > 1 ? g.length : 0;
    if (t.unavailable) flagged.push({ uri: t.uri, name: t.name, artist: t.artist, reason: "Unavailable in your country right now. It's still a card so you can decide.", card: true });
    if (t.maybeDup) flagged.push({ uri: t.uri, name: t.name, artist: t.artist, reason: `Possible duplicate: ${g.length} versions with the same title and artist here. Each is a card.`, card: true });
  }
  return { tracks: [...byUri.values()], flagged };
}

// Saved session + live playlist: keep your decisions for songs still there, add new arrivals, drop songs that left.
function reconcile(sess, built) {
  const live = new Map(built.tracks.map(t => [t.uri, t]));
  const before = sess.tracks.length;
  const kept = sess.tracks.filter(t => live.has(t.uri)).map(t => Object.assign(t, live.get(t.uri)));
  const have = new Set(kept.map(t => t.uri));
  const added = built.tracks.filter(t => !have.has(t.uri));
  sess.tracks = kept.concat(added);
  for (const m of ['decisions', 'adds', 'applied', 'movedOut', 'auto', 'queued']) for (const u of Object.keys(sess[m] || {})) if (!live.has(u)) delete sess[m][u];
  for (const k of Object.keys(sess.addsApplied || {})) if (!live.has(k.split('|')[0])) delete sess.addsApplied[k];
  sess.history = (sess.history || []).filter(u => live.has(u));
  sess.flagged = built.flagged;
  return { added: before ? added.length : 0, dropped: before - kept.length };
}

// Uses what you decided elsewhere, without hearing the song again. Playlist decisions stay per playlist.
function applyMemory(sess) {
  const fa = isInboxName(sess.name), q = delQueue(), ts = tstate();
  for (const t of sess.tracks) {
    if (fa && q[t.uri] && mineQ(q[t.uri]) && !sess.decisions[t.uri]) { sess.decisions[t.uri] = 'remove'; sess.queued[t.uri] = q[t.uri].from; }
    if (!fa && ts[t.uri]?.placed?.[sess.pid] && !sess.decisions[t.uri]) { sess.decisions[t.uri] = 'keep'; sess.auto[t.uri] = true; }
  }
  if (fa) { const live = new Set(sess.tracks.map(t => t.uri)); for (const u of Object.keys(q)) if (!live.has(u) && mineQ(q[u])) setQueued(u, null); }
}
const nextUndecided = from => { let i = Math.max(0, from); while (i < S.tracks.length && S.decisions[S.tracks[i].uri]) i++; return i; };

async function openSession(pid, name) {
  const my = ++openSeq;
  S = null;
  show('swipe'); $('swTitle').textContent = name || ''; $('swProgress').textContent = 'Checking Spotify for changes…'; $('swBar').style.width = '0%';
  $('stack').innerHTML = '<div class="empty"><div><div class="spinner"></div><p>Loading songs…</p></div></div>';
  $('chips').innerHTML = ''; $('btnFlags').classList.add('hidden');
  const saved = readSession('session_' + pid);
  let entries = null, err = null;
  const snap = ownedFresh ? snapOf(pid) : null;
  const unchanged = !!(saved && snap && saved.snap === snap && saved.tracks && saved.tracks.length);
  if (!unchanged) { try { entries = await readPlaylistItems(pid); } catch (e) { err = e; } }
  if (my !== openSeq) return;               // you left or opened another playlist meanwhile
  if (!entries && !saved) {
    $('swProgress').textContent = '';
    $('stack').innerHTML = `<div class="empty"><div><div style="font-size:40px">⚠</div><h2>Couldn't load this playlist</h2>
      <p>${esc(err?.message || '')}</p><button class="primary" id="btnOpenRetry">Try again</button></div></div>`;
    $('btnOpenRetry').onclick = () => openSession(pid, name);
    return;
  }
  const sess = saved || { pid, name, tracks: [], index: 0, decisions: {}, history: [], applied: {}, created: Date.now() };
  if (!sess.user && acct()) sess.user = acct();   // only the owner can open a playlist, so the opener owns this session
  for (const k of ['adds', 'addsApplied', 'movedOut', 'auto', 'queued', 'decisions', 'applied']) sess[k] = sess[k] || {};
  sess.history = sess.history || []; sess.flagged = sess.flagged || [];
  sess.name = name || sess.name;
  let note = '';
  if (entries) {
    const r = reconcile(sess, buildFromEntries(entries));
    if (r.added || r.dropped) note = `Updated from Spotify: ${r.added} new${r.dropped ? `, ${r.dropped} no longer here` : ''}.`;
    sess.snap = snap;   // null if the list wasn't fresh, so the next open re-reads
    if (sess.restored) { note = 'Restored from a backup and rechecked with Spotify. Review before applying.'; delete sess.restored; }
  } else if (!unchanged) note = err && err.rateLimited ? "Spotify has paused the app, so this is your saved list. Previews play until the pause ends." : "Couldn't reach Spotify, so this is your saved list. Changes are rechecked before anything is applied.";
  S = sess;
  applyMemory(S);
  S.index = nextUndecided(0);
  save();
  if (!owned.length && isMine(LS.get('owned_user'))) owned = LS.get('owned') || [];
  sessionCount = 0; goalPending = false; sessStats = { keep: 0, remove: 0, skip: 0 };
  LS.set('last_session', { pid, name: S.name, at: Date.now(), user: acct() });
  renderCards();
  if (note) toast(note, 4500);
  loadAllContents();
  startSound();
}
// The Spotify player is only loaded in Full mode; Preview and Silent never touch it.
function startSound() {
  updateSoundUI();
  if (settings.sound === 'full') initPlayer().catch(e => { $('ptime').textContent = "Playback isn't available: " + e.message; });
}
function updateSoundUI() {
  const m = settings.sound, silent = m === 'silent', forced = m === 'full' && coolUntil() > Date.now();
  if ($('btnSound')) { $('btnSound').textContent = forced ? 'Previews' : SOUND_LABEL[m]; $('btnSound').dataset.mode = forced ? 'preview' : m; $('btnSound').setAttribute('aria-label', 'Sound: ' + SOUND_LABEL[m] + '. Tap to change.'); }
  document.body.classList.toggle('silent', silent);
  const t = S && S.tracks[S.index];
  if ($('lnkSpotify')) { $('lnkSpotify').classList.toggle('hidden', !(t && t.id)); if (t && t.id) $('lnkSpotify').href = 'https://open.spotify.com/track/' + encodeURIComponent(t.id); }
  if (silent) { $('ptime').textContent = 'No audio or Spotify requests while swiping.'; $('previewBox').classList.add('hidden'); }
}
function cycleSound() {
  const next = SOUND_MODES[(SOUND_MODES.indexOf(settings.sound) + 1) % SOUND_MODES.length];
  setSound(next);
}
function setSound(m) {
  if (!SOUND_MODES.includes(m) || m === settings.sound) return;
  pause(); listening = false; setPlayIcon(false);
  if (previewMode && m !== 'preview') { previewMode = false; $('previewBox').classList.add('hidden'); }
  settings.sound = m; LS.set('settings', settings);
  if ($('optSound')) $('optSound').value = m;
  if (m !== 'silent') $('ptime').textContent = m === 'preview' ? '30-second previews from Spotify. Tap ▶ to listen.' : 'Tap ▶ to listen';
  if (S && $('v-swipe').classList.contains('active')) startSound(); else updateSoundUI();
  toast(m === 'silent' ? 'Silent sorting: swipe songs you already know.' : m === 'preview' ? '30-second previews: no Spotify usage.' : 'Full songs through Spotify (Premium).');
}

// ---------- needs a look ----------
// What you can do about each kind of flagged item, in one line.
function flagAction(x) {
  if (/^Local file/.test(x.reason)) return 'To remove it, use the Spotify app on a computer (local files can\'t be changed from here).';
  if (/^Podcast/.test(x.reason)) return 'To remove it, use the Spotify app.';
  if (/^Unavailable/.test(x.reason)) return 'Spotify can\'t play it in your country (often a licensing change), so it won\'t show up in search. If you don\'t want it, swipe it left like any song.';
  if (/^Possible duplicate/.test(x.reason)) return 'Each version is its own card. Keep the one you want and swipe the other left.';
  return 'It stays as it is. Remove it in the Spotify app if you want.';
}
function openFlags() {
  const f = S.flagged || [];
  $('infoTitle').textContent = 'Needs a look';
  $('infoBody').innerHTML = `<p class="tiny dim">These stay in the playlist. Nothing here is changed or deleted automatically.</p>`
    + f.map(x => {
      const id = x.uri && x.uri.startsWith('spotify:track:') ? x.uri.split(':')[2] : '';
      const d = x.uri && S.decisions[x.uri];
      return `<div class="flag"><div class="t">${esc(x.name)}</div><div class="s dim">${esc(x.artist)}</div>
        <div class="s warnc">${esc(x.reason.split('. ')[0])}.</div><div class="s">${esc(flagAction(x))}</div>
        <div class="row2">${x.card && !d ? `<button class="sm primary" data-goto="${esc(x.uri)}">Go to its card</button>` : x.card && d ? `<span class="tiny dim">Decided: ${d === 'keep' ? 'kept' : d === 'remove' ? (faSession() ? 'to delete' : 'to remove') : 'skipped'}</span>` : ''}
        ${id ? `<a class="pill" href="https://open.spotify.com/track/${esc(encodeURIComponent(id))}" target="_blank" rel="noopener">Spotify ↗</a>` : ''}</div></div>`;
    }).join('');
  $('infoBody').querySelectorAll('[data-goto]').forEach(b => b.onclick = () => { jumpTo(b.dataset.goto); $('infoSheet').classList.add('hidden'); });
  $('infoSheet').classList.remove('hidden');
}
// Bring an undecided song to the top of the stack (your other progress is untouched).
function jumpTo(uri) {
  if (!S || S.decisions[uri]) return;
  const i = S.tracks.findIndex(t => t.uri === uri); if (i < 0) return;
  const [t] = S.tracks.splice(i, 1);
  S.index = Math.min(S.index, S.tracks.length); S.tracks.splice(S.index, 0, t);
  save(); renderCards();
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
  const decided = S.tracks.filter(t => S.decisions[t.uri]).length;
  $('swTitle').textContent = S.name;
  $('swProgress').textContent = S.tracks.length
    ? `${Math.min(decided + 1, S.tracks.length)} of ${S.tracks.length} · ${c.pending} to ${faSession() ? 'delete' : 'remove'}${c.adds ? ` · ${c.adds} to file` : ''}`
    : 'No songs to swipe';
  $('swBar').style.width = (S.tracks.length ? (decided / S.tracks.length) * 100 : 0) + '%';
  const nf = (S.flagged || []).length;
  $('btnFlags').classList.toggle('hidden', !nf);
  $('btnFlags').textContent = `⚠ ${nf} need${nf === 1 ? 's' : ''} a look`;
  $('lblRemove').textContent = faSession() ? 'Delete' : 'Remove';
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
  const dup = (t.copies > 1 ? `<span class="warn">In playlist ${t.copies}×</span>` : '')
    + (t.unavailable ? `<span class="warn">Unavailable in your country</span>` : '')
    + (t.maybeDup ? `<span class="warn">Possible duplicate</span>` : '');
  const h = heardInfo(t.uri), heard = h && h.pid !== S.pid
    ? `<span class="heard">Heard before · ${h.d === 'keep' ? 'kept' : 'rejected'} in ${esc(plName(h.pid))}</span>` : '';
  return `<div class="card ${cls}" data-uri="${esc(t.uri)}">
    <div class="art${t.artBig || t.art ? '' : ' noart'}" ${t.artBig || t.art ? `style="--art:url('${esc(t.artBig || t.art)}')"` : ''}>
      <span class="art-ph" aria-hidden="true">♪</span><div class="stamp keep">KEEP</div><div class="stamp remove">${faSession() ? 'DELETE' : 'REMOVE'}</div><div class="stamp skip">SKIP</div>
    </div>
    <div class="info">
      <div class="title">${esc(t.name)}</div>
      <div class="artist ellipsis">${esc(t.artist)}${t.album && normName(t.album) !== normName(t.name) && normName(t.album) !== normName(t.artist) ? ' · ' + esc(t.album) : ''}</div>
      <div class="metaline">${facts.join(' · ')}</div>
      ${heard || dup ? `<div class="facts">${heard}${dup}</div>` : ''}
    </div></div>`;
}

function renderCards() {
  updateHeader();
  const stack = $('stack');
  if (S.index >= S.tracks.length) {
    const c = counts(), nAuto = Object.keys(S.auto).length, nQ = Object.keys(S.queued).filter(u => !S.applied[u]).length;
    stack.innerHTML = !S.tracks.length
      ? `<div class="empty"><div><div style="font-size:44px">∅</div><h2>Nothing to swipe here</h2>
         <p>${(S.flagged || []).length ? 'Only items that need a look (tap the ⚠ button above).' : 'This playlist is empty.'}</p></div></div>`
      : `<div class="empty"><div><div style="font-size:44px">✓</div><h2>All caught up</h2>
      <p>${c.keep} kept · ${c.pending} to ${faSession() ? 'delete' : 'remove'} · ${c.adds} to file · ${c.skip} skipped</p>
      ${nAuto ? `<p class="tiny">${plural(nAuto, 'song')} you already filed here ${nAuto === 1 ? 'was' : 'were'} kept without asking again.</p>` : ''}
      ${nQ ? `<p class="tiny">${plural(nQ, 'song')} you rejected in a keeper ${nQ === 1 ? 'is' : 'are'} waiting in final review.</p>` : ''}
      ${c.pending || c.adds ? `<button class="primary" id="btnEndReview">${faSession() ? 'Done organizing' : 'Review changes'}</button>` : ''}
      ${c.skip ? '<p><button id="btnRedoSkips">Go through skipped songs</button></p>' : ''}
      ${nAuto ? '<p><button id="btnRedoAuto">Review the songs you already filed</button></p>' : ''}
      <p><button id="btnStartOver" class="linkbtn">Start over</button></p></div></div>`;
    $('btnEndReview') && ($('btnEndReview').onclick = openReview);
    $('btnRedoSkips') && ($('btnRedoSkips').onclick = redoSkips);
    $('btnRedoAuto') && ($('btnRedoAuto').onclick = redoAuto);
    $('btnStartOver') && ($('btnStartOver').onclick = startOver);
    sel = new Set(); renderChips();
    pause();
    return;
  }
  const cur = S.tracks[S.index], next = S.tracks[nextUndecided(S.index + 1)];
  setBg(cur.artBig || cur.art);
  stack.innerHTML = (next ? cardHTML(next, 'next') : '') + cardHTML(cur, 'top');
  attachSwipe(stack.querySelector('.card.top'));
  if (pausedAt && pausedAt.uri !== cur.uri) pausedAt = null;
  sel = new Set((S.adds[cur.uri] || []).filter(pid => !S.addsApplied[cur.uri + '|' + pid])); // restores picks after undo
  $('chips').scrollLeft = 0;
  renderChips();
  updateSoundUI();
  if (settings.sound === 'silent') return;
  if (usePreview()) {
    if (previewMode || listening) playPreview(cur, settings.autoplay && listening);
    else setPlayIcon(false);
  } else {
    if (previewMode) exitPreview();
    if (playerReady && settings.autoplay && listening) playCurrent();
    else setPlayIcon(false);
  }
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
  if (kind !== 'skip') markHeard(t.uri, kind, S.pid);
  sessStats[kind]++;
  S.history.push(t.uri);
  if (S.history.length > 200) S.history.shift();
  S.index = nextUndecided(S.index + 1);
  save();
  if (kind !== 'skip') {
    bumpStats(1); sessionCount++;
    if (settings.goal && sessionCount % settings.goal === 0) goalPending = true;
  }
}
// ---------- session goal ("do 20 songs") ----------
let sessionCount = 0, goalPending = false;
let sessStats = { keep: 0, remove: 0, skip: 0 };
function maybeCelebrate() {
  if (!goalPending) return; goalPending = false;
  const st = statsSummary();
  $('goalTitle').textContent = `${sessionCount} songs sorted`;
  $('goalMsg').textContent = `${st.streak > 1 ? `🔥 ${st.streak}-day streak. ` : ''}Take a break and apply what you've got, or keep going.`;
  $('goalStats').innerHTML = [['Kept', sessStats.keep, 'keep'], [faSession() ? 'To delete' : 'To remove', sessStats.remove, 'remove'], ['Skipped', sessStats.skip, 'skip'], ['Today', st.today, 'today']]
    .map(([l, n, c]) => `<div class="gs ${c}"><b>${n}</b><span>${l}</span></div>`).join('');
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
  if (S.decisions[uri] && sessStats[S.decisions[uri]] > 0) sessStats[S.decisions[uri]]--;
  delete S.decisions[uri];
  const i = S.tracks.findIndex(t => t.uri === uri);
  if (i >= 0) S.index = i;
  save(); renderCards();
}
// Review songs again on purpose: they become cards again.
function reopenSongs(uris) {
  for (const u of uris) {
    delete S.decisions[u]; delete S.auto[u];
    if (S.queued[u]) { delete S.queued[u]; setQueued(u, null); }
  }
  const set = new Set(uris);
  S.tracks = S.tracks.filter(t => !set.has(t.uri)).concat(S.tracks.filter(t => set.has(t.uri)));
  S.index = nextUndecided(0); save(); renderCards();
}
function redoAuto() { reopenSongs(Object.keys(S.auto)); }
function redoSkips() {
  const i = S.tracks.findIndex(t => S.decisions[t.uri] === 'skip');
  if (i < 0) return;
  S.tracks.forEach(t => { if (S.decisions[t.uri] === 'skip') delete S.decisions[t.uri]; });
  // move undecided songs to the front of the remaining queue by re-ordering: decided first, then undecided
  const decided = S.tracks.filter(t => S.decisions[t.uri]);
  const undecided = S.tracks.filter(t => !S.decisions[t.uri]);
  S.tracks = decided.concat(undecided); S.history = []; S.index = nextUndecided(0);
  save(); renderCards();
}
function startOver() {
  const ok = confirm(counts().pending ? 'Discard your unapplied decisions for this playlist? Spotify is not changed.' : 'Start this playlist over from the first song? Spotify is not changed.');
  pinViewport(); if (!ok) return;
  // The final-review queue lives outside the session, so it survives Start over.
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
let listening = false;   // you pressed play and haven't paused: the next card keeps playing (if Auto-play is on)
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
      player.addListener('initialization_error', () => reject(new Error("this browser can't run the Spotify player. Try Safari.")));
      player.addListener('authentication_error', () => toast('Spotify login expired. Log out and back in.', 4500));
      player.addListener('account_error', () => toast('Playback needs Spotify Premium.', 4500));
      player.addListener('playback_error', () => toast("That song couldn't play. It may be unavailable. You can still keep or remove it."));
      player.addListener('autoplay_failed', () => { setPlayIcon(false); toast('Tap ▶ to start audio'); });
      player.addListener('player_state_changed', s => {
        // The player holds a queue of upcoming songs. If it moves on by itself (a song ended), stop:
        // the card on screen decides what plays.
        const cur = S && S.tracks[S.index];
        if (s && !s.paused && !advancing && !previewMode && cur && s.track_window?.current_track && !sameSong(s.track_window.current_track, cur.uri)) {
          player.pause().catch(() => {}); setPlayIcon(false); lastState = s; return;
        }
        lastState = s; setPlayIcon(!!(s && !s.paused)); if (s && s.paused && s.position > 0 && s.track_window?.current_track) pausedAt = { uri: s.track_window.current_track.uri, pos: s.position }; });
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
// Budget saver: one Spotify call queues the next songs (up to 50). Swiping then moves the player to the next
// song with the player's own skip, which doesn't go through the Web API. A new queue is sent only when the
// next card isn't the player's next song (after undo, skip-backs, or the end of the queue).
const QUEUE_LEN = 50;
let advancing = false;
const sameSong = (tr, uri) => !!tr && (tr.uri === uri || tr.linked_from?.uri === uri);
function upcomingUris(n = QUEUE_LEN) {
  const out = [S.tracks[S.index].uri];
  for (let i = S.index + 1; i < S.tracks.length && out.length < n; i++) {
    const t = S.tracks[i]; if (!S.decisions[t.uri] && !t.unavailable && !out.includes(t.uri)) out.push(t.uri);
  }
  return out;
}
async function advanceTo(t, pos) {
  const s = await player.getCurrentState().catch(() => null);
  const next = s?.track_window?.next_tracks || [];
  if (!s || !next.length || !sameSong(next[0], t.uri)) return false;
  advancing = true;
  try {
    await player.nextTrack();
    for (let i = 0; i < 15; i++) {
      await sleep(200);
      const s2 = await player.getCurrentState().catch(() => null);
      if (s2 && sameSong(s2.track_window?.current_track, t.uri)) {
        if (pos) await player.seek(pos);
        if (s2.paused) await player.resume();
        return true;
      }
    }
    return false;
  } finally { advancing = false; }
}
async function playCurrent(retry = true) {
  const t = S && S.tracks[S.index]; if (!t) return;
  if (usePreview()) return playPreview(t, true);
  if (!playerReady) { try { await waitReady(8000); } catch { if (retry) { await reconnect(); return playCurrent(false); } } }
  const pos = pausedAt && pausedAt.uri === t.uri && pausedAt.pos < t.dur - 3000 ? pausedAt.pos
    : settings.start > 0 && t.dur > 60000 ? Math.floor(t.dur * settings.start) : 0;
  try {
    if (await advanceTo(t, pos).catch(() => false)) { setPlayIcon(true); return; }
    advancing = true;   // until our new queue starts, don't treat the old song as "moved on"
    try { await api('PUT', `/me/player/play?device_id=${deviceId}`, { uris: upcomingUris(), offset: { position: 0 }, position_ms: pos }); }
    finally { setTimeout(() => { advancing = false; }, 1500); }
    setPlayIcon(true);
  } catch (e) {
    if (e.rateLimited) return playPreview(t, true);
    if (retry && (e.status === 404 || e.status === 502)) { await reconnect().catch(() => {}); return playCurrent(false); }
    // 403 is usually temporary ("Restriction violated" while another play command is still starting): wait and retry once.
    if (retry && e.status === 403) { await sleep(700); return playCurrent(false); }
    setPlayIcon(false);
    const premium = /premium/i.test(e.message || '');
    toast(premium ? 'Spotify says playing here needs Premium on this account.'
      : e.status === 404 ? "Couldn't reach the player. Tap ▶ again."
      : `Spotify didn't play this song (${e.message}). Tap ▶ to try again.`, 5000);
  }
}
function onPlayTap() {
  if (settings.sound === 'silent') { cycleSound(); return; }
  if (usePreview() || previewMode) {
    const cur = S && S.tracks[S.index]; if (!cur) return;
    userStartedPlayback = true;
    if (usePreview()) {
      listening = !(playing && embedUri === cur.uri);
      if (embedCtl && embedUri === cur.uri) embedCtl.togglePlay(); else playPreview(cur, true);
      return;
    }
    exitPreview();
  }
  // MUST be synchronous and first: unlocks audio on iOS for this tap.
  try { if (player && player.activateElement) player.activateElement(); } catch {}
  (async () => {
    try {
      if (!player) { $('ptime').textContent = 'Starting player…'; await initPlayer(); try { player.activateElement && player.activateElement(); } catch {} }
      const curUri = S && S.tracks[S.index]?.uri;
      if (playing) {
        const st = await player.getCurrentState().catch(() => null);
        if (st && st.track_window?.current_track?.uri === curUri) pausedAt = { uri: curUri, pos: st.position };
        listening = false; await player.pause(); setPlayIcon(false); return;
      }
      userStartedPlayback = true; listening = true;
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
  if (previewMode) { if (embedCtl) embedCtl.seek(Math.max(0, embedPos + ms / 1000)); return; }
  if (!player) return;
  const s = await player.getCurrentState(); if (!s) { toast('Tap ▶ first'); return; }
  await player.seek(Math.max(0, Math.min(s.duration - 1000, s.position + ms)));
}
function pause() { if (player && playing) player.pause().catch(() => {}); if (embedCtl) try { embedCtl.pause(); } catch {} }

// ---------- 30-second previews while Spotify pauses the app ----------
// Spotify's embedded player doesn't use the app's Web API budget. On iPhone it plays 30-second previews.
// It's shown in place of the player while a pause is on, and its own green button works if ours can't start it.
let embedCtl = null, embedLoading = null, embedUri = null, embedPos = 0, previewMode = false;
const usePreview = () => settings.sound === 'preview' || coolUntil() > Date.now();
function loadEmbed(uri) {
  if (embedLoading) return embedLoading;
  embedLoading = new Promise((resolve, reject) => {
    // If Spotify's player hasn't started within 10 s, say so instead of waiting forever.
    const timer = setTimeout(() => reject(new Error("Spotify's preview player didn't load. Use Spotify ↗ to hear this song, or switch to Full songs.")), 10000);
    window.onSpotifyIframeApiReady = IFrameAPI => {
      const el = document.createElement('div'); $('previewBox').appendChild(el);
      IFrameAPI.createController(el, { uri, width: '100%', height: 80 }, ctl => {
        embedCtl = ctl; embedUri = uri;
        ctl.addListener('playback_update', e => {
          const d = e.data || {}; embedPos = (d.position || 0) / 1000;
          if (previewMode) { setPlayIcon(!d.isPaused); if (d.duration) $('ptime').textContent = `Preview ${fmtTime(d.position)} / ${fmtTime(d.duration)}`; }
        });
        clearTimeout(timer); resolve(ctl);
      });
    };
    const sc = document.createElement('script'); sc.src = 'https://open.spotify.com/embed/iframe-api/v1'; sc.async = true;
    sc.onerror = () => reject(new Error("Couldn't load Spotify's preview player"));
    document.body.appendChild(sc);
  }).catch(e => { embedLoading = null; throw e; });
  return embedLoading;
}
async function playPreview(t, autoplay) {
  if (!previewMode) {
    previewMode = true;
    if (player && playing) player.pause().catch(() => {});
    $('previewBox').classList.remove('hidden');
    $('ptime').textContent = settings.sound === 'preview' ? '30-second previews from Spotify. If one doesn\'t start, tap its green button.'
      : '30-second previews while Spotify pauses the app. If it doesn\'t start, tap the green button.';
  }
  try {
    const ctl = await loadEmbed(t.uri);
    if (embedUri !== t.uri) { ctl.loadUri(t.uri); embedUri = t.uri; }
    if (autoplay) setTimeout(() => { try { ctl.play(); } catch {} }, embedUri === t.uri ? 300 : 0);
  } catch (e) { $('ptime').textContent = e.message; $('previewBox').classList.add('hidden'); setPlayIcon(false); diagEvent('preview', e.message.slice(0, 60)); }
}
function exitPreview() {
  previewMode = false;
  if (embedCtl) try { embedCtl.pause(); } catch {}
  $('previewBox').classList.add('hidden');
  setPlayIcon(false); $('ptime').textContent = 'Full songs are back. Tap ▶ to listen';
  updateSoundUI(); if (settings.sound !== 'silent') $('ptime').textContent = 'Full songs are back. Tap ▶ to listen';
  if (!player && settings.sound === 'full') initPlayer().catch(() => {});
}

setInterval(async () => {
  if (document.hidden) return;   // nothing to show; saves battery
  if (previewMode) { if (!usePreview() && $('v-swipe').classList.contains('active')) exitPreview(); return; }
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
// What the review screen will do, grouped. Nothing here is applied until you confirm.
function reviewState() {
  const fa = faSession(), st = { fa, moves: [], adds: [], removes: [], deletes: [], undecided: 0, skipped: 0, outOnly: [] };
  for (const t of S.tracks) {
    const d = S.decisions[t.uri], pend = pendingAddTargets(t.uri);
    if (!d) st.undecided++;
    else if (d === 'skip') st.skipped++;
    else if (d === 'remove' && !S.applied[t.uri]) (fa ? st.deletes : st.removes).push(t);
    else if (d === 'keep' && pend.length) (fa ? st.moves : st.adds).push(t);
    else if (fa && d === 'keep' && (S.adds[t.uri] || []).length && !S.movedOut[t.uri]) st.outOnly.push(t); // copies done, still in Free Agents
  }
  return st;
}
function refreshReviewButton() {
  const st = reviewState();
  const nApply = st.moves.length + st.adds.length + st.removes.length + st.outOnly.length;
  $('btnApply').disabled = !nApply;
  $('btnApply').textContent = nApply ? `Apply ${plural(nApply, 'change')}` : 'Nothing to apply';
  $('btnApply').classList.remove('danger');
  $('btnDeleteFinal').classList.toggle('hidden', !st.fa || !st.deletes.length);
  $('btnDeleteFinal').textContent = `Delete ${plural(st.deletes.length, 'song')} permanently…`;
  $('rvSub').textContent = st.fa ? `${st.moves.length + st.outOnly.length} to file · ${st.deletes.length} to delete` : `${st.adds.length} to copy · ${st.removes.length} to remove`;
}
let reviewLiked = new Set();
function openReview() {
  pause();
  const st = reviewState(), fa = st.fa;
  const row = (t, extra, act) => `<div class="item" data-uri="${esc(t.uri)}">
      ${t.art ? `<img src="${esc(t.art)}" alt="" loading="lazy">` : '<div class="ph"></div>'}
      <div class="meta"><div class="t ellipsis">${esc(t.name)}</div><div class="s ellipsis">${esc(t.artist)}</div>${extra}</div>${act || ''}</div>`;
  const sec = (title, note, html, cls) => `<h3 class="sec ${cls || ''}">${title}</h3><p class="dim tiny">${note}</p>${html}`;
  let h = '';
  if (fa && (st.moves.length || st.outOnly.length)) h += sec(`File into playlists (${st.moves.length + st.outOnly.length})`,
    'Copied, checked, then taken out of Free Agents. Tap a song to cancel.', '<div data-g="move">'
    + st.moves.map(t => row(t, `<div class="to ellipsis">+ ${pendingAddTargets(t.uri).map(p => esc(plName(p))).join(', ')}</div>`)).join('')
    + st.outOnly.map(t => row(t, '<div class="to">Already copied · leaves Free Agents</div>')).join('') + '</div>');
  if (!fa && st.adds.length) h += sec(`Also copy to (${st.adds.length})`, 'Copies only. Tap a song to cancel.', '<div data-g="move">'
    + st.adds.map(t => row(t, `<div class="to ellipsis">+ ${pendingAddTargets(t.uri).map(p => esc(plName(p))).join(', ')}</div>`)).join('') + '</div>');
  if (!fa && st.removes.length) h += sec(`Take out of ${esc(S.name)} (${st.removes.length})`,
    "Each one is copied to Free Agents and checked first, then waits there for your final delete review. If it's already in another keeper, it just stays there instead. Tap a song to keep it.",
    '<div data-g="rem">' + st.removes.map(t => row(t, t.copies > 1 ? `<div class="s">${t.copies} copies</div>` : '')).join('') + '</div>');
  if (fa && st.deletes.length) h += sec(`Delete permanently (${st.deletes.length})`,
    "Separate step with its own confirmation. They leave Free Agents and won't be in any of your playlists; they stay on Spotify. Tap a song to keep it in Free Agents, or ↺ to swipe it again.",
    '<div data-g="del">' + st.deletes.map(t => row(t, `<div class="s warnc">${S.queued[t.uri] ? 'Rejected in ' + esc(plName(S.queued[t.uri])) : 'Swiped left here'}</div>`,
      `<button class="pill again" data-again="${esc(t.uri)}" aria-label="Swipe again">↺</button>`)).join('') + '</div>'
    + (hasLiked() ? `<label class="row likerow"><span id="likeInfo">Also remove from Liked Songs <span class="dim">(checking…)</span></span>
        <input type="checkbox" id="optUnlike" class="switch" role="switch" ${settings.unlike !== false ? 'checked' : ''}></label>`
      : `<p class="tiny warnc">Liked Songs isn't connected, so hearts stay as they are. Connect it from the home screen.</p>`), 'danger');
  const later = [];
  if (st.undecided) later.push(`${plural(st.undecided, 'song')} not reviewed yet`);
  if (st.skipped) later.push(`${st.skipped} skipped`);
  if ((S.flagged || []).length) later.push(`${S.flagged.length} ${S.flagged.length === 1 ? 'needs' : 'need'} a look`);
  if (later.length) h += sec('Left for later', `Nothing happens to these: ${later.join(' · ')}.`, '');
  if (!h) h = '<p class="dim pad">Nothing to apply yet.</p>';
  $('rvBody').innerHTML = h;
  $('rvBody').querySelectorAll('[data-g=move] .item').forEach(el => {
    const u = el.dataset.uri, saved = [...(S.adds[u] || [])];
    el.onclick = () => { const off = el.classList.toggle('kept'); S.adds[u] = off ? saved.filter(p => S.addsApplied[u + '|' + p]) : saved;
      if (off && !S.adds[u].length) delete S.adds[u]; save(); refreshReviewButton(); };
  });
  $('rvBody').querySelectorAll('[data-g=rem] .item, [data-g=del] .item').forEach(el => el.onclick = e => {
    if (e.target.closest('[data-again]')) return;
    const u = el.dataset.uri, kept = el.classList.toggle('kept');
    S.decisions[u] = kept ? 'keep' : 'remove';
    if (kept && S.queued[u]) { el.dataset.q = S.queued[u]; delete S.queued[u]; setQueued(u, null); }
    else if (!kept && el.dataset.q) { S.queued[u] = el.dataset.q; }
    save(); refreshReviewButton();
  });
  if ($('optUnlike')) {
    $('optUnlike').onchange = e => { settings.unlike = e.target.checked; LS.set('settings', settings); };
    const del = st.deletes.map(t => t.uri);
    likedContains(del).then(set => { reviewLiked = set; if ($('likeInfo')) $('likeInfo').innerHTML = `Also remove from Liked Songs <span class="dim">(${set.size} of ${del.length} ${set.size === 1 ? 'is' : 'are'} liked)</span>`; })
      .catch(() => { if ($('likeInfo')) $('likeInfo').innerHTML = 'Also remove from Liked Songs <span class="dim">(couldn\'t check; will check again when deleting)</span>'; });
  }
  $('rvBody').querySelectorAll('[data-again]').forEach(b => b.onclick = () => { reopenSongs([b.dataset.again]); show('swipe'); toast('Back in the swipe stack'); });
  refreshReviewButton();
  show('review');
}

function apLog(msg) { const d = document.createElement('div'); d.textContent = msg; $('apLog').appendChild(d); $('apLog').scrollTop = 1e9; journalStep(msg); }
// Finds your Free Agents playlist, or creates a private one if it doesn't exist.
async function getFreeAgentsId() {
  let id = LS.get(userKey('fa_id'));
  if (id) {
    try { const p = await api('GET', `/playlists/${id}?fields=id,name`); if (p && p.id && isInboxName(p.name)) return id; } catch {}
  }
  me = me || await api('GET', '/me');
  const all = (await pageAll('/me/playlists?limit=50')).filter(p => p.owner?.id === me.id);
  const found = all.find(p => p.name === FREE_AGENTS_NAME) || all.find(p => isInboxName(p.name));
  if (found) { LS.set(userKey('fa_id'), found.id); return found.id; }
  const created = await api('POST', '/me/playlists', { name: FREE_AGENTS_NAME, public: false,
    description: "Songs that don't have a playlist yet. Sorted with Music Manager." });
  apLog(`Created private playlist "${FREE_AGENTS_NAME}".`);
  LS.set(userKey('fa_id'), created.id);
  return created.id;
}
const chunks = (arr, n) => Array.from({ length: Math.ceil(arr.length / n) }, (_, i) => arr.slice(i * n, i * n + n));

// Adds songs to a playlist, skipping ones already there, then verifies. Returns the set of verified URIs.
// Spotify accepts up to 100 songs per add (documented). If an add's answer is lost, adding stops and the playlist is
// re-read: songs that made it count as done, the rest stay pending. Nothing is sent twice on a guess.
async function addVerified(pid, uris) {
  let have = await loadContents(pid, 'fresh');
  const toAdd = uris.filter(u => !have.has(u));
  let uncertain = null;
  for (const c of chunks(toAdd, 100)) {
    try { await api('POST', `/playlists/${pid}/items`, { uris: c }); }
    catch (e) { if (e.uncertain) { uncertain = e; break; } throw e; }
  }
  if (toAdd.length) have = await loadContents(pid, true);   // verify against Spotify itself
  const verified = new Set(uris.filter(u => have.has(u)));
  if (uncertain) journalStep(`Lost answer while adding; re-read shows ${verified.size} of ${uris.length} in place.`);
  return { added: toAdd.filter(u => have.has(u)).length, already: uris.length - toAdd.length, verified, uncertain };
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

// ---------- Liked Songs (library) ----------
// Reading: GET /me/tracks. Checking / removing / adding hearts: /me/library endpoints, which take song links (URIs).
const LIB_CHUNK = 40;
async function likedContains(uris) {
  const out = new Set();
  for (const c of chunks(uris, LIB_CHUNK)) {
    const r = await api('GET', '/me/library/contains?uris=' + encodeURIComponent(c.join(',')));
    (r || []).forEach((v, i) => { if (v) out.add(c[i]); });
  }
  return out;
}
// Removes hearts, then checks. Returns the set that is confirmed no longer liked.
async function unlikeVerified(uris) {
  for (const c of chunks(uris, LIB_CHUNK)) await api('DELETE', '/me/library?uris=' + encodeURIComponent(c.join(',')));
  await sleep(400);
  const still = await likedContains(uris);
  return new Set(uris.filter(u => !still.has(u)));
}
async function likeVerified(uris) {
  for (const c of chunks(uris, LIB_CHUNK)) await api('PUT', '/me/library?uris=' + encodeURIComponent(c.join(',')), { uris: c });
  await sleep(400);
  return likedContains(uris);
}

// A list on this device of songs you deleted from Free Agents, so you can find them again.
function logRemoved(tracks) {
  const log = LS.get('removed_log') || [];
  const at = new Date().toISOString();
  tracks.forEach(t => log.push({ uri: t.uri, name: t.name, artist: t.artist, at, user: acct(), from: t.from || undefined, ...(t.unliked ? { unliked: true } : {}) }));
  LS.set('removed_log', log.slice(-2000));
}

// ---------- apply screen helpers ----------
// Before any change to Spotify: if offline or Spotify has paused the app, stop right here, change nothing,
// record nothing, and say exactly that. Returns true when the run must not start.
function cannotStart(retry) {
  const paused = coolUntil() > Date.now(), off = navigator.onLine === false;
  if (!paused && !off) return false;
  show('apply'); $('apLog').innerHTML = '';
  $('apIcon').className = 'logo bad'; $('apIcon').textContent = off ? '⌁' : '⏸';
  $('apTitle').textContent = off ? "You're offline" : 'Spotify has paused the app';
  $('apMsg').textContent = (off ? 'Nothing was changed. Your decisions are saved on this phone. Tap Try again when you\'re back online.'
    : rateLimitError().message + ' Nothing was changed. Your decisions are saved; apply them after the pause.');
  $('btnApplyRetry').onclick = retry; $('btnApplyRetry').classList.toggle('hidden', !off); $('btnApplyDone').classList.remove('hidden');
  return true;
}
function apStart(title, kind, ctx, retry) {
  if (cannotStart(retry)) return false;
  if (kind) journalBegin(kind, title, ctx || {});
  show('apply');
  $('apLog').innerHTML = ''; $('apIcon').className = 'logo spin'; $('apIcon').textContent = '↻';
  $('apTitle').textContent = title; $('apMsg').textContent = 'Keep the app open until this finishes.';
  $('btnApplyDone').classList.add('hidden'); $('btnApplyRetry').classList.add('hidden');
  return true;
}
const apOk = m => apLog('✓ ' + m), apBad = m => apLog('✗ ' + m);
function apFinish(bad, okTitle, okMsg, retry) {
  const wrote = !!(jCur && jCur.wrote), net = Date.now() - lastNetErrAt < 60000;
  journalEnd(jStatus(bad), bad ? (wrote ? `${bad} not done` : 'nothing changed') : okTitle);
  if (bad) {
    $('apIcon').className = 'logo bad'; $('apIcon').textContent = '!';
    $('apTitle').textContent = net ? 'The connection dropped' : `${bad} ${bad === 1 ? "change didn't" : "changes didn't"} go through`;
    $('apMsg').textContent = (wrote ? 'Everything marked ✓ is done; the rest is unchanged.' : 'Nothing was changed in Spotify.')
      + ' Nothing was taken out of a playlist without a checked copy. ' + (net ? "Tap Try again when you're back online: " : 'Try again is safe: ')
      + 'it rechecks Spotify and never adds duplicates.';
    $('btnApplyRetry').onclick = retry; $('btnApplyRetry').classList.remove('hidden');
  } else {
    $('apIcon').className = 'logo ok'; $('apIcon').textContent = '✓';
    $('apTitle').textContent = okTitle; $('apMsg').textContent = okMsg;
  }
  $('btnApplyDone').classList.remove('hidden');
}
const keeperIds = () => owned.filter(p => isKept(p) && (!S || p.id !== S.pid)).map(p => p.id);

// Reversible changes only: copies, filing out of Free Agents, keeper removals (via Free Agents). Never permanent deletes.
async function applyChanges() {
  const fa = faSession();
  if (!apStart('Applying changes…', 'apply', { pid: S.pid, name: S.name }, applyChanges)) return;
  let bad = 0;
  const done = [];
  try {
    // 1. Copies into keepers, each rechecked and verified
    const byTarget = new Map();
    for (const t of S.tracks) for (const pid of pendingAddTargets(t.uri)) { if (!byTarget.has(pid)) byTarget.set(pid, []); byTarget.get(pid).push(t.uri); }
    for (const [pid, uris] of byTarget) {
      try {
        const r = await addVerified(pid, uris);
        let ok = 0;
        for (const u of uris) if (r.verified.has(u)) { S.addsApplied[u + '|' + pid] = true; markPlaced(u, pid); ok++; } else bad++;
        save();
        (ok === uris.length ? apOk : apBad)(`${plName(pid)}: ${ok} of ${uris.length} copied${r.already ? ` (${r.already} were already there)` : ''}.`);
        if (ok) done.push(`${ok} copied`);
      } catch (e) { bad += uris.length; apBad(`${plName(pid)}: couldn't copy (${e.message}).`); }
    }
    // 2. Free Agents: a song leaves only when ALL its picked copies are verified
    if (fa) {
      const out = S.tracks.filter(t => S.decisions[t.uri] === 'keep' && (S.adds[t.uri] || []).length && !S.movedOut[t.uri]);
      const ready = out.filter(t => S.adds[t.uri].every(pid => S.addsApplied[t.uri + '|' + pid])).map(t => t.uri);
      const waiting = out.length - ready.length;
      if (ready.length) {
        const g = await removeAllCopies(S.pid, ready);
        const n = ready.filter(u => g.gone.has(u));
        n.forEach(u => { S.movedOut[u] = true; setQueued(u, null); });
        bad += ready.length - n.length; save();
        (n.length === ready.length ? apOk : apBad)(`Free Agents: ${n.length} of ${ready.length} filed songs taken out.`);
        if (n.length) done.push(`${n.length} filed`);
      }
      if (waiting) apBad(`${waiting} stay in Free Agents until their copies are confirmed.`);
    }
    // 3. Keeper removals: another keeper has it -> just take it out here; otherwise copy to Free Agents, verify, take out, queue for final review
    const rem = S.tracks.filter(t => !fa && S.decisions[t.uri] === 'remove' && !S.applied[t.uri]);
    if (rem.length) {
      const uris = rem.map(t => t.uri);
      const elsewhere = new Map();   // uri -> keeper name that still has it
      for (const pid of keeperIds()) { const c = await loadContents(pid, 'fresh'); for (const u of uris) if (c.has(u) && !elsewhere.has(u)) elsewhere.set(u, plName(pid)); }
      const toFA = uris.filter(u => !elsewhere.has(u));
      let verifiedFA = new Set();
      if (toFA.length) {
        try { verifiedFA = (await addVerified(await getFreeAgentsId(), toFA)).verified; }
        catch (e) { apBad(`Free Agents copy failed (${e.message}).`); }
        if (verifiedFA.size < toFA.length) apBad(`${toFA.length - verifiedFA.size} couldn't be confirmed in Free Agents, so ${toFA.length - verifiedFA.size === 1 ? 'it stays' : 'they stay'} in ${S.name}.`);
      }
      const safe = uris.filter(u => elsewhere.has(u) || verifiedFA.has(u));
      const g = safe.length ? await removeAllCopies(S.pid, safe) : { gone: new Set() };
      let nQ = 0, nElse = 0;
      for (const t of rem) {
        if (!g.gone.has(t.uri) || !safe.includes(t.uri)) continue;
        S.applied[t.uri] = true;
        if (elsewhere.has(t.uri)) nElse++;
        else { nQ++; setQueued(t.uri, { from: S.pid, fromName: S.name, name: t.name, artist: t.artist, at: Date.now() }); }
      }
      bad += uris.length - nQ - nElse; save();
      plContents.delete(S.pid);
      if (nQ) apOk(`${nQ} taken out of ${S.name} and waiting in Free Agents for your final delete review.`);
      if (nElse) apOk(`${nElse} taken out of ${S.name}; ${nElse === 1 ? 'it stays' : 'they stay'} in another keeper (not queued).`);
      if (nQ + nElse < uris.length) apBad(`${uris.length - nQ - nElse} still in ${S.name}.`);
      if (nQ + nElse) done.push(`${nQ + nElse} removed`);
    }
    apFinish(bad, done.join(' · ') || 'Done', fa ? 'Every copy was checked before anything left Free Agents.' : 'Rejected songs wait in Free Agents for your final delete review. Nothing was deleted permanently.', applyChanges);
  } catch (e) {
    save(); apBad(e.message);
    apFinish(1, '', '', applyChanges); $('apTitle').textContent = 'Stopped';
  }
}

// Permanent step, Free Agents only, separate confirmation. Rechecks Free Agents right before deleting.
async function applyDeletions() {
  if (!apStart('Deleting from Free Agents…', 'delete', { pid: S.pid, name: S.name }, applyDeletions)) return;
  const list = S.tracks.filter(t => S.decisions[t.uri] === 'remove' && !S.applied[t.uri]);
  try {
    const inKeeper = new Set();
    for (const pid of keeperIds()) (await loadContents(pid, 'fresh')).forEach(u => inKeeper.add(u));
    const g = await removeAllCopies(S.pid, list.map(t => t.uri));
    const gone = list.filter(t => g.gone.has(t.uri));
    gone.forEach(t => { S.applied[t.uri] = true; setQueued(t.uri, null); });
    let bad = list.length - gone.length;
    if (gone.length) apOk(`${gone.length} taken out of Free Agents${g.already ? ` (${g.already} were already gone)` : ''}.`);
    if (bad) apBad(`${bad} still in Free Agents.`);
    // Hearts: only for songs that really left Free Agents and are in no keeper, rechecked right now
    if (hasLiked() && settings.unlike !== false) {
      const cand = gone.filter(t => !inKeeper.has(t.uri)).map(t => t.uri);
      try {
        const liked = cand.length ? await likedContains(cand) : new Set();
        if (liked.size) {
          const off = await unlikeVerified([...liked]);
          gone.forEach(t => { if (off.has(t.uri)) t.unliked = true; });
          bad += liked.size - off.size;
          (off.size === liked.size ? apOk : apBad)(`Liked Songs: ${off.size} of ${liked.size} hearts removed.`);
        }
      } catch (e) { bad++; apBad(`Liked Songs: couldn't remove hearts (${e.message}). The songs are out of Free Agents.`); }
    }
    gone.forEach(t => { if (S.queued[t.uri]) t.from = plName(S.queued[t.uri]); });
    logRemoved(gone.filter(t => !inKeeper.has(t.uri)));
    save();
    apFinish(bad, `Deleted ${plural(gone.length, 'song')}`, "They won't play when you shuffle your playlists. Listed in Settings › Recently deleted; Put back returns a song to Free Agents (and Liked Songs if it was liked), not its old playlist or position.", applyDeletions);
  } catch (e) { save(); apBad(e.message); apFinish(1, '', '', applyDeletions); $('apTitle').textContent = 'Stopped'; }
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
  finally { btn.disabled = false; btn.textContent = 'Export for ChatGPT'; }
}
async function copyExport() {
  const ta = $('exportText');
  try { await navigator.clipboard.writeText(ta.value); toast('Copied. Paste it into ChatGPT.'); }
  catch { ta.removeAttribute('readonly'); ta.focus(); ta.select(); ta.setSelectionRange(0, ta.value.length); document.execCommand('copy'); ta.setAttribute('readonly', ''); ta.blur(); pinViewport(); toast('Copied. Paste it into ChatGPT.'); }
}

// ================= BACKUP =================
// Read-only. Saves every playlist you own (names + every song) to a file you keep, and a compact copy on this phone.
// Backup file, format version 2 (see BACKUP_FORMAT in README):
//  - playlists: every playlist you own with every song (read from Spotify now; left out if offline or paused)
//  - state: this app's own data for your account (settings, keepers, progress, decisions, history, recovery records)
// Never included: login tokens, the app ID, usage counts or anything from another account.
async function makeBackup(progress) {
  me = me || (LS.get('me') && LS.get('me').id ? LS.get('me') : null) || await api('GET', '/me');
  const out = { app: 'Music Manager', format: BACKUP_FORMAT, version: BACKUP_VERSION, appVersion: APP_VERSION, at: new Date().toISOString(),
                user: me.id, playlistsIncluded: true, playlists: [], state: backupState() };
  try {
    const mine = (await pageAll('/me/playlists?limit=50')).filter(p => p.owner?.id === me.id);
    let i = 0;
    for (const p of mine) {
      progress(`Reading ${++i} of ${mine.length}…`);
      const items = await pageAll(`/playlists/${p.id}/items?limit=50`);
      out.playlists.push({ id: p.id, name: p.name, description: decodeEntities(p.description || ''), public: !!p.public,
        songs: items.map(e => { const t = entryTrack(e); return t ? { uri: t.uri, name: t.name, artist: (t.artists || []).map(a => a.name).join(', '),
          added: e.added_at || null, ...(e.is_local || t.is_local ? { local: true } : {}) } : null; }).filter(Boolean) });
    }
  } catch (e) {
    if (!(e.rateLimited || e.offline)) throw e;
    out.playlistsIncluded = false; out.playlists = []; out.playlistsNote = 'Spotify was unreachable, so playlist contents are not in this file. App progress is.';
  }
  LS.set('backup_last', { at: out.at, user: me.id, lists: out.playlists.length, songs: out.playlists.reduce((a, p) => a + p.songs.length, 0), full: out.playlistsIncluded });
  return out;
}
const backupInfo = () => {
  const b = LS.get('backup_last'); if (!b || !isMine(b.user)) return null;
  const songs = b.songs != null ? b.songs : (b.playlists || []).reduce((a, p) => a + (p.uris || []).length, 0);   // older markers kept the whole list
  return { at: new Date(b.at), songs, lists: b.lists != null ? b.lists : (b.playlists || []).length, full: b.full !== false };
};
// Two taps: the first reads everything (slow), the second hands the file to iOS (must happen right after a tap).
function wireBackupButton(btn) {
  let file = null;
  const idle = btn.textContent;
  btn.onclick = async () => {
    if (file) {
      try {
        if (navigator.canShare && navigator.canShare({ files: [file] })) { await navigator.share({ files: [file], title: 'Music Manager backup' }); }
        else { const a = document.createElement('a'); a.href = URL.createObjectURL(file); a.download = file.name; document.body.appendChild(a); a.click(); a.remove(); }
        toast('Backup saved.');
      } catch (e) { if (e.name !== 'AbortError') toast("Couldn't open the share sheet: " + e.message, 4500); }
      pinViewport(); return;
    }
    btn.disabled = true;
    try {
      const data = await makeBackup(m => btn.textContent = m);
      const n = data.playlists.reduce((a, p) => a + p.songs.length, 0);
      file = new File([JSON.stringify(data)], `music-manager-backup-${dayKey(new Date())}.json`, { type: 'application/json' });
      btn.textContent = data.playlistsIncluded ? `Save file (${plural(data.playlists.length, 'playlist')}, ${plural(n, 'song')})` : 'Save file (app progress only)';
      if (!data.playlistsIncluded) toast("Spotify is unreachable, so this backup has your app progress but not playlist contents.", 5000);
      btn.classList.add('primary');
      toast('Backup ready. Tap again to save it to Files.');
    } catch (e) { btn.textContent = idle; toast('Backup failed: ' + e.message, 5000); }
    finally { btn.disabled = false; }
  };
}

// ================= RECENTLY DELETED =================
function openDeleted() {
  const log = LS.get('removed_log') || [];
  const items = log.map((x, i) => ({ ...x, i })).filter(x => isMine(x.user)).reverse();
  $('deletedList').innerHTML = items.length ? items.map(x => `<div class="item"><div class="meta">
      <div class="t ellipsis">${esc(x.name)}</div><div class="s ellipsis">${esc(x.artist)} · ${new Date(x.at).toLocaleDateString()}${x.from ? ' · was in ' + esc(x.from) : ''}${x.unliked ? ' · was liked' : ''}</div></div>
      ${x.restored ? '<span class="tag">Back</span>' : `<button class="pill" data-i="${x.i}">Put back</button>`}</div>`).join('')
    : '<p class="dim">Nothing deleted yet.</p>';
  $('deletedList').querySelectorAll('[data-i]').forEach(b => b.onclick = async () => {
    b.disabled = true; b.textContent = '…';
    try {
      const all = LS.get('removed_log') || [], x = all[+b.dataset.i];
      const r = await addVerified(await getFreeAgentsId(), [x.uri]);
      if (!r.verified.has(x.uri)) throw new Error("couldn't confirm it");
      let hearted = false;
      if (x.unliked && hasLiked()) { try { hearted = (await likeVerified([x.uri])).has(x.uri); } catch {} }
      x.restored = true; LS.set('removed_log', all);
      toast(`"${x.name}" is back in Free Agents${x.unliked ? (hearted ? ' and Liked Songs' : ". Couldn't re-like it; heart it in Spotify") : ''}`, 4500); openDeleted();
    } catch (e) { toast("Couldn't put it back: " + e.message, 4500); b.disabled = false; b.textContent = 'Put back'; }
  });
  $('sheet').classList.add('hidden');
  $('deletedSheet').classList.remove('hidden');
}

// ================= WIRING =================
$('btnDeleted').onclick = openDeleted;
$('btnFlags').onclick = openFlags;
$('btnInfoClose').onclick = () => $('infoSheet').classList.add('hidden');
$('infoSheet').onclick = e => { if (e.target.id === 'infoSheet') $('infoSheet').classList.add('hidden'); };
// ---------- new version check (the Home Screen app can hold an old copy for a while) ----------
async function checkForUpdate() {
  try {
    const r = await fetch('version.json?t=' + Date.now(), { cache: 'no-store' });
    const v = (await r.json()).version;
    if (v && v !== APP_VERSION) $('updateBar').classList.remove('hidden');
  } catch {}
}
// Progress lives in this phone's storage, so reloading never loses it. The query string skips any cached page.
// Never reload in the middle of a change to Spotify; your decisions are saved, so reloading otherwise loses nothing.
$('btnUpdate').onclick = () => {
  if (jCur) { toast('Changes are being applied. Reload when they finish.', 4000); return; }
  location.replace(REDIRECT_URI + '?u=' + Date.now());
};
document.addEventListener('visibilitychange', () => { if (!document.hidden) checkForUpdate(); });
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
$('btnSettings').onclick = () => { $('appVersion').textContent = 'Music Manager ' + APP_VERSION; $('optAuto').checked = settings.autoplay; $('optSound').value = settings.sound; $('optStart').value = String(settings.start); $('optGoal').value = String(settings.goal);
  const nDel = (LS.get('removed_log') || []).filter(x => !x.restored && isMine(x.user)).length; const bk = backupInfo();
  if (!$('btnBackup').classList.contains('primary')) $('btnBackup').innerHTML = 'Save a backup' + (bk ? ` <span class="val">Last: ${esc(bk.at.toLocaleDateString(undefined, { month: 'short', day: 'numeric' }))}</span>` : ' <span class="val">Never</span>');
  $('btnDeleted').innerHTML = 'Recently deleted' + (nDel ? ` <span class="val">${nDel}</span>` : '');
  $('sheet').classList.remove('hidden'); };
$('btnCloseSheet').onclick = () => $('sheet').classList.add('hidden');
$('sheet').onclick = e => { if (e.target.id === 'sheet') $('sheet').classList.add('hidden'); };
$('optAuto').onchange = e => { settings.autoplay = e.target.checked; LS.set('settings', settings); };
$('optSound').onchange = e => setSound(e.target.value);
$('btnSound').onclick = cycleSound;
$('optStart').onchange = e => { settings.start = Number(e.target.value); LS.set('settings', settings); };
// Removes every trace of the app on this phone: login, progress, history, backups marker, offline copy.
// Spotify itself is not touched. Asked twice because it can't be undone.
$('btnErase').onclick = async () => {
  if (!confirm('Erase Music Manager from this phone?\n\nYour login, swipe progress, decisions not yet applied, history and Recently deleted list are removed. Your Spotify playlists are not changed.')) { pinViewport(); return; }
  if (!confirm('This can\'t be undone. Erase now?')) { pinViewport(); return; }
  try { Object.keys(localStorage).filter(k => k.startsWith('mm_')).forEach(k => localStorage.removeItem(k)); } catch {}
  try { (await caches.keys()).filter(k => k.startsWith('mm-shell-')).forEach(k => caches.delete(k)); } catch {}
  location.replace(REDIRECT_URI);
};
$('btnLogout').onclick = () => { if (!confirm('Log out on this device? Your swipe progress is kept.')) return; LS.del('token'); LS.del('me'); me = null; $('sheet').classList.add('hidden'); show('login'); };
$('btnBack').onclick = () => { pause(); S = null; loadPicker(); };
$('btnReview').onclick = openReview;
$('btnReviewBack').onclick = () => { show('swipe'); renderCards(); };
$('btnApply').onclick = () => {
  const st = reviewState(), parts = [];
  if (st.adds.length) parts.push(`• Copy ${plural(st.adds.length, 'song')} into other keepers.`);
  if (st.moves.length + st.outOnly.length) parts.push(`• File ${plural(st.moves.length + st.outOnly.length, 'song')}: copy, check, then take out of Free Agents.`);
  if (st.removes.length) parts.push(`• Take ${plural(st.removes.length, 'song')} out of "${S.name}" (copied to Free Agents first for your final delete review, unless already in another keeper).`);
  const ok = confirm(`Apply these changes to Spotify?\n\n${parts.join('\n')}\n\nNothing is deleted permanently in this step.`);
  pinViewport(); if (ok) applyChanges();
};
$('btnDeleteFinal').onclick = () => {
  const n = reviewState().deletes.length; if (!n) return;
  const unlike = hasLiked() && settings.unlike !== false, nl = [...reviewLiked].filter(u => reviewState().deletes.some(t => t.uri === u)).length;
  const ok = confirm(`Permanently delete ${plural(n, 'song')} from Free Agents?\n\nThey won't play when you shuffle any of your playlists.`
    + (unlike ? `${nl ? ` ${nl} ${nl === 1 ? 'is' : 'are'} also removed from Liked Songs.` : ' Any that are liked are also removed from Liked Songs.'}` : ' Hearts in Liked Songs are left as they are.')
    + `\n\nRecently deleted can put them back into Free Agents${unlike ? ' (and Liked Songs)' : ''}, but not into their old playlists or positions.`);
  pinViewport(); if (ok) applyDeletions();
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

window.addEventListener('DOMContentLoaded', async () => {
  // Invite links look like .../music-manager/#cid=<Client ID>. The part after # never leaves the phone.
  const hp = new URLSearchParams(location.hash.slice(1));
  if (hp.get('cid')) { LS.set('client_id', hp.get('cid').trim()); history.replaceState(null, '', REDIRECT_URI); }
  $('clientId').value = LS.get('client_id') || '';
  if ($('clientId').value) { $('clientId').classList.add('hidden'); $('btnShowCid').classList.remove('hidden'); }
  await handleRedirect();
  if (new URLSearchParams(location.search).has('u')) history.replaceState(null, '', REDIRECT_URI);
  checkForUpdate();
  if (LS.get('token')) loadPicker(); else show('login');
});
