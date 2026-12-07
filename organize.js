// Music Manager: Organize mode.
// Loaded after app.js and reuses its helpers (api, pageAll, entryTrack, addVerified, removeAllCopies, getFreeAgentsId,
// isKept, isInboxName, owned, me, LS, $, esc, show, toast, plural).
// Plan: (1) Merge every playlist that isn't kept into Free Agents, (2) organize Free Agents into kept playlists.
// Rule everywhere: a song is only taken out of a playlist after its copy is verified somewhere else.

// Editable naming proposals, shown as hints only. Nothing is renamed from here.
const NAME_PROPOSALS = {
  'João Félix': 'Zeo Gold', 'Yaya Touré': 'Dragonzord Radio', 'Sergio Busquets': 'Galaxy Glide',
  "N'Golo Kanté": 'Saber Sprint', 'N’Golo Kanté': 'Saber Sprint', 'Ben Yedder': 'Dino Thunder',
  'Ronaldinho': 'Red Tyranno', 'Giovanni dos Santos': 'White Tiger', 'Dimitri Payet': 'Wolf Ranger',
  'Rides with Kenna': 'Pterodactyl'
};

// A name made only of emoji (plus joiners, skin tones, flags, keycaps, spaces). Plain text or digits alone don't count.
const EMOJI_ONLY = /^(?:\p{Extended_Pictographic}|\p{Emoji_Presentation}|\p{Emoji_Modifier}|[\u{1F1E6}-\u{1F1FF}]|[\u{E0020}-\u{E007F}]|‍|️|⃣|\s)+$/u;
const isEmojiOnly = n => { const s = (n || '').trim(); return !!s && EMOJI_ONLY.test(s) && /\p{Extended_Pictographic}|[\u{1F1E6}-\u{1F1FF}]/u.test(s); };

// Only GET. Any other method is refused here as a second safety net.
const orgGet = path => api('GET', path);

// ---------- reading playlists ----------

function orgEntry(e) {
  const t = entryTrack(e);
  if (!t) return { kind: 'missing', name: 'Unknown item', artist: '' };
  const artists = t.artists || [];
  const base = {
    name: t.name || 'Unknown', artist: artists.map(a => a.name).join(', '),
    artistKeys: artists.map(a => a.id || normArtist(a.name)).filter(Boolean),
    art: ((t.album?.images || []).find(i => i.width && i.width <= 320) || (t.album?.images || [])[0] || {}).url || ''
  };
  if (e.is_local || t.is_local || (t.uri || '').startsWith('spotify:local')) return { ...base, kind: 'local', uri: t.uri || null };
  if (t.type && t.type !== 'track') return { ...base, kind: 'episode', uri: t.uri || null };
  const uri = t.linked_from?.uri || t.uri;   // the URI actually stored in the playlist
  if (!uri) return { ...base, kind: 'unavailable', uri: null };
  return { ...base, kind: t.is_playable === false ? 'unavailable' : 'track', uri, alt: t.uri,
           matchKey: normTitle(t.name) + '|' + normArtist(artists[0]?.name) };
}


// pid -> { entries:[orgEntry], uris:Set, keys:Map(matchKey -> Set(uri)), artists:Map(key -> count) }
const orgIdx = new Map();
const LIKED = { id: '__liked', name: 'Liked Songs', liked: true };
async function orgIndex(pid, force) {
  if (!force && orgIdx.has(pid)) return orgIdx.get(pid);
  const raw = pid === LIKED.id ? await pageAll('/me/tracks?limit=50&market=from_token').catch(e => { if (e.status === 400) return pageAll('/me/tracks?limit=50'); throw e; })
                               : await readPlaylistItems(pid);
  const entries = raw.map(orgEntry);
  const uris = new Set(), keys = new Map(), artists = new Map();
  for (const x of entries) {
    if (x.uri) uris.add(x.uri); if (x.alt) uris.add(x.alt);
    if (x.matchKey && x.uri) { if (!keys.has(x.matchKey)) keys.set(x.matchKey, new Set()); keys.get(x.matchKey).add(x.uri); }
    for (const a of x.artistKeys) artists.set(a, (artists.get(a) || 0) + 1);
  }
  const ix = { entries, uris, keys, artists };
  orgIdx.set(pid, ix);
  return ix;
}

// ---------- state ----------
// O = { src:{id,name}, rows:[...], emojiSource, homes:[{id,name,inbox}], filter }
let O = null;
let orgPlaylists = [];   // all owned playlists with counts, for the source picker
const orgDraftKey = pid => 'org_draft_' + pid;
const orgDraft = () => LS.get(orgDraftKey(O.src.id)) || {};
const orgSaveDraft = d => LS.set(orgDraftKey(O.src.id), d);
const freeAgents = () => orgPlaylists.find(p => p.name === FREE_AGENTS_NAME) || orgPlaylists.find(p => isInboxName(p.name));
const isInbox = p => !!p && freeAgents()?.id === p.id;

