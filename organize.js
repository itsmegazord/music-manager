// Music Manager: Organize mode.
// Loaded after app.js and reuses its helpers (api, pageAll, entryTrack, addVerified, owned, me, LS, $, esc, show, toast, plural).
// Browsing and picking only read from Spotify; picks are a local draft on this device.
// The only write is orgApply: it COPIES drafted songs into playlists (via addVerified) after you confirm. It never removes or deletes.

const FREE_AGENTS_NAME = 'Free Agents';
const ORG_FIRST_SOURCE = '🥸';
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
const normTitle = s => (s || '').toLowerCase()
  .replace(/\s*[\(\[][^\)\]]*[\)\]]/g, '')          // (feat. X), [Remastered]
  .replace(/\s+-\s+.*$/, '')                          // " - 2011 Remaster", " - Live"
  .replace(/[^\p{L}\p{N}]+/gu, '');
const normArtist = s => (s || '').toLowerCase().replace(/[^\p{L}\p{N}]+/gu, '');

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

async function orgReadPlaylist(pid) {
  try { return await pageAll(`/playlists/${pid}/items?limit=50&market=from_token`); }
  catch (e) { if (e.status === 400) return pageAll(`/playlists/${pid}/items?limit=50`); throw e; }
}

// pid -> { entries:[orgEntry], uris:Set, keys:Map(matchKey -> Set(uri)), artists:Map(key -> count) }
const orgIdx = new Map();
async function orgIndex(pid, force) {
  if (!force && orgIdx.has(pid)) return orgIdx.get(pid);
  const entries = (await orgReadPlaylist(pid)).map(orgEntry);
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
// Matches "Free Agents" plus anything after it ("Free Agents (Unassigned)", emoji in front, any capitalization).
const isInboxName = n => /^[^\p{L}\p{N}]*free\s*agents\b/iu.test((n || '').trim());
const freeAgents = () => orgPlaylists.find(p => p.name === FREE_AGENTS_NAME) || orgPlaylists.find(p => isInboxName(p.name));
const isInbox = p => !!p && freeAgents()?.id === p.id;

async function orgOpenPicker() {
  show('orgsrc');
  $('orgSrcList').innerHTML = '<p class="dim pad">Loading…</p>';
  try {
    me = me || await api('GET', '/me');
    const all = await pageAll('/me/playlists?limit=50');
    orgPlaylists = all.filter(p => p.owner?.id === me.id && p.name !== HOLDING_NAME && !isTestName(p.name))
      .map(p => ({ id: p.id, name: p.name, total: (p.items || p.tracks || {}).total ?? null, public: p.public,
                   img: (p.images || [])[0]?.url || '' }));
    const emoji = orgPlaylists.filter(p => isEmojiOnly(p.name))
      .sort((a, b) => (b.name === ORG_FIRST_SOURCE) - (a.name === ORG_FIRST_SOURCE));
    const emojiFull = emoji.filter(p => p.total !== 0), emojiEmpty = emoji.filter(p => p.total === 0);
    const others = orgPlaylists.filter(p => !isEmojiOnly(p.name) && !isInbox(p));
    const row = p => `<div class="item" data-id="${esc(p.id)}">
        ${p.img ? `<img src="${esc(p.img)}" alt="" loading="lazy">` : '<div class="ph"></div>'}
        <div class="meta"><div class="t ellipsis">${esc(p.name)}</div>
        <div class="s">${p.total != null ? plural(p.total, 'song') : ''}${NAME_PROPOSALS[p.name] ? ' · idea: ' + esc(NAME_PROPOSALS[p.name]) : ''}${isInbox(p) ? ' · review inbox' : ''}</div></div>
        ${p.name === ORG_FIRST_SOURCE ? '<span class="tag">Start here</span>' : ''}${isInbox(p) ? '<span class="tag">Sort me</span>' : ''}</div>`;
    const fa = freeAgents();
    $('orgSrcList').innerHTML =
      `<p class="dim tiny">Nothing in Spotify changes until you tap Apply and confirm. Organize only copies songs; it never removes them.</p>`
      + (fa ? (fa.public ? `<p class="tiny warnline">"${esc(fa.name)}" is public. The review inbox is meant to be private.</p>` : '')
            : `<p class="tiny warnline">No playlist named "${FREE_AGENTS_NAME}" was found, so there is no review inbox yet.</p>`)
      + (fa ? `<h3 class="sec">Review inbox</h3>` + row(fa) : '')
      + `<h3 class="sec">Emoji playlists (can be retired)</h3>` + (emojiFull.map(row).join('') || '<p class="dim tiny">None found.</p>')
      + (emojiEmpty.length ? `<h3 class="sec">Empty emoji playlists</h3><p class="dim tiny">Nothing to move. Delete them in Spotify whenever you like.</p>` + emojiEmpty.map(row).join('') : '')
      + `<h3 class="sec">Kept playlists</h3>` + others.map(row).join('');
    $('orgSrcList').querySelectorAll('.item').forEach(el => el.onclick = () => orgOpen(el.dataset.id));
  } catch (e) { $('orgSrcList').innerHTML = `<p class="dim pad">Couldn't load playlists: ${esc(e.message)}</p>`; }
}

async function orgOpen(pid, force) {
  const src = orgPlaylists.find(p => p.id === pid); if (!src) return;
  show('organize');
  $('orgTitle').textContent = src.name;
  $('orgSummary').innerHTML = ''; $('orgFilters').innerHTML = '';
  const homes = orgPlaylists.filter(p => p.id !== pid && (!isEmojiOnly(p.name)))
    .map(p => ({ ...p, inbox: isInbox(p) }));
  const emojiOthers = orgPlaylists.filter(p => p.id !== pid && isEmojiOnly(p.name));
  const toRead = [src, ...homes, ...emojiOthers];
  try {
    let i = 0;
    for (const p of toRead) {
      $('orgList').innerHTML = `<p class="dim pad">Reading ${++i} of ${toRead.length}: ${esc(p.name)}…</p>`;
      await orgIndex(p.id, force);
    }
  } catch (e) { $('orgList').innerHTML = `<p class="dim pad">Couldn't read playlists: ${esc(e.message)}</p>`; return; }

  const srcIx = orgIdx.get(pid);
  const emojiSource = isEmojiOnly(src.name);
  const inboxSource = isInbox(src);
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
    r.status = r.flag ? 'flag' : r.inHomes.length ? 'home' : (emojiSource || inboxSource) ? 'needs' : 'only';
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
    ? (rd.total === 0 ? '<b class="ok">Inbox empty.</b>'
      : `<b>${plural(rd.home, "song")} already in a playlist</b>, so ${rd.home === 1 ? "it doesn" : "they don"}'t need to stay in Free Agents. <b>${rd.needs} true free agent${rd.needs === 1 ? "" : "s"}</b> (in no playlist yet), fine to stay or file now${rd.planned ? ` (${rd.planned} picked in your draft, not applied)` : ''}.`)
    : O.emojiSource
    ? (rd.total === 0 ? '<b>Empty.</b> Nothing to move. You can delete it in Spotify.'
      : rd.ready ? '<b class="ok">Ready to retire.</b> Every song already has a home. Deleting it is up to you.'
      : `<b class="warnc">Not ready to retire.</b> ${rd.needs} without a home${rd.planned ? ` (${rd.planned} planned in your draft, not applied)` : ''}${rd.flagged ? `, ${rd.flagged} flagged` : ''}.`)
    : 'This is a kept playlist. Use this to see where its songs also live and pick extra homes.';
  $('orgSummary').innerHTML = `<div class="sumcard">
      <div class="tiny dim">${plural(rd.total, 'song')} · ${rd.home} already filed${O.emojiSource ? ` · ${rd.needs} need a home` : O.inboxSource ? ` · ${rd.needs} true free agent${rd.needs === 1 ? '' : 's'}` : ''} · ${rd.flagged} flagged</div>
      <div>${st}</div></div>`;
  const n = s => O.rows.filter(r => s === 'all' || r.status === s).length;
  const tabs = [['needs', O.inboxSource ? 'Free agents' : 'Needs input'], ['flag', 'Flagged'], ['home', O.inboxSource ? 'Already filed' : 'Filed'], ['only', 'Only here'], ['all', 'All']]
    .filter(([k]) => k === 'all' || n(k));
  $('orgFilters').innerHTML = tabs.map(([k, l]) => `<button class="chip ${O.filter === k ? 'on' : ''}" data-f="${k}">${l} ${n(k)}</button>`).join('');
  $('orgFilters').querySelectorAll('.chip').forEach(c => c.onclick = () => { O.filter = c.dataset.f; orgRender(); });
  const list = O.rows.filter(r => O.filter === 'all' || r.status === O.filter);
  $('orgList').innerHTML = list.map(r => {
    const picks = d[r.key] || [];
    const line = r.status === 'home' ? `<div class="s ellipsis">✓ In ${r.inHomes.map(p => esc(orgName(p))).join(', ')}${O.inboxSource ? ' · can leave Free Agents' : ''}</div>`
      : r.status === 'flag' ? `<div class="s warnc ellipsis">⚠ ${esc(r.flag)}</div>`
      : r.status === 'needs' && O.inboxSource ? `<div class="s ellipsis">Free agent: in no playlist yet</div>`
      : r.status === 'needs' ? `<div class="s warnc ellipsis">No home yet${r.inEmoji.length ? ' (also in ' + r.inEmoji.map(p => esc(orgName(p))).join(' ') + ')' : ''}</div>`
      : `<div class="s ellipsis">Only in this playlist</div>`;
    const pick = picks.length ? `<div class="to ellipsis">Draft: + ${picks.map(p => esc(orgName(p))).join(', ')}</div>` : '';
    return `<div class="item" data-key="${esc(r.key)}">
      ${r.art ? `<img src="${esc(r.art)}" alt="" loading="lazy">` : '<div class="ph"></div>'}
      <div class="meta"><div class="t ellipsis">${esc(r.name)}</div><div class="s ellipsis">${esc(r.artist)}</div>${line}${pick}</div>
      <span class="chev">›</span></div>`;
  }).join('') || '<p class="dim pad">Nothing here.</p>';
  $('orgList').querySelectorAll('.item').forEach(el => el.onclick = () => orgSheet(el.dataset.key));
  const total = Object.values(d).reduce((a, v) => a + v.length, 0);
  $('btnOrgBatch').textContent = total ? `Preview batch (${total})` : 'Preview batch';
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
    if (O.emojiSource && !r.inHomes.length && fa) html += `<h4>Review inbox</h4>` + opt(fa.id, 'Decide later in the swipe flow');
    if (r.suggest.length) html += `<h4>Might fit</h4><p class="tiny dim">Based only on other songs by the same artist already there.</p>`
      + r.suggest.map(s => opt(s.id, `${plural(s.n, 'song')} by this artist${prop(s.id) ? ' · ' + prop(s.id) : ''}`)).join('');
    html += `<h4>${r.suggest.length ? 'Other playlists' : 'Playlists'}</h4>` + others.map(h => opt(h.id, prop(h.id))).join('');
    if (!O.emojiSource && fa && !r.inHomes.includes(fa.id) && !others.includes(fa)) html += opt(fa.id, 'Review inbox');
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
    + `<p class="tiny dim">Track additions only. Copies, never moves: nothing is removed from "${esc(O.src.name)}". Renames and descriptions will be a separate list.</p>`
    ;
  $('btnOrgApply').classList.toggle('hidden', !sec);
  $('btnOrgApply').textContent = sec ? `Apply: copy ${plural(orgPendingCount(), 'song')}` : 'Apply';
  $('orgBatch').classList.remove('hidden');
}
function orgClear() {
  const ok = confirm('Clear your draft picks for this playlist? Spotify is not affected.'); pinViewport();
  if (!ok) return; LS.del(orgDraftKey(O.src.id)); orgRender(); toast('Draft cleared. Nothing in Spotify changed.');
}

// ---------- apply: copy drafted songs into playlists ----------
const SWIPE_APPLY_BTNS = [$('btnApplyDone').onclick, $('btnApplyRetry').onclick]; // app.js wired these first
const orgPendingCount = () => Object.values(orgDraft()).reduce((a, v) => a + v.length, 0);
function orgApplyConfirm() {
  const d = orgDraft(), dests = new Set(Object.values(d).flat()), n = orgPendingCount();
  if (!n) return;
  const ok = confirm(`Copy ${plural(n, 'song')} into ${plural(dests.size, 'playlist')}?\n\nNothing is removed from "${O.src.name}" or anywhere else.`);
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
  show('apply');
  $('apLog').innerHTML = ''; $('apIcon').className = 'logo spin'; $('apIcon').textContent = '↻';
  $('apTitle').textContent = 'Copying songs…'; $('apMsg').textContent = 'Keep the app open until this finishes.';
  $('btnApplyDone').classList.add('hidden'); $('btnApplyRetry').classList.add('hidden');
  // The apply screen is shared with the swipe flow: point its buttons here, give them back on Done.
  $('btnApplyRetry').onclick = orgApply;
  $('btnApplyDone').onclick = () => { $('btnApplyDone').onclick = SWIPE_APPLY_BTNS[0]; $('btnApplyRetry').onclick = SWIPE_APPLY_BTNS[1]; orgOpen(src.id); };
  let ok = 0, fail = 0;
  for (const [pid, uris] of byTarget) {
    try {
      const r = await addVerified(pid, uris);   // re-reads the playlist, adds only missing songs, re-reads to verify
      const dd = orgDraft();
      for (const u of uris) {
        if (r.verified.has(u)) { ok++; if (dd[u]) { dd[u] = dd[u].filter(x => x !== pid); if (!dd[u].length) delete dd[u]; } }
        else fail++;
      }
      orgSaveDraft(dd);
      orgIdx.delete(pid);
      const missing = uris.length - uris.filter(u => r.verified.has(u)).length;
      apLog(`"${orgName(pid)}": copied ${r.added}${r.already ? `, ${r.already} already there` : ''}${missing ? `, ${missing} NOT confirmed` : ''}.`);
    } catch (e) { fail += uris.length; apLog(`"${orgName(pid)}": failed (${e.message}). Nothing was copied there that I could confirm.`); }
  }
  if (fail) {
    $('apIcon').className = 'logo bad'; $('apIcon').textContent = '!';
    $('apTitle').textContent = `${fail} ${fail === 1 ? 'copy' : 'copies'} didn't go through`;
    $('apMsg').textContent = `${ok} confirmed. Unconfirmed songs stay in your draft. Trying again is safe: songs already there are skipped, never doubled.`;
    $('btnApplyRetry').classList.remove('hidden');
  } else {
    $('apIcon').className = 'logo ok'; $('apIcon').textContent = '✓';
    $('apTitle').textContent = `Copied ${plural(ok, 'song')}`;
    $('apMsg').textContent = 'Every copy was checked in Spotify afterward. Nothing was removed.';
  }
  $('btnApplyDone').classList.remove('hidden');
}

// ---------- wiring ----------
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
