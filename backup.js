// Music Manager: full backup contents and restore.
// Loaded after app.js. A backup file (format version 2) holds your playlists (from Spotify) and this app's own
// state for your account. Restoring only MERGES into this phone: it never overwrites newer data, never changes
// Spotify, and can be repeated safely. Restored decisions wait for you to review and apply them.

const BACKUP_FORMAT = 'music-manager-backup';
const BACKUP_VERSION = 2;
const BACKUP_MAX_BYTES = 25 * 1024 * 1024;

// This account's app data, as it is on this phone. No tokens, app ID, usage counts or other accounts.
function backupState() {
  const mine = x => x && isMine(x.user);
  const sessions = {};
  for (const k of sessionKeys()) {
    const raw = LS.get(k); if (!raw || !Array.isArray(raw.tracks) || !isMine(raw.user)) continue;
    sessions[raw.pid] = raw;   // already in compact form
  }
  const ts = tstate(), tOut = {};
  for (const [u, x] of Object.entries(ts)) {
    const o = {};
    if (x.placed && Object.keys(x.placed).some(pid => sessions[pid] || (LS.get('owned_all') || {}).ids?.includes(pid))) o.placed = x.placed;
    if (x.h && isMine(x.h.u)) o.h = x.h;
    if (Object.keys(o).length) tOut[u] = o;
  }
  const q = delQueue(), qOut = {};
  for (const [u, x] of Object.entries(q)) if (mineQ(x)) qOut[u] = x;
  const last = LS.get('last_session');
  return {
    settings: LS.get('settings') || null,
    kept_override: LS.get('kept_override') || {},
    kept_confirmed: !!LS.get('kept_confirmed'),
    chip_usage: LS.get('chip_usage') || {},
    stats: LS.get('stats') || { days: {} },
    sessions, tstate: tOut, del_queue: qOut,
    removed_log: (LS.get('removed_log') || []).filter(x => isMine(x.user)),
    journal: journal().filter(x => isMine(x.user) && x.status !== 'running' && x.status !== 'dismissed').slice(-60),
    last_session: mine(last) || (last && !last.user) ? last : null
  };
}

// ---------- reading and checking a file ----------
// Returns { ok, error } or { ok: true, data, plan }. Never writes anything.
function checkBackup(text) {
  let d;
  try { d = JSON.parse(text); } catch { return { ok: false, error: "This file isn't a Music Manager backup (it can't be read as one)." }; }
  if (!d || typeof d !== 'object' || d.app !== 'Music Manager') return { ok: false, error: "This file isn't a Music Manager backup." };
  const v = Number(d.version) || 1;
  if (v > BACKUP_VERSION) return { ok: false, error: `This backup was made by a newer version of Music Manager (format ${v}). Update the app, then try again.` };
  if (v < 2 || !d.state || typeof d.state !== 'object')
    return { ok: false, error: 'This is an older backup with playlist contents only. It has no app progress to restore. It still works as a record of your playlists (see the README for rebuilding playlists from it).' };
  if (!acct()) return { ok: false, error: 'Log in first, so the app can check this backup belongs to your account.' };
  if (d.user !== acct()) return { ok: false, error: 'This backup belongs to a different Spotify account. Log in with that account to restore it. Nothing was changed.' };
  return { ok: true, data: d, plan: restorePlan(d.state) };
}

// ---------- merging (pure: computes, writes nothing) ----------
const isObj = x => x && typeof x === 'object' && !Array.isArray(x);
const validSession = s => isObj(s) && typeof s.pid === 'string' && Array.isArray(s.tracks) && isObj(s.decisions || {})
  && s.tracks.every(t => isObj(t) && typeof t.uri === 'string');