async function orgLoadPlaylists() {
  me = me || await api('GET', '/me');
  const all = await pageAll('/me/playlists?limit=50');
  orgPlaylists = all.filter(p => p.owner?.id === me.id && !isTestName(p.name))
    .map(p => ({ id: p.id, name: p.name, total: (p.items || p.tracks || {}).total ?? null, public: p.public,
                 img: (p.images || [])[0]?.url || '' }));
}
const orgRow = (p, tag) => `<div class="item" data-id="${esc(p.id)}">
    ${p.img ? `<img src="${esc(p.img)}" alt="" loading="lazy">` : '<div class="ph"></div>'}
    <div class="meta"><div class="t ellipsis">${esc(p.name)}</div>
    <div class="s">${p.total != null ? plural(p.total, 'song') : ''}${NAME_PROPOSALS[p.name] ? ' · idea: ' + esc(NAME_PROPOSALS[p.name]) : ''}</div></div>
    ${tag ? `<span class="tag">${tag}</span>` : ''}</div>`;

async function orgOpenPicker() {
  show('orgsrc');
  $('orgSrcList').innerHTML = '<p class="dim pad">Loading…</p>';
  try {
    await orgLoadPlaylists();
    const fa = freeAgents();
    const kept = orgPlaylists.filter(isKept);
    const merge = orgPlaylists.filter(p => !isKept(p) && !isInbox(p));
    const toMerge = merge.filter(p => p.total !== 0);
    $('orgSrcList').innerHTML =
      (fa && fa.public ? `<p class="tiny warnline">"${esc(fa.name)}" is public. Make it private in Spotify if you'd like.</p>` : '')
      + `<h3 class="sec">Step 1 · Merge into Free Agents</h3>`
      + `<button id="btnMergeOpen" class="opt"><span class="otext"><span>${toMerge.length ? `Merge ${plural(toMerge.length, 'playlist')} into Free Agents` : 'Check the merge'}</span>
         <span class="tiny dim">Everything that isn't a kept playlist. You'll see the full plan before anything changes.</span></span></button>`
      + `<h3 class="sec">Step 2 · Organize Free Agents</h3>`
      + (fa ? orgRow(fa, 'Sort me') : `<p class="dim tiny">No Free Agents playlist yet. The merge creates a private one.</p>`)
      + `<h3 class="sec">Kept playlists</h3>` + (kept.map(p => orgRow(p)).join('') || '<p class="dim tiny">None found.</p>')
      + (merge.length ? `<h3 class="sec">Not kept (merge into Free Agents)</h3>` + merge.map(p => orgRow(p, p.total === 0 ? 'Empty' : '')).join('') : '');
    $('orgSrcList').querySelectorAll('.item').forEach(el => el.onclick = () => orgOpen(el.dataset.id));
    $('btnMergeOpen').onclick = () => orgMergeOpen();
  } catch (e) { $('orgSrcList').innerHTML = `<p class="dim pad">Couldn't load playlists: ${esc(e.message)}</p>`; }
}

async function orgOpen(pid, force) {
  const src = orgPlaylists.find(p => p.id === pid); if (!src) return;
  show('organize');
  $('orgTitle').textContent = src.name;
  $('orgSummary').innerHTML = ''; $('orgFilters').innerHTML = '';
  // Homes = kept playlists, plus Free Agents when looking at a playlist that will be merged.
  const homes = orgPlaylists.filter(p => p.id !== pid && (isKept(p) || (isInbox(p) && !isKept(src))))
    .map(p => ({ ...p, inbox: isInbox(p) }));
  const emojiOthers = orgPlaylists.filter(p => p.id !== pid && !isKept(p) && !isInbox(p));
  const toRead = [src, ...homes, ...emojiOthers];
  try {
    let i = 0;
    for (const p of toRead) {
      $('orgList').innerHTML = `<p class="dim pad">Reading ${++i} of ${toRead.length}: ${esc(p.name)}…</p>`;
      await orgIndex(p.id, force);
    }
  } catch (e) { $('orgList').innerHTML = `<p class="dim pad">Couldn't read playlists: ${esc(e.message)}</p>`; return; }

  const srcIx = orgIdx.get(pid);
  const inboxSource = isInbox(src);
  const emojiSource = !inboxSource && !isKept(src);   // a playlist that will be merged
  const seen = new Set(), rows = [];
  for (const x of srcIx.entries) {
    const key = x.uri || ('#' + rows.length);
    if (x.uri && seen.has(x.uri)) { rows.find(r => r.uri === x.uri).copies++; continue; }
    seen.add(key);
    const r = { ...x, key, copies: 1, inHomes: [], inEmoji: [], possible: [], suggest: [], flag: null };
    if (x.uri) {
      for (const h of homes) { const ix = orgIdx.get(h.id); if (ix.uris.has(x.uri) || (x.alt && ix.uris.has(x.alt))) r.inHomes.push(h.id); }
      for (const p of emojiOthers) if (orgIdx.get(p.id).uris.has(x.uri)) r.inEmoji.push(p.id);
    }
    if (x.kind === 'local') r.flag = 'Local file: Spotify can\'t copy it. Re-add it by hand if you want it.';
    else if (x.kind === 'episode') r.flag = 'Podcast episode, not a song.';
    else if (x.kind === 'missing') r.flag = 'Spotify returned no data for this item.';
    else if (x.kind === 'unavailable') r.flag = 'Unavailable in your country right now.';
    if (x.uri && !r.inHomes.length && x.matchKey) {
      for (const h of homes) {
        const other = orgIdx.get(h.id).keys.get(x.matchKey);
        if (other && [...other].some(u => u !== x.uri)) r.possible.push(h.id);
      }
      if (r.possible.length && !r.flag) r.flag = 'Possible match: a different version with the same title and artist is in ' + r.possible.map(orgName).join(', ') + '. Check before copying.';
    }
    // Suggestions: kept playlists that already hold songs by the same artist. A hint, not a verdict.
    if (x.kind === 'track') {
      r.suggest = homes.filter(h => !h.inbox && !r.inHomes.includes(h.id)).map(h => {
        const ix = orgIdx.get(h.id); let n = 0;
        for (const a of x.artistKeys) n += ix.artists.get(a) || 0;
        return { id: h.id, n };
      }).filter(s => s.n > 0).sort((a, b) => b.n - a.n).slice(0, 3);
    }
    r.status = r.flag ? 'flag' : r.inHomes.length ? 'home' : (inboxSource && x.uri && delQueue()[x.uri]) ? 'queued' : (emojiSource || inboxSource) ? 'needs' : 'only';
    rows.push(r);
  }
  O = { src, rows, emojiSource, inboxSource, homes, emojiOthers, filter: null };
  // Drop draft picks that no longer make sense (song left the source, or now already in that playlist)
  const d = orgDraft(); let changed = false;
  for (const k of Object.keys(d)) {
    const r = rows.find(r => r.key === k);
    const keep = r ? (d[k] || []).filter(pid => !r.inHomes.includes(pid) && homes.some(h => h.id === pid)) : [];
    if (keep.length !== (d[k] || []).length) changed = true;
    if (keep.length) d[k] = keep; else delete d[k];
  }
  if (changed) orgSaveDraft(d);
  O.filter = rows.some(r => r.status === 'needs') ? 'needs' : rows.some(r => r.status === 'flag') ? 'flag' : 'all';
  orgRender();
}
const orgName = pid => (orgPlaylists.find(p => p.id === pid) || {}).name || 'playlist';
const orgLabel = pid => { const n = orgName(pid); return NAME_PROPOSALS[n] ? `${n} (${NAME_PROPOSALS[n]})` : n; };

