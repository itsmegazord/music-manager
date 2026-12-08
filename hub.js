// Music Manager: Home dashboard, Library, Activity and diagnostics.
// Loaded after app.js and organize.js. Everything here reads what's already saved on this phone:
// opening these screens, searching and filtering send nothing to Spotify.

// ---------- what's saved locally ----------
function sessionKeys() {
  const out = [];
  try { for (let i = 0; i < localStorage.length; i++) { const k = localStorage.key(i); if (k && k.startsWith('mm_session_')) out.push(k.slice(3)); } } catch {}
  return out;
}
// A saved session whose playlist no longer exists in your Spotify (you deleted it there).
function playlistGone(pid) { const o = LS.get('owned_all'); return !!(o && isMine(o.user) && Array.isArray(o.ids) && !o.ids.includes(pid)); }
// Unapplied decisions in every playlist you've swiped, so nothing waiting is forgotten.
function pendingByPlaylist() {
  const out = [];
  for (const k of sessionKeys()) {
    const s = readSession(k); if (!s || !s.tracks || !isMine(s.user)) continue;
    let rem = 0, file = 0, left = 0;
    for (const t of s.tracks) {
      const d = (s.decisions || {})[t.uri];
      if (!d) left++;
      else if (d === 'remove' && !(s.applied || {})[t.uri]) rem++;
      else if (d === 'keep' && ((s.adds || {})[t.uri] || []).some(p => !(s.addsApplied || {})[t.uri + '|' + p])) file++;
    }
    out.push({ pid: s.pid, name: s.name, rem, file, left, total: s.tracks.length, fa: isInboxName(s.name), gone: playlistGone(s.pid), restored: !!s.restored });
  }
  return out;
}
function libraryIndex() {
  const meta = LS.get('track_meta') || {}, ts = tstate(), q = delQueue();
  const where = new Map();   // uri -> Set(pid)
  const add = (u, pid) => { if (!where.has(u)) where.set(u, new Set()); where.get(u).add(pid); };
  const cache = LS.get('contents_cache') || {};
  const mine = new Set(ownedList().map(p => p.id));
  for (const [pid, c] of Object.entries(cache)) if (mine.has(pid)) (c.uris || []).forEach(u => add(u, pid));
  const flags = new Map();
  for (const k of sessionKeys()) {
    const s = readSession(k); if (!s || !s.tracks || !isMine(s.user) || playlistGone(s.pid)) continue;
    for (const t of s.tracks) {
      if ((s.applied || {})[t.uri] || (s.movedOut || {})[t.uri]) continue;
      add(t.uri, s.pid);
      if (!meta[t.uri]) meta[t.uri] = [t.name, t.artist, t.art];
      if (t.unavailable || t.maybeDup) flags.set(t.uri, t.unavailable ? 'Unavailable' : 'Possible duplicate');
    }
  }
  const rows = [];
  for (const [uri, m] of Object.entries(meta)) {
    if (!uri.startsWith('spotify:track:')) continue;
    const h0 = (ts[uri] || {}).h, h = h0 && isMine(h0.u) ? h0 : null, qd = q[uri] && mineQ(q[uri]);
    if (!where.has(uri) && !h && !qd) continue;   // songs of another account on this phone stay hidden
    rows.push({ uri, name: m[0] || '', artist: m[1] || '', art: unpackImg(m[2] || ''), in: [...(where.get(uri) || [])], heard: h || null,
      queued: !!qd, flag: flags.get(uri) || '' });
  }
  return rows;
}
const ownedList = () => (owned && owned.length ? owned : isMine(LS.get('owned_user')) ? LS.get('owned') || [] : []);
const nameOf = pid => (ownedList().find(p => p.id === pid) || {}).name || 'a playlist';
function ago(ms) {
  const s = Math.round((Date.now() - ms) / 1000);
  if (s < 60) return 'just now';
  const m = Math.round(s / 60); if (m < 60) return `${m} min ago`;
  const h = Math.round(m / 60); if (h < 24) return `${h} h ago`;
  return new Date(ms).toLocaleDateString(undefined, { month: 'short', day: 'numeric' });
}
function syncState() {
  const until = coolUntil();
  if (until > Date.now()) return { cls: 'paused', text: `Spotify paused until ${new Date(until).toLocaleTimeString([], { hour: 'numeric', minute: '2-digit' })}${LS.get('rateLimitTold') === false ? ' (estimate)' : ''}` };
  if (navigator.onLine === false) return { cls: 'offline', text: 'Offline · showing what’s saved' };
  const at = LS.get('synced_at');
  return { cls: 'ok', text: at ? `Synced ${ago(at)}` : 'Not synced yet' };
}