function restorePlan(st) {
  const plan = { sessionsNew: [], sessionsNewer: [], sessionsKeptLocal: 0, invalid: 0, pending: 0, history: 0, queue: 0, deleted: 0, journal: 0, settings: false, keepers: 0 };
  for (const [pid, s] of Object.entries(isObj(st.sessions) ? st.sessions : {})) {
    if (!validSession(s) || s.pid !== pid) { plan.invalid++; continue; }
    const local = LS.get('session_' + pid);
    const pend = Object.entries(s.decisions || {}).filter(([u, d]) => (d === 'remove' && !(s.applied || {})[u]) || (d === 'keep' && ((s.adds || {})[u] || []).some(p => !(s.addsApplied || {})[u + '|' + p]))).length;
    if (!local) { plan.sessionsNew.push(pid); plan.pending += pend; }
    else if ((local.updated || local.created || 0) < (s.updated || s.created || 0) && Object.keys(s.decisions || {}).length > Object.keys(local.decisions || {}).length) { plan.sessionsNewer.push(pid); plan.pending += pend; }
    else plan.sessionsKeptLocal++;
  }
  const ts = tstate();
  for (const [u, x] of Object.entries(isObj(st.tstate) ? st.tstate : {})) if (isObj(x) && isObj(x.h) && (!ts[u] || !ts[u].h || (ts[u].h.at || 0) < (x.h.at || 0))) plan.history++;
  const q = delQueue();
  for (const u of Object.keys(isObj(st.del_queue) ? st.del_queue : {})) if (!q[u]) plan.queue++;
  const log = LS.get('removed_log') || [], have = new Set(log.map(x => x.uri + '|' + x.at));
  plan.deleted = (Array.isArray(st.removed_log) ? st.removed_log : []).filter(x => isObj(x) && x.uri && !have.has(x.uri + '|' + x.at)).length;
  const jIds = new Set(journal().map(x => x.id));
  plan.journal = (Array.isArray(st.journal) ? st.journal : []).filter(x => isObj(x) && x.id && !jIds.has(x.id)).length;
  plan.settings = !LS.get('settings') && isObj(st.settings);
  const ko = LS.get('kept_override') || {};
  plan.keepers = Object.keys(isObj(st.kept_override) ? st.kept_override : {}).filter(k => !(k in ko)).length;
  plan.nothing = !plan.sessionsNew.length && !plan.sessionsNewer.length && !plan.history && !plan.queue && !plan.deleted && !plan.journal && !plan.settings && !plan.keepers;
  return plan;
}

// ---------- applying (merge only; safe to repeat; interrupted runs are finished by running it again) ----------
function applyRestore(d) {
  const st = d.state, plan = restorePlan(st), me_ = acct();
  LS.set('restore_running', { at: Date.now(), from: d.at });
  // sessions: new ones, and ones where the backup is newer AND has more decisions. They're marked so the next
  // open re-reads the playlist from Spotify (snap cleared) before anything can be applied.
  for (const pid of [...plan.sessionsNew, ...plan.sessionsNewer]) {
    const s = Object.assign({}, st.sessions[pid], { snap: null, restored: Date.now(), user: me_ });
    LS.set('session_' + pid, s);
  }
  const ts = tstate();
  for (const [u, x] of Object.entries(isObj(st.tstate) ? st.tstate : {})) {
    if (!isObj(x)) continue;
    const cur = ts[u] = ts[u] || {};
    if (isObj(x.placed)) cur.placed = Object.assign({}, x.placed, cur.placed || {});
    if (isObj(x.h) && (!cur.h || (cur.h.at || 0) < (x.h.at || 0))) cur.h = Object.assign({}, x.h, { u: me_ });
  }
  LS.set('tstate', ts);
  const q = delQueue();
  for (const [u, x] of Object.entries(isObj(st.del_queue) ? st.del_queue : {})) if (!q[u] && isObj(x)) q[u] = Object.assign({}, x, { user: me_ });
  LS.set('del_queue', q);
  const log = LS.get('removed_log') || [], have = new Set(log.map(x => x.uri + '|' + x.at));
  for (const x of Array.isArray(st.removed_log) ? st.removed_log : []) if (isObj(x) && x.uri && !have.has(x.uri + '|' + x.at)) log.push(Object.assign({}, x, { user: me_ }));
  log.sort((a, b) => String(a.at).localeCompare(String(b.at)));
  LS.set('removed_log', log.slice(-2000));
  const j = journal(), jIds = new Set(j.map(x => x.id));
  for (const x of Array.isArray(st.journal) ? st.journal : []) if (isObj(x) && x.id && !jIds.has(x.id)) j.push(Object.assign({}, x, { user: me_, status: x.status === 'running' ? 'stopped' : x.status }));
  j.sort((a, b) => (a.at || 0) - (b.at || 0)); LS.set('journal', j.slice(-60));
  if (plan.settings) { Object.assign(settings, st.settings); if (!SOUND_MODES.includes(settings.sound)) settings.sound = 'full'; LS.set('settings', settings); }
  const ko = LS.get('kept_override') || {};
  for (const [k, v] of Object.entries(isObj(st.kept_override) ? st.kept_override : {})) if (!(k in ko)) ko[k] = !!v;
  LS.set('kept_override', ko);
  if (st.kept_confirmed) LS.set('kept_confirmed', true);
  const cu = LS.get('chip_usage') || {};
  for (const [k, v] of Object.entries(isObj(st.chip_usage) ? st.chip_usage : {})) cu[k] = Math.max(cu[k] || 0, Number(v) || 0);
  LS.set('chip_usage', cu);
  const stats = LS.get('stats') || { days: {} };
  for (const [k, v] of Object.entries(isObj(st.stats?.days) ? st.stats.days : {})) stats.days[k] = Math.max(stats.days[k] || 0, Number(v) || 0);
  LS.set('stats', stats);
  if (!LS.get('last_session') && isObj(st.last_session)) LS.set('last_session', Object.assign({}, st.last_session, { user: me_ }));
  LS.del('restore_running');
  return plan;
}