// Readiness for an emoji source: every song must already be in a kept playlist or Free Agents.
function orgReadiness() {
  const d = orgDraft(), r = O.rows;
  const home = r.filter(x => x.status === 'home').length;
  const flagged = r.filter(x => x.status === 'flag').length;
  const needs = r.filter(x => x.status === 'needs');
  const planned = needs.filter(x => (d[x.key] || []).length).length;
  return { total: r.length, home, flagged, needs: needs.length, planned, ready: r.length > 0 && home === r.length };
}

function orgRender() {
  const d = orgDraft(), rd = orgReadiness();
  const st = O.inboxSource
    ? (rd.total === 0 ? '<b class="ok">Free Agents is empty.</b>'
      : `Pick playlists for a song and Apply: it's copied there, checked, then taken out of Free Agents.${rd.home ? ` <b>${plural(rd.home, 'song')} already in a kept playlist</b> will also leave Free Agents on Apply.` : ''}${rd.planned ? ` ${rd.planned} picked, not applied yet.` : ''}`)
    : O.emojiSource
    ? (rd.total === 0 ? '<b>Empty.</b> Nothing to move. You can delete it in Spotify.'
      : `This playlist isn't kept. <b>Step 1 (Merge)</b> sends its ${rd.needs} unfiled songs to Free Agents and takes out the ${rd.home} already filed.`)
    : 'This is a kept playlist. See where its songs also live and copy them to more playlists.';
  $('orgSummary').innerHTML = `<div class="sumcard">
      <div class="tiny dim">${plural(rd.total, 'song')} · ${rd.home} already filed${O.emojiSource ? ` · ${rd.needs} need a home` : O.inboxSource ? ` · ${rd.needs} true free agent${rd.needs === 1 ? '' : 's'}` : ''} · ${rd.flagged} flagged</div>
      <div>${st}</div></div>`;
  const n = s => O.rows.filter(r => s === 'all' || r.status === s).length;
  const tabs = [['needs', O.inboxSource ? 'Free agents' : 'Needs input'], ['queued', 'Waiting to delete'], ['flag', 'Flagged'], ['home', O.inboxSource ? 'Already filed' : 'Filed'], ['only', 'Only here'], ['all', 'All']]
    .filter(([k]) => k === 'all' || n(k));
  $('orgFilters').innerHTML = tabs.map(([k, l]) => `<button class="chip ${O.filter === k ? 'on' : ''}" data-f="${k}">${l} ${n(k)}</button>`).join('');
  $('orgFilters').querySelectorAll('.chip').forEach(c => c.onclick = () => { O.filter = c.dataset.f; orgRender(); });
  const list = O.rows.filter(r => O.filter === 'all' || r.status === O.filter);
  $('orgList').innerHTML = list.map(r => {
    const picks = d[r.key] || [];
    const line = r.status === 'home' ? `<div class="s ellipsis">✓ In ${r.inHomes.map(p => esc(orgName(p))).join(', ')}${O.inboxSource ? ' · leaves Free Agents on Apply' : ''}</div>`
      : r.status === 'flag' ? `<div class="s warnc ellipsis">⚠ ${esc(r.flag)}</div>`
      : r.status === 'queued' ? `<div class="s warnc ellipsis">Rejected in ${esc(delQueue()[r.uri]?.fromName || 'a keeper')} · in final delete review</div>`
      : r.status === 'needs' && O.inboxSource ? `<div class="s ellipsis">Free agent: in no playlist yet</div>`
      : r.status === 'needs' ? `<div class="s warnc ellipsis">No home yet${r.inEmoji.length ? ' (also in ' + r.inEmoji.map(p => esc(orgName(p))).join(' ') + ')' : ''}</div>`
      : `<div class="s ellipsis">Only in this playlist</div>`;
    const pick = picks.length ? `<div class="to ellipsis">Draft: + ${picks.map(p => esc(orgName(p))).join(', ')}</div>`
      : (r.status === 'needs' || r.status === 'queued') && r.kind === 'track'
        ? (r.suggest.length ? `<div class="osug ellipsis">Might fit: ${r.suggest.map(x => `${esc(orgName(x.id))} (${x.n} by artist)`).join(', ')}</div>`
                            : `<div class="osug none ellipsis">No suggestion: no keeper has this artist yet</div>`) : '';
    return `<div class="item" data-key="${esc(r.key)}">
      ${r.art ? `<img src="${esc(r.art)}" alt="" loading="lazy">` : '<div class="ph"></div>'}
      <div class="meta"><div class="t ellipsis">${esc(r.name)}</div><div class="s ellipsis">${esc(r.artist)}</div>${line}${pick}</div>
      <span class="chev">›</span></div>`;
  }).join('') || '<p class="dim pad">Nothing here.</p>';
  $('orgList').querySelectorAll('.item').forEach(el => el.onclick = () => orgSheet(el.dataset.key));
  const total = Object.values(d).reduce((a, v) => a + v.length, 0);
  const extra = O.inboxSource ? orgFiledInFA().length : 0;
  $('btnOrgBatch').textContent = total + extra ? `Preview batch (${total + extra})` : 'Preview batch';
  $('btnOrgClear').disabled = !total;
}