// ---------- Home dashboard ----------
function dashHTML() {
  const pend = pendingByPlaylist().filter(p => !p.gone), last0 = LS.get('last_session'), last = last0 && isMine(last0.user) ? last0 : null;
  const pendingN = pend.reduce((a, p) => a + p.rem + p.file, 0);
  const lastP = last && pend.find(p => p.pid === last.pid);
  const fa = ownedList().find(p => isInboxName(p.name));
  const faP = fa && pend.find(p => p.pid === fa.id);
  const nQ = Object.values(delQueue()).filter(mineQ).length;
  const rows = libraryIndex(), heard = rows.filter(r => r.heard).length;
  const sync = syncState(), interN = interrupted().length;
  // One obvious next step: continue where you stopped, else Free Agents.
  let cont = '';
  if (lastP && lastP.left) cont = { pid: lastP.pid, name: lastP.name, sub: `${plural(lastP.left, 'song')} left${lastP.rem + lastP.file ? ` · ${lastP.rem + lastP.file} waiting to apply` : ''}` };
  else if (fa) cont = { pid: fa.id, name: fa.name, sub: faP ? (faP.left ? `${plural(faP.left, 'song')} left to sort` : 'All sorted · review and apply') : 'Your review inbox' };
  return `<div class="dash">
    <div class="syncline ${sync.cls}" role="status"><span class="dot" aria-hidden="true"></span>${esc(sync.text)}</div>
    ${backupNudge(heard + pendingN) ? `<button class="tipline" id="btnDashBackup">${esc(backupNudge(heard + pendingN))}</button>` : ''}
    ${interN ? `<button class="alertrow" data-tab="activity">⚠ ${plural(interN, 'change')} didn't finish. Tap to finish safely.</button>` : ''}
    ${cont ? `<button class="continue" id="btnContinue" data-id="${esc(cont.pid)}" data-name="${esc(cont.name)}">
      <span class="c-k">${lastP && lastP.left ? 'Continue' : 'Start sorting'}</span>
      <span class="c-n ellipsis">${esc(cont.name)}</span><span class="c-s">${esc(cont.sub)}</span>
      <span class="c-go" aria-hidden="true">▶</span></button>` : ''}
    <div class="stats3">
      <button class="stat" data-tab="library"><b>${heard}</b><span>of ${rows.length} heard</span>
        <i class="mini"><i style="width:${rows.length ? Math.round(heard / rows.length * 100) : 0}%"></i></i></button>
      <button class="stat" data-tab="activity"><b>${pendingN}</b><span>to apply</span></button>
      <button class="stat" data-tab="activity"><b>${nQ}</b><span>final review</span></button>
    </div></div>`;
}
// A quiet reminder when there's progress worth protecting and no backup for 30 days.
function backupNudge(work) {
  if (!work) return '';
  const bk = backupInfo(), days = bk ? Math.floor((Date.now() - bk.at) / 864e5) : null;
  if (bk && days < 30) return '';
  return bk ? `Last backup ${days} days ago. Save one so a new phone can pick up where you left off.` : 'No backup yet. Save one so a new phone can pick up where you left off.';
}
function wireDash() {
  if ($('btnDashBackup')) $('btnDashBackup').onclick = () => $('btnSettings').click();
  if ($('btnContinue')) $('btnContinue').onclick = () => openSession($('btnContinue').dataset.id, $('btnContinue').dataset.name);
  document.querySelectorAll('.dash [data-tab]').forEach(b => b.onclick = () => goTab(b.dataset.tab));
}

// ---------- tab bar ----------
function goTab(t) {
  pause();
  if (t === 'home') { S = null; loadPicker(); }
  else if (t === 'review') {
    const l0 = LS.get('last_session'), last = l0 && isMine(l0.user) ? l0 : null, fa = ownedList().find(p => isInboxName(p.name));
    const target = last && LS.get('session_' + last.pid) ? last : fa ? { pid: fa.id, name: fa.name } : null;
    if (target) openSession(target.pid, target.name); else { toast('Pick a playlist to start.'); loadPicker(); }
  }
  else if (t === 'library') openLibrary();
  else if (t === 'activity') openActivity();
}
document.querySelectorAll('#tabbar [data-tab]').forEach(b => b.onclick = () => goTab(b.dataset.tab));
const _show = show;
show = function (view) {   // keep the tab bar's selected item in sync
  _show(view);
  const tab = { picker: 'home', swipe: 'review', review: 'review', library: 'library', activity: 'activity' }[view];
  document.querySelectorAll('#tabbar [data-tab]').forEach(b => { const on = b.dataset.tab === tab; b.classList.toggle('on', on); on ? b.setAttribute('aria-current', 'page') : b.removeAttribute('aria-current'); });
};

// ---------- Library ----------
let LIB = { q: '', f: 'all', sort: 'title', rows: null, limit: 150 };
function openLibrary() {
  show('library');
  LIB.rows = libraryIndex(); LIB.limit = 150;
  renderLibrary();
}
function renderLibrary() {
  const rows = LIB.rows || [], q = normName(LIB.q);
  const faId = (ownedList().find(p => isInboxName(p.name)) || {}).id;
  const keepers = new Set(ownedList().filter(isKept).map(p => p.id));
  const F = {
    all: () => true, unheard: r => !r.heard, heard: r => !!r.heard,
    fa: r => r.in.includes(faId), home: r => r.in.some(p => keepers.has(p)), nohome: r => !r.in.some(p => keepers.has(p)) && !r.in.includes(faId),
    final: r => r.queued, flag: r => !!r.flag
  };
  const labels = [['all', 'All'], ['unheard', 'Not heard'], ['heard', 'Heard'], ['fa', 'Free Agents'], ['home', 'In a keeper'], ['final', 'Final review'], ['flag', 'Flagged']];
  const count = k => rows.filter(F[k]).length;
  $('libFilters').innerHTML = labels.filter(([k]) => k === 'all' || count(k)).map(([k, l]) => `<button class="chip ${LIB.f === k ? 'on' : ''}" data-f="${k}" aria-pressed="${LIB.f === k}">${l} <span class="n">${count(k)}</span></button>`).join('');
  $('libFilters').querySelectorAll('.chip').forEach(c => c.onclick = () => { LIB.f = c.dataset.f; LIB.limit = 150; renderLibrary(); });
  let list = rows.filter(F[LIB.f] || F.all);
  if (q) list = list.filter(r => normName(r.name + ' ' + r.artist).includes(q));
  const by = { title: (a, b) => a.name.localeCompare(b.name), artist: (a, b) => a.artist.localeCompare(b.artist) || a.name.localeCompare(b.name),
               recent: (a, b) => (b.heard?.at || 0) - (a.heard?.at || 0) };
  list.sort(by[LIB.sort] || by.title);
  $('libCount').textContent = `${plural(list.length, 'song')}${q ? ` matching “${LIB.q}”` : ''}`;
  if (!rows.length) {
    $('libList').innerHTML = `<div class="emptystate"><div class="es-art" aria-hidden="true"></div><h3>Your library builds as you go</h3>
      <p class="dim">Open a playlist once and its songs appear here for instant search, even offline.</p></div>`;
    return;
  }
  $('libList').innerHTML = list.slice(0, LIB.limit).map(r => {
    const where = r.in.map(nameOf);
    const st = r.queued ? '<span class="tag rem">Final review</span>' : r.heard ? `<span class="tag ${r.heard.d === 'keep' ? 'keep' : 'rem'}">${r.heard.d === 'keep' ? 'Kept' : 'Rejected'}</span>` : '';
    return `<button class="item lib" data-uri="${esc(r.uri)}">${r.art ? `<img src="${esc(r.art)}" alt="" loading="lazy">` : '<div class="ph"></div>'}
      <span class="meta"><span class="t ellipsis">${esc(r.name)}</span><span class="s ellipsis">${esc(r.artist)}</span>
      <span class="s ellipsis in">${where.length ? 'In ' + esc(where.join(', ')) : 'In no playlist the app has read'}${r.flag ? ` · <span class="warnc">${esc(r.flag)}</span>` : ''}</span></span>${st}</button>`;
  }).join('') + (list.length > LIB.limit ? `<button class="more" id="btnLibMore">Show more (${list.length - LIB.limit})</button>` : '')
    || '<p class="dim pad">No songs match.</p>';
  $('libList').querySelectorAll('.item.lib').forEach(el => el.onclick = () => libSong(el.dataset.uri));
  if ($('btnLibMore')) $('btnLibMore').onclick = () => { LIB.limit += 300; renderLibrary(); };
}
function libSong(uri) {
  const r = (LIB.rows || []).find(x => x.uri === uri); if (!r) return;
  const id = uri.split(':')[2];
  const h = r.heard;
  $('infoTitle').textContent = r.name;
  $('infoBody').innerHTML = `<p class="dim" style="margin:0 0 8px">${esc(r.artist)}</p>
    <h4>Playlists</h4>${r.in.length ? r.in.map(p => `<div class="has">✓ ${esc(nameOf(p))}</div>`).join('') : '<p class="tiny dim">Not in any playlist the app has read on this phone.</p>'}
    <h4>Your history</h4><p class="tiny">${h ? `${h.d === 'keep' ? 'Kept' : 'Rejected'} in ${esc(nameOf(h.pid))} · ${new Date(h.at).toLocaleDateString()}` : 'Not heard in the app yet.'}${r.queued ? '<br>Waiting in Free Agents for your final delete review.' : ''}</p>
    <p class="tiny dim">Hearing a song once doesn’t decide where else it belongs. Each playlist still gets its own choice.</p>
    <a class="btnlink" href="https://open.spotify.com/track/${esc(encodeURIComponent(id))}" target="_blank" rel="noopener">Open in Spotify ↗</a>`;
  $('infoSheet').classList.remove('hidden');
}
$('libSearch').addEventListener('input', e => { LIB.q = e.target.value; LIB.limit = 150; renderLibrary(); });
$('libSort').onchange = e => { LIB.sort = e.target.value; renderLibrary(); };
$('libSearch').addEventListener('keydown', e => { if (e.key === 'Enter') e.target.blur(); });

// ---------- Activity ----------
const STATUS_LABEL = { done: 'Done', partial: 'Partly done', stopped: 'Stopped · nothing changed' };
function storageUse() {
  let bytes = 0, damaged = [];
  try { for (let i = 0; i < localStorage.length; i++) { const k = localStorage.key(i); if (!k.startsWith('mm_')) continue; bytes += (k.length + (localStorage.getItem(k) || '').length) * 2; if (k.startsWith('mm_damaged_')) damaged.push(k); } } catch {}
  return { kb: Math.round(bytes / 1024), pct: Math.round(bytes / (5 * 1024 * 1024) * 100), damaged };
}
const KIND_LABEL = { apply: 'Apply changes', delete: 'Permanent delete', organize: 'Filing', merge: 'Merge into Free Agents', restore: 'Put back' };
function openActivity() {
  show('activity');
  const sync = syncState(), inter = interrupted(), all = pendingByPlaylist(), pend = all.filter(p => !p.gone && p.rem + p.file), gone = all.filter(p => p.gone);
  const st = storageUse();
  const j = journal().filter(x => isMine(x.user) && x.status !== 'dismissed' && x.status !== 'running').slice(-12).reverse();
  const nQ = Object.values(delQueue()).filter(mineQ).length, nDel = (LS.get('removed_log') || []).filter(x => !x.restored && isMine(x.user)).length;
  const d = diagGet();
  const topOps = Object.entries(d.todayOps).sort((a, b) => b[1] - a[1]).slice(0, 6);
  const hitRate = d.hits + d.misses ? Math.round(d.hits / (d.hits + d.misses) * 100) : null;
  const n = x => x >= 1024 ? (x / 1024).toFixed(1) + ' MB' : x + ' KB';
  let h = `<div class="syncline ${sync.cls}" role="status"><span class="dot" aria-hidden="true"></span>${esc(sync.text)}</div>`;
  // Warnings that need you stay at the top, never folded away.
  if (coolUntil() > Date.now()) h += `<div class="notecard warn" role="status">${esc(rateLimitError().message)} Swiping, Library and previews keep working.</div>`;
  if (inter.length) h += `<h3 class="sec warnc">Didn't finish</h3><p class="secnote">Stopped part-way. Nothing left a playlist without a checked copy; finishing re-reads Spotify first.</p>`
    + inter.map(x => `<div class="card2"><div class="t">${esc(KIND_LABEL[x.kind] || x.kind)}${x.name ? ' · ' + esc(x.name) : ''}</div>
      <div class="tiny dim">Started ${ago(x.at)} · last step: ${esc((x.steps || []).slice(-1)[0] || 'none recorded')}</div>
      <div class="row2"><button class="primary sm" data-finish="${esc(x.id)}">Finish safely</button><button class="sm" data-dismiss="${esc(x.id)}">Hide</button></div></div>`).join('');
  if (gone.length) h += `<h3 class="sec warnc">Needs attention</h3><p class="secnote">Deleted in Spotify, so this saved progress can't be applied. Removing it doesn't change Spotify; your listening history stays.</p>`
    + `<div class="group">` + gone.map(p => `<div class="grow static"><span class="gmain"><span class="t ellipsis">${esc(p.name)}</span>
      <span class="s">Deleted in Spotify · ${p.rem + p.file ? `${p.rem + p.file} unapplied decision${p.rem + p.file === 1 ? '' : 's'} · ` : ''}${plural(p.total, 'song')} saved</span></span>
      <button class="textbtn danger" data-forget="${esc(p.pid)}">Remove</button></div>`).join('') + `</div>`;
  h += `<h3 class="sec">Waiting to apply</h3>` + (pend.length
    ? `<div class="group">` + pend.map(p => `<button class="grow nav" data-open="${esc(p.pid)}" data-name="${esc(p.name)}"><span class="gmain"><span class="t ellipsis">${esc(p.name)}</span>
      <span class="s">${[p.file ? `${p.file} to file` : '', p.rem ? `${p.rem} to ${p.fa ? 'delete' : 'remove'}` : ''].filter(Boolean).join(' · ')}</span></span></button>`).join('') + `</div>`
      + `<p class="secnote">Saved on this phone until you review and apply.</p>`
    : `<div class="caughtup"><div class="t">You're all caught up</div><div class="s">No changes waiting to apply. Decisions stay on this phone until you review and apply them.</div></div>`);
  h += `<div class="group">
      ${nQ ? `<button class="grow nav" id="btnActFinal">Final review <span class="val">${nQ}</span></button>`
        : `<div class="grow static" id="btnActFinal" aria-disabled="true">Final review <span class="val">Nothing waiting</span></div>`}
      <button class="grow nav" id="btnActDeleted">Recently deleted${nDel ? ` <span class="val">${nDel}</span>` : ''}</button></div>`;
  const SHORT = { apply: 'Applied', delete: 'Permanent delete', organize: 'Filed', merge: 'Merge', restore: 'Put back' };
  h += `<h3 class="sec">Change history</h3>` + (j.length ? `<div class="feed">` + j.map(x => `<div class="frow"><span class="jdot ${x.status}" aria-hidden="true"></span>
      <div class="meta"><div class="t ellipsis">${esc(x.name || KIND_LABEL[x.kind] || x.kind)}</div>
      <div class="s">${esc(SHORT[x.kind] || x.kind)} · ${STATUS_LABEL[x.status] || x.status}${x.status === 'stopped' || !x.summary ? '' : ' · ' + esc(x.summary)}</div></div>
      <time class="ftime">${ago(x.end || x.at)}</time></div>`).join('') + `</div>` : '<p class="secnote">No changes made in Spotify yet.</p>');
  h += `<h3 class="sec">Spotify usage</h3>
    <div class="diag">
      <div><b>${d.today}</b><span>requests today</span></div><div><b>${d.total}</b><span>since ${new Date(d.since).toLocaleDateString()}</span></div>
      <div><b>${hitRate == null ? '–' : hitRate + '%'}</b><span>saved reads used</span></div><div><b>${d.deduped}</b><span>repeats avoided</span></div></div>
    <div class="storage ${st.pct > 70 ? 'warn' : ''}"><div class="srow"><span>Storage on this phone</span><span>${n(st.kb)} of about 5 MB</span></div>
      <i class="mini" role="progressbar" aria-valuenow="${st.pct}" aria-valuemin="0" aria-valuemax="100" aria-label="Storage used"><i style="width:${Math.min(100, Math.max(1, st.pct))}%"></i></i>
      ${st.pct > 70 ? '<div class="tiny warnc">Getting full: save a backup and remove progress for playlists you no longer use.</div>' : ''}</div>
    ${st.damaged.length ? `<div class="card2"><div class="t">Some saved data couldn't be read (${st.damaged.length})</div><div class="tiny dim">The app started those parts fresh and kept the unreadable copies. They can't be repaired here. Removing them frees space.</div><div class="row2"><button class="sm" id="btnDamagedClear">Remove unreadable copies</button></div></div>` : ''}
    <details class="tech"><summary>Technical details</summary>
      ${topOps.length ? `<p class="tiny dim">Today: ${topOps.map(([k, n]) => `${esc(k)} ×${n}`).join(' · ')}</p>` : ''}
      <p class="tiny dim">Spotify doesn't show how much of its limit is left or when it resets, so the app can't either. It counts its own requests and stops asking as soon as Spotify says no.</p>
      ${d.events.length ? `<p class="tiny">Recent limits and errors</p>${d.events.slice(-10).reverse().map(e => `<div class="tiny dim">${new Date(e.at).toLocaleString([], { month: 'short', day: 'numeric', hour: 'numeric', minute: '2-digit' })} · ${esc(e.kind)} · ${esc(e.detail)}</div>`).join('')}` : ''}
      <button id="btnDiagCopy">Copy diagnostics</button>
      <p class="tiny dim">Counts and settings only. No login, no song or playlist names.</p>
    </details>`;
  $('actBody').innerHTML = h;
  $('actBody').querySelectorAll('[data-open]').forEach(b => b.onclick = () => openSession(b.dataset.open, b.dataset.name));
  $('actBody').querySelectorAll('[data-dismiss]').forEach(b => b.onclick = () => { dismissJournal(b.dataset.dismiss); openActivity(); });
  $('actBody').querySelectorAll('[data-finish]').forEach(b => b.onclick = () => finishInterrupted(b.dataset.finish));
  $('btnActDeleted').onclick = openDeleted;
  // Final review = the songs waiting for permanent delete. With some waiting, go straight to that list on the review
  // screen (deleting still needs its own confirmation there). With none, the row only says so.
  if (nQ) $('btnActFinal').onclick = async () => {
    const fa = ownedList().find(p => isInboxName(p.name)); if (!fa) { toast('No Free Agents playlist yet.'); return; }
    await openSession(fa.id, fa.name);
    if (S && S.pid === fa.id) { openReview(); const d = document.querySelector('#rvBody [data-g=del]'); if (d) d.previousElementSibling?.previousElementSibling?.scrollIntoView({ block: 'start' }); }
  };
  $('actBody').querySelectorAll('[data-forget]').forEach(b => b.onclick = () => {
    const p = gone.find(x => x.pid === b.dataset.forget);
    if (!confirm(`Remove saved progress for "${p.name}" from this phone?\n\nThe playlist is already deleted in Spotify. Nothing in Spotify changes.`)) { pinViewport(); return; }
    pinViewport(); LS.del('session_' + p.pid); const l = LS.get('last_session'); if (l && l.pid === p.pid) LS.del('last_session'); openActivity();
  });
  if ($('btnDamagedClear')) $('btnDamagedClear').onclick = () => { if (!confirm('Remove the unreadable copies? This can\'t be undone.')) { pinViewport(); return; } pinViewport(); st.damaged.forEach(k => localStorage.removeItem(k)); openActivity(); };
  $('btnDiagCopy').onclick = async () => { await copyText(diagnosticsText()); toast('Diagnostics copied. Paste them into Claude or ChatGPT.'); };
}
// Finishing an interrupted run = opening the same place and applying again. Every apply re-reads Spotify first.
function finishInterrupted(id) {
  const x = journal().find(e => e.id === id); if (!x) return;
  dismissJournal(id);
  if ((x.kind === 'apply' || x.kind === 'delete') && x.pid) { openSession(x.pid, x.name); setTimeout(() => { if (S && S.pid === x.pid) openReview(); }, 400); toast('Check the list, then apply again. Spotify is re-read first.', 5000); }
  else if (x.kind === 'merge') orgMergeOpen();
  else orgOpenPicker();
}
// Sanitized: counts, settings, versions, states. No tokens, client ID, account ID, song or playlist names or IDs.
function diagnosticsText() {
  const d = diagGet(), pend = pendingByPlaylist();
  let bytes = 0; try { for (let i = 0; i < localStorage.length; i++) { const k = localStorage.key(i); bytes += (k.length + (localStorage.getItem(k) || '').length) * 2; } } catch {}
  const out = {
    app: 'Music Manager', version: APP_VERSION, at: new Date().toISOString(), ua: navigator.userAgent,
    standalone: !!(navigator.standalone || matchMedia('(display-mode: standalone)').matches), online: navigator.onLine,
    settings: { sound: settings.sound, autoplay: settings.autoplay, start: settings.start, goal: settings.goal },
    likedConnected: hasLiked(),
    pause: coolUntil() > Date.now() ? { kind: LS.get('rateLimitKind'), minutesLeft: Math.round((coolUntil() - Date.now()) / 60000), spotifySaidHowLong: LS.get('rateLimitTold') !== false } : null,
    strikes: Number(LS.get('rlStrikes')) || 0,
    requests: { today: d.today, todayByOperation: d.todayOps, total: d.total, totalByOperation: d.ops, since: new Date(d.since).toISOString(),
                savedReadsUsed: d.hits, freshReads: d.misses, repeatsAvoided: d.deduped, lastOk: d.lastOk ? new Date(d.lastOk).toISOString() : null },
    events: d.events.map(e => ({ at: new Date(e.at).toISOString(), kind: e.kind, detail: e.detail })),
    journal: journal().slice(-15).map(x => ({ kind: x.kind, status: x.status, at: new Date(x.at).toISOString(), steps: (x.steps || []).length })),
    interrupted: interrupted().length,
    local: { playlistsSaved: (LS.get('owned') || []).length, sessions: pend.length, undecided: pend.reduce((a, p) => a + p.left, 0),
             pending: pend.reduce((a, p) => a + p.rem + p.file, 0), finalReview: Object.keys(delQueue()).length,
             songsKnown: Object.keys(LS.get('track_meta') || {}).length, storageKB: Math.round(bytes / 1024), damaged: storageUse().damaged.length,
             gonePlaylists: pend.filter(p => p.gone).length }
  };
  return JSON.stringify(out, null, 1);
}

$('btnLibHome').onclick = () => goTab('home');
$('btnActHome').onclick = () => goTab('home');
window.addEventListener('online', () => { if (document.body.dataset.view === 'picker') loadPicker(); });
window.addEventListener('offline', () => toast('Offline. Swiping and Library still work; applying waits until you’re back.', 4000));
// Ask the browser to keep this app's storage (progress, decisions) even when space runs low. Best effort.
try { navigator.storage && navigator.storage.persist && navigator.storage.persist().catch(() => {}); } catch {}