// ---------- screens ----------
function planText(p) {
  const rows = [];
  if (p.sessionsNew.length) rows.push(`Progress for ${plural(p.sessionsNew.length, 'playlist')} that ${p.sessionsNew.length === 1 ? 'has' : 'have'} none on this phone`);
  if (p.sessionsNewer.length) rows.push(`Newer progress for ${plural(p.sessionsNewer.length, 'playlist')}`);
  if (p.pending) rows.push(`${plural(p.pending, 'decision')} not yet applied (they wait for your review; nothing is applied automatically)`);
  if (p.history) rows.push(`${plural(p.history, 'song')} of listening history`);
  if (p.queue) rows.push(`${plural(p.queue, 'song')} waiting for final review`);
  if (p.deleted) rows.push(`${plural(p.deleted, 'entry', )} in Recently deleted`.replace('entrys', 'entries'));
  if (p.journal) rows.push(`${plural(p.journal, 'entry')} of change history`.replace('entrys', 'entries'));
  if (p.keepers) rows.push(`${plural(p.keepers, 'keeper choice')}`);
  if (p.settings) rows.push('Your settings');
  return rows;
}
function openRestore(file) {
  if (!file) return;
  if (file.size > BACKUP_MAX_BYTES) { toast("That file is too big to be a Music Manager backup.", 4500); return; }
  const r = new FileReader();
  r.onerror = () => toast("Couldn't read that file.", 4000);
  r.onload = () => {
    const c = checkBackup(String(r.result || ''));
    $('sheet').classList.add('hidden');
    $('infoTitle').textContent = 'Restore from a backup';
    if (!c.ok) { $('infoBody').innerHTML = `<p>${esc(c.error)}</p><p class="tiny dim">Nothing on this phone or in Spotify was changed.</p>`; $('infoSheet').classList.remove('hidden'); return; }
    const p = c.plan, d = c.data, rows = planText(p);
    $('infoBody').innerHTML = `<p class="tiny dim">Backup from ${esc(new Date(d.at).toLocaleString([], { dateStyle: 'medium', timeStyle: 'short' }))}${d.appVersion ? ` · Music Manager ${esc(d.appVersion)}` : ''}</p>`
      + (p.nothing ? '<p>Everything in this backup is already on this phone (or newer here). Nothing to restore.</p>'
        : `<h4>Will be added to this phone</h4>${rows.map(x => `<div class="tiny">• ${esc(x)}</div>`).join('')}`)
      + (p.sessionsKeptLocal ? `<p class="tiny dim">${plural(p.sessionsKeptLocal, 'playlist')}: this phone already has the same or newer progress, so it's kept.</p>` : '')
      + (p.invalid ? `<p class="tiny warnc">${plural(p.invalid, 'part')} of the file looked damaged and will be skipped.</p>` : '')
      + `<h4>What restoring does</h4>
         <div class="tiny">• Adds to what's on this phone. Never replaces newer data.</div>
         <div class="tiny">• Changes nothing in Spotify. Each playlist is rechecked with Spotify when you open it; restored decisions wait for Review.</div>
         <div class="tiny">• Can't bring back songs or hearts already removed in Spotify. Recently deleted can put songs back into Free Agents.</div>`
      + (d.playlistsIncluded && d.playlists?.length ? `<p class="tiny dim">The file also lists ${plural(d.playlists.length, 'playlist')} and their songs as a record. They're not written to Spotify.</p>` : '')
      + (p.nothing ? '' : '<button class="primary" id="btnRestoreGo">Restore</button>');
    if ($('btnRestoreGo')) $('btnRestoreGo').onclick = () => {
      const res = applyRestore(d);
      $('infoSheet').classList.add('hidden');
      toast(`Restored. ${res.pending ? `${plural(res.pending, 'decision')} wait for your review. ` : ''}Nothing in Spotify changed.`, 6000);
      loadPicker();
    };
    $('infoSheet').classList.remove('hidden');
  };
  r.readAsText(file);
}

$('btnRestore').onclick = () => { $('restoreFile').value = ''; $('restoreFile').click(); };
$('restoreFile').onchange = e => openRestore(e.target.files && e.target.files[0]);
if (LS.get('restore_running')) setTimeout(() => toast('A restore was interrupted. Restore the same file again from Settings; repeating it is safe.', 7000), 1500);