// ---------- per-song destination picker (bottom sheet, thumb-reachable) ----------
function orgSheet(key) {
  const r = O.rows.find(x => x.key === key); if (!r) return;
  const d = orgDraft(); let picks = new Set(d[key] || []);
  const canPick = r.kind === 'track';
  const fa = O.homes.find(h => h.inbox);
  const sugIds = r.suggest.map(s => s.id);
  const others = O.homes.filter(h => !h.inbox && !r.inHomes.includes(h.id) && !sugIds.includes(h.id));
  const opt = (pid, sub) => `<button class="opt ${picks.has(pid) ? 'on' : ''}" data-id="${esc(pid)}"><span class="box"></span>
      <span class="otext"><span class="ellipsis">${esc(orgName(pid))}</span>${sub ? `<span class="tiny dim ellipsis">${sub}</span>` : ''}</span></button>`;
  const prop = pid => NAME_PROPOSALS[orgName(pid)] ? 'idea: ' + esc(NAME_PROPOSALS[orgName(pid)]) : '';
  let html = `<div class="shead">${r.art ? `<img src="${esc(r.art)}" alt="">` : ''}<div class="meta">
      <div class="t">${esc(r.name)}</div><div class="s dim">${esc(r.artist)}</div></div></div>`;
  if (r.flag) html += `<p class="tiny warnc">⚠ ${esc(r.flag)}</p>`;
  if (r.copies > 1) html += `<p class="tiny dim">In this playlist ${r.copies}×.</p>`;
  if (r.inHomes.length) html += `<h4>Already in</h4>` + r.inHomes.map(p => `<div class="has tiny">✓ ${esc(orgLabel(p))}</div>`).join('');
  if (canPick) {
    if (r.suggest.length) html += `<h4>Might fit</h4><p class="tiny dim">Based only on other songs by the same artist already there.</p>`
      + r.suggest.map(s => opt(s.id, `${plural(s.n, 'song')} by this artist${prop(s.id) ? ' · ' + prop(s.id) : ''}`)).join('');
    html += `<h4>${r.suggest.length ? 'Other playlists' : 'Playlists'}</h4>` + others.map(h => opt(h.id, prop(h.id))).join('');
  } else html += `<p class="tiny dim">This item can't be copied with the Spotify API, so there are no destinations to pick.</p>`;
  $('orgSheetBody').innerHTML = html;
  $('orgSheetBody').querySelectorAll('.opt').forEach(b => b.onclick = () => {
    picks.has(b.dataset.id) ? picks.delete(b.dataset.id) : picks.add(b.dataset.id);
    b.classList.toggle('on', picks.has(b.dataset.id));
  });
  $('btnOrgSheetDone').onclick = () => {
    const dd = orgDraft(); if (picks.size) dd[key] = [...picks]; else delete dd[key];
    orgSaveDraft(dd); $('orgSheet').classList.add('hidden'); orgRender();
  };
  $('orgSheet').classList.remove('hidden');
  $('orgSheetBody').scrollTop = 0;
}

// ---------- batch preview (no Apply in this version) ----------
function orgBatch() {
  const d = orgDraft(), by = new Map();
  for (const [k, pids] of Object.entries(d)) for (const pid of pids) {
    const r = O.rows.find(x => x.key === k); if (!r) continue;
    if (!by.has(pid)) by.set(pid, []); by.get(pid).push(r);
  }
  const sec = [...by].map(([pid, rs]) => `<h4>+ ${esc(orgLabel(pid))} (${rs.length})</h4>`
    + rs.map(r => `<div class="tiny">${esc(r.name)} <span class="dim">· ${esc(r.artist)}</span></div>`).join('')).join('');
  $('orgBatchBody').innerHTML = (sec || '<p class="dim">No songs picked yet.</p>')
    + (O.inboxSource ? `<p class="tiny dim">Each song is copied, checked, then taken out of Free Agents.${orgFiledInFA().length ? ` ${plural(orgFiledInFA().length, 'song')} already in a kept playlist also leave Free Agents.` : ''}</p>`
                     : `<p class="tiny dim">Copies only: nothing is removed from "${esc(O.src.name)}".</p>`)
    ;
  const can = sec || (O.inboxSource && orgFiledInFA().length);
  $('btnOrgApply').classList.toggle('hidden', !can);
  $('btnOrgApply').textContent = 'Apply';
  if (!sec && can) $('orgBatchBody').innerHTML = `<p>${plural(orgFiledInFA().length, 'song')} in Free Agents ${orgFiledInFA().length === 1 ? 'is' : 'are'} already in a kept playlist and will be taken out of Free Agents.</p>`;
  $('orgBatch').classList.remove('hidden');
}
function orgClear() {
  const ok = confirm('Clear your draft picks for this playlist? Spotify is not affected.'); pinViewport();
  if (!ok) return; LS.del(orgDraftKey(O.src.id)); orgRender(); toast('Draft cleared. Nothing in Spotify changed.');
}

// ---------- apply: copy drafted songs into playlists ----------
const SWIPE_APPLY_BTNS = [$('btnApplyDone').onclick, $('btnApplyRetry').onclick]; // app.js wired these first
const orgPendingCount = () => Object.values(orgDraft()).reduce((a, v) => a + v.length, 0);
// Songs in Free Agents that already sit in a kept playlist: not free agents, they leave on Apply.
const orgFiledInFA = () => O && O.inboxSource ? O.rows.filter(r => r.status === 'home' && r.uri) : [];
function orgApplyConfirm() {
  const d = orgDraft(), dests = new Set(Object.values(d).flat()), n = orgPendingCount(), filed = orgFiledInFA().length;
  if (!n && !filed) return;
  const songs = Object.keys(d).length;
  const msg = O.inboxSource
    ? `${songs ? `Copy ${plural(songs, 'song')} into ${plural(dests.size, 'playlist')}, check them, then take them out of Free Agents.` : ''}${filed ? `${songs ? '\n\n' : ''}Take ${plural(filed, 'song')} that are already in a kept playlist out of Free Agents.` : ''}`
    : `Copy ${plural(n, 'song')} into ${plural(dests.size, 'playlist')}?\n\nNothing is removed from "${O.src.name}".`;
  const ok = confirm(msg);
  pinViewport();
  if (ok) orgApply();
}
async function orgApply() {
  const src = O.src, d = orgDraft(), byTarget = new Map();
  for (const [key, pids] of Object.entries(d)) {
    const r = O.rows.find(x => x.key === key);
    if (!r || r.kind !== 'track' || !r.uri) continue;
    for (const pid of pids) { if (!byTarget.has(pid)) byTarget.set(pid, []); byTarget.get(pid).push(r.uri); }
  }
  $('orgBatch').classList.add('hidden');
  // The apply screen is shared with the swipe flow: point its buttons here, give them back on Done.
  $('btnApplyDone').onclick = () => { $('btnApplyDone').onclick = SWIPE_APPLY_BTNS[0]; $('btnApplyRetry').onclick = SWIPE_APPLY_BTNS[1]; orgOpen(src.id); };
  if (cannotStart(orgApply)) return;
  journalBegin('organize', 'Filing from ' + src.name, { pid: src.id, name: src.name });
  show('apply');
  $('apLog').innerHTML = ''; $('apIcon').className = 'logo spin'; $('apIcon').textContent = '↻';
  $('apTitle').textContent = 'Applying…'; $('apMsg').textContent = 'Keep the app open until this finishes.';
  $('btnApplyDone').classList.add('hidden'); $('btnApplyRetry').classList.add('hidden');
  $('btnApplyRetry').onclick = orgApply;
  let ok = 0, fail = 0, out = 0, outFail = 0;
  const picked = Object.keys(d);
  for (const [pid, uris] of byTarget) {
    try {
      const r = await addVerified(pid, uris);   // re-reads the playlist, adds only missing songs, re-reads to verify
      const dd = orgDraft();
      for (const u of uris) {
        if (r.verified.has(u)) { ok++; markPlaced(u, pid); if (dd[u]) { dd[u] = dd[u].filter(x => x !== pid); if (!dd[u].length) delete dd[u]; } }
        else fail++;
      }
      orgSaveDraft(dd);
      orgIdx.delete(pid);
      const missing = uris.length - uris.filter(u => r.verified.has(u)).length;
      apLog(`"${orgName(pid)}": copied ${r.added}${r.already ? `, ${r.already} already there` : ''}${missing ? `, ${missing} NOT confirmed` : ''}.`);
    } catch (e) { fail += uris.length; apLog(`"${orgName(pid)}": failed (${e.message}). Nothing was copied there that I could confirm.`); }
  }
  // Free Agents: a song leaves only when ALL its picked copies are verified (it's no longer in the draft),
  // or when it was already in a kept playlist.
  if (O.inboxSource) {
    const dd = orgDraft();
    const leaving = [...new Set([...picked.filter(k => !dd[k]), ...orgFiledInFA().map(r => r.uri)])];
    if (leaving.length) {
      try {
        const g = await removeAllCopies(src.id, leaving);
        out = leaving.filter(u => g.gone.has(u)).length; outFail = leaving.length - out;
        leaving.filter(u => g.gone.has(u)).forEach(u => setQueued(u, null));
        orgIdx.delete(src.id);
        apLog(`Free Agents: took out ${out}${outFail ? `, ${outFail} NOT confirmed` : ''}.`);
      } catch (e) { outFail = leaving.length; apLog(`Free Agents: couldn't take songs out (${e.message}). Their copies are safe.`); }
    }
  }
  journalEnd(jStatus(fail || outFail), fail || outFail ? `${fail + outFail} not done` : `${ok} copied`);
  if (fail || outFail) {
    $('apIcon').className = 'logo bad'; $('apIcon').textContent = '!';
    $('apTitle').textContent = `${fail + outFail} change${fail + outFail === 1 ? '' : 's'} didn't go through`;
    $('apMsg').textContent = `${ok} copies confirmed. Unconfirmed songs stay in your draft and in Free Agents. Trying again is safe: nothing is doubled.`;
    $('btnApplyRetry').classList.remove('hidden');
  } else {
    $('apIcon').className = 'logo ok'; $('apIcon').textContent = '✓';
    $('apTitle').textContent = [ok ? `Copied ${plural(ok, 'song')}` : '', out ? `${out} out of Free Agents` : ''].filter(Boolean).join(' · ') || 'Done';
    $('apMsg').textContent = O.inboxSource ? 'Every copy was checked before anything left Free Agents.' : 'Every copy was checked in Spotify afterward. Nothing was removed.';
  }
  $('btnApplyDone').classList.remove('hidden');
}

// ---------- Step 1: merge every non-kept playlist into Free Agents ----------
// Songs already in a kept playlist are not free agents: they are just taken out of the old playlist (and out of Free Agents).
// Everything else is copied into Free Agents, verified, then taken out of the old playlist. Playlists are never deleted.
let M = null;
async function orgMergeRead(force) {
  if (!orgPlaylists.length) await orgLoadPlaylists();
  const fa = freeAgents();
  const list = orgPlaylists.slice();
  let i = 0;
  if (hasLiked()) list.push(LIKED);
  for (const p of list) { $('mgList').innerHTML = `<p class="dim pad">Reading ${++i} of ${list.length}: ${esc(p.name)}…</p>`; await orgIndex(p.id, force); }
  M = { fa };
}
function orgMergePlan() {
  const fa = freeAgents();
  const kept = orgPlaylists.filter(isKept), sources = orgPlaylists.filter(p => !isKept(p) && !isInbox(p));
  if (hasLiked() && orgIdx.has(LIKED.id) && !isKept(LIKED)) sources.push(LIKED);   // copy only: hearts are never removed by a merge
  const keptUris = new Set(); kept.forEach(p => orgIdx.get(p.id).uris.forEach(u => keptUris.add(u)));
  const faIx = fa ? orgIdx.get(fa.id) : null;
  const toFA = new Set(), per = [];
  let filed = 0, already = 0, stays = 0;
  for (const p of sources) {
    const c = { p, toFA: 0, filed: 0, already: 0, stays: 0 }, seen = new Set();
    for (const x of orgIdx.get(p.id).entries) {
      if (!x.uri || x.kind === 'local' || x.kind === 'episode') { c.stays++; continue; }
      if (seen.has(x.uri)) continue; seen.add(x.uri);
      if (keptUris.has(x.uri) || (x.alt && keptUris.has(x.alt))) c.filed++;
      else if (faIx && faIx.uris.has(x.uri)) c.already++;
      else { c.toFA++; toFA.add(x.uri); }
    }
    filed += c.filed; already += c.already; stays += c.stays; per.push(c);
  }
  const faOut = faIx ? [...new Set(faIx.entries.filter(x => x.uri && (keptUris.has(x.uri) || (x.alt && keptUris.has(x.alt)))).map(x => x.uri))] : [];
  return { fa, kept, sources, per, toFA: [...toFA], filed, already, stays, faOut };
}
function orgMergeRender() {
  const P = orgMergePlan();
  const active = P.per.filter(c => !c.p.liked && c.toFA + c.filed + c.already + c.stays > 0);
  const row = (p, sub, btn) => `<div class="item mg"><div class="meta"><div class="t ellipsis">${esc(p.name)}</div><div class="s">${sub}</div></div>
      <button class="pill" data-toggle="${esc(p.id)}">${btn}</button></div>`;
  const confirmed = !!LS.get('kept_confirmed');
  const bk = backupInfo(), fresh = bk && Date.now() - bk.at < 6 * 3600e3;
  $('mgList').innerHTML = (fresh ? `<p class="tiny ok">✓ Backup saved ${bk.at.toLocaleTimeString([], { hour: 'numeric', minute: '2-digit' })} (${plural(bk.songs, 'song')}).</p>`
      : `<div class="sumcard"><div><b>Save a backup first</b> (recommended)</div><div class="tiny dim">A file with every playlist and song, so anything can be rebuilt.</div>
         <button id="btnMergeBackup">Save a backup</button></div>`)
    + (confirmed ? '' : `<div class="sumcard keepers">
      <div><b>First, pick your keepers.</b></div>
      <div class="tiny">Keepers are the playlists you want to keep as they are. Everything else gets merged into Free Agents.
      Use <b>Keep instead</b> / <b>Merge instead</b> below, then tap <b>Confirm keepers</b>.</div></div>`)
    + `<div class="sumcard">
      <div><b>${plural(P.toFA.length, 'song')}</b> copied into Free Agents${P.fa ? '' : ' (a new private playlist)'}.</div>
      <div class="tiny dim">${P.filed} already in a kept playlist: they just leave the old playlists.${P.already ? ` ${P.already} already in Free Agents.` : ''}${P.faOut.length ? ` ${plural(P.faOut.length, 'song')} in Free Agents ${P.faOut.length === 1 ? 'is' : 'are'} already in a kept playlist and will leave Free Agents.` : ''}${P.stays ? ` ${P.stays} local file${P.stays === 1 ? '' : 's'}/episode${P.stays === 1 ? '' : 's'} can't be copied and will stay where ${P.stays === 1 ? 'it is' : 'they are'}.` : ''}</div>
      <div class="tiny dim">Then ${plural(active.length, 'playlist')} below will be empty. Delete them in Spotify when you're ready.</div></div>`
    + `<h3 class="sec">Merge into Free Agents (${P.sources.length})</h3>`
    + (P.per.map(c => c.p.liked
        ? row(c.p, `${c.toFA} to Free Agents · copies only, hearts stay`, 'Skip')
        : row(c.p, c.toFA + c.filed + c.already + c.stays === 0 ? 'Empty' : `${c.toFA} to Free Agents · ${c.filed + c.already} already filed${c.stays ? ` · ${c.stays} stay` : ''}`, 'Keep instead')).join('') || '<p class="dim tiny">Nothing to merge.</p>')
    + (hasLiked() ? (isKept(LIKED) ? row(LIKED, 'Skipped: liked songs are not copied', 'Include') : '')
                  : '<p class="tiny warnc">Liked Songs isn\'t connected, so liked songs that are in no playlist aren\'t included. Connect it from the home screen.</p>')
    + `<h3 class="sec">Kept, not touched (${P.kept.length})</h3>`
    + P.kept.map(p => row(p, plural(orgIdx.get(p.id).entries.length, 'song'), 'Merge instead')).join('');
  if ($('btnMergeBackup')) wireBackupButton($('btnMergeBackup'));
  $('mgList').querySelectorAll('[data-toggle]').forEach(b => b.onclick = () => {
    const p = b.dataset.toggle === LIKED.id ? LIKED : orgPlaylists.find(x => x.id === b.dataset.toggle); const o = LS.get('kept_override') || {};
    o[p.id] = !isKept(p); LS.set('kept_override', o); orgMergeRender();
  });
  const work = P.toFA.length + P.faOut.length + P.per.reduce((a, c) => a + (c.p.liked ? 0 : c.filed + c.already), 0);
  if (!P.kept.length) { $('btnMergeGo').disabled = true; $('btnMergeGo').textContent = 'Pick at least one keeper'; return; }
  if (!confirmed) { $('btnMergeGo').disabled = false; $('btnMergeGo').textContent = `Confirm ${plural(P.kept.length, 'keeper')}`; return; }
  $('btnMergeGo').disabled = !work;
  $('btnMergeGo').textContent = work ? 'Merge into Free Agents' : 'Nothing to merge';
}
async function orgMergeOpen() {
  show('merge'); $('btnMergeGo').disabled = true;
  try { await orgMergeRead(true); orgMergeRender(); }
  catch (e) { $('mgList').innerHTML = `<p class="dim pad">Couldn't read playlists: ${esc(e.message)}</p>`; }
}
function orgMergeConfirm() {
  const P = orgMergePlan();
  if (!P.kept.length) return;
  if (!LS.get('kept_confirmed')) {   // first tap only confirms the keeper list; merging is a separate tap
    LS.set('kept_confirmed', true); orgMergeRender(); $('mgList').scrollTop = 0;
    toast('Keepers saved. Check the plan, then tap Merge.'); return;
  }
  const names = P.per.filter(c => !c.p.liked && c.toFA + c.filed + c.already).map(c => c.p.name);
  const ok = confirm(`Copy ${plural(P.toFA.length, 'song')} into Free Agents, check them, then empty these playlists:\n\n${names.join(', ')}\n\n`
    + `Songs already in your kept playlists aren't copied, just taken out.${P.faOut.length ? ` ${plural(P.faOut.length, 'song')} also leave Free Agents.` : ''} No playlist is deleted.`);
  pinViewport();
  if (ok) orgMergeRun();
}
async function orgMergeRun() {
  $('btnApplyDone').onclick = () => { $('btnApplyDone').onclick = SWIPE_APPLY_BTNS[0]; $('btnApplyRetry').onclick = SWIPE_APPLY_BTNS[1]; orgIdx.clear(); orgOpenPicker(); };
  if (cannotStart(orgMergeRun)) return;
  journalBegin('merge', 'Merge into Free Agents', {});
  show('apply');
  $('apLog').innerHTML = ''; $('apIcon').className = 'logo spin'; $('apIcon').textContent = '↻';
  $('apTitle').textContent = 'Merging into Free Agents…'; $('apMsg').textContent = 'Keep the app open until this finishes.';
  $('btnApplyDone').classList.add('hidden'); $('btnApplyRetry').classList.add('hidden');
  $('btnApplyRetry').onclick = orgMergeRun;
  $('btnApplyDone').onclick = () => { $('btnApplyDone').onclick = SWIPE_APPLY_BTNS[0]; $('btnApplyRetry').onclick = SWIPE_APPLY_BTNS[1]; orgIdx.clear(); orgOpenPicker(); };
  let bad = 0, copied = 0, emptied = 0, outFA = 0;
  try {
    apLog('Reading your playlists fresh…');
    await orgLoadPlaylists();
    for (const p of orgPlaylists) await orgIndex(p.id, true);
    if (hasLiked()) await orgIndex(LIKED.id, true);
    const P = orgMergePlan();
    const faId = P.fa ? P.fa.id : await getFreeAgentsId();
    // 1. Copy into Free Agents, verified
    let faNow;
    if (P.toFA.length) {
      const r = await addVerified(faId, P.toFA);
      copied = r.verified.size; bad += P.toFA.length - copied;
      apLog(`Free Agents: added ${r.added}${r.already ? `, ${r.already} already there` : ''}. Verified ${copied} of ${P.toFA.length}.`);
    }
    faNow = await loadContents(faId, true);
    // 2. Fresh look at kept playlists, so removals rely on what Spotify has right now
    const keptNow = new Set();
    for (const p of P.kept) (await loadContents(p.id, 'fresh')).forEach(u => keptNow.add(u));
    // 3. Empty each merged playlist, but only songs verified in Free Agents or a kept playlist
    for (const c of P.per) {
      if (c.p.liked) { apLog(`Liked Songs: copied into Free Agents; no hearts removed.`); continue; }
      const uris = [...new Set(orgIdx.get(c.p.id).entries.filter(x => x.uri && x.kind !== 'local' && x.kind !== 'episode').map(x => x.uri))];
      const safe = uris.filter(u => faNow.has(u) || keptNow.has(u));
      const unsafe = uris.length - safe.length;
      if (!safe.length) { if (unsafe) { bad += unsafe; apLog(`"${c.p.name}": ${unsafe} not verified anywhere, left in place.`); } continue; }
      try {
        const g = await removeAllCopies(c.p.id, safe);
        const n = safe.filter(u => g.gone.has(u)).length; emptied += n; bad += safe.length - n + unsafe;
        apLog(`"${c.p.name}": took out ${n}${safe.length - n ? `, ${safe.length - n} still there` : ''}${unsafe ? `, ${unsafe} left (not verified)` : ''}${c.stays ? `, ${c.stays} local/episode stay` : ''}.`);
      } catch (e) { bad += safe.length; apLog(`"${c.p.name}": failed (${e.message}). Left as is.`); }
    }
    // 4. Songs in Free Agents that already live in a kept playlist leave Free Agents
    const faOut = [...faNow].filter(u => keptNow.has(u));
    if (faOut.length) {
      const g = await removeAllCopies(faId, faOut);
      outFA = faOut.filter(u => g.gone.has(u)).length; bad += faOut.length - outFA;
      apLog(`Free Agents: took out ${outFA} already in kept playlists.`);
    }
    journalEnd(jStatus(bad), bad ? `${bad} not done` : `${copied} in Free Agents`);
    if (bad) {
      $('apIcon').className = 'logo bad'; $('apIcon').textContent = '!';
      $('apTitle').textContent = `${bad} change${bad === 1 ? '' : 's'} didn't go through`;
      $('apMsg').textContent = 'Nothing was taken out of a playlist without a verified copy. Trying again is safe.';
      $('btnApplyRetry').classList.remove('hidden');
    } else {
      $('apIcon').className = 'logo ok'; $('apIcon').textContent = '✓';
      $('apTitle').textContent = `Merged: ${plural(copied, 'song')} in Free Agents`;
      $('apMsg').textContent = `${emptied} taken out of old playlists${outFA ? `, ${outFA} out of Free Agents` : ''}. Next: organize Free Agents.`;
    }
  } catch (e) {
    journalEnd(jStatus(1), e.message);
    $('apIcon').className = 'logo bad'; $('apIcon').textContent = '!';
    $('apTitle').textContent = 'Stopped';
    $('apMsg').textContent = `${e.message} Nothing is taken out without a verified copy. Try again to resume.`;
    $('btnApplyRetry').classList.remove('hidden');
  }
  $('btnApplyDone').classList.remove('hidden');
}

// ---------- wiring ----------
$('btnMergeBack').onclick = () => orgOpenPicker();
$('btnMergeGo').onclick = orgMergeConfirm;
$('btnOrganize').onclick = orgOpenPicker;
$('btnOrgSrcBack').onclick = () => loadPicker();
$('btnOrgBack').onclick = () => { O = null; orgOpenPicker(); };
$('btnOrgRefresh').onclick = () => O && orgOpen(O.src.id, true);
$('btnOrgBatch').onclick = orgBatch;
$('btnOrgClear').onclick = orgClear;
$('btnOrgApply').onclick = orgApplyConfirm;
$('btnOrgBatchClose').onclick = () => $('orgBatch').classList.add('hidden');
$('orgSheet').onclick = e => { if (e.target.id === 'orgSheet') $('orgSheet').classList.add('hidden'); };
$('orgBatch').onclick = e => { if (e.target.id === 'orgBatch') $('orgBatch').classList.add('hidden'); };
$('btnOrgSheetCancel').onclick = () => $('orgSheet').classList.add('hidden');
