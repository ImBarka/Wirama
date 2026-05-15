// ─────────────────────────────────────────────────────────────────────
// Wirama frontend
//
// One file holds: tab navigation, mood-detection flow, manual mood picker,
// catalog search, localStorage-backed playlists, YouTube mini-player.
// Kept as a single bundle because there's no build step.
// ─────────────────────────────────────────────────────────────────────

// API_BASE empty = same-origin (FastAPI serves the frontend in production).
// Set to a full URL only when running the frontend separately.
const API_BASE = '';
const MAX_IMAGE_BYTES = 5 * 1024 * 1024;  // keep in sync with backend
const PLAYLIST_STORAGE_KEY = 'wirama:playlists';

// ── Tiny helpers ──
const $  = (id) => document.getElementById(id);
const $$ = (sel, root = document) => Array.from(root.querySelectorAll(sel));

function escapeHtml(str) {
  return String(str)
    .replace(/&/g, '&amp;').replace(/</g, '&lt;')
    .replace(/>/g, '&gt;').replace(/"/g, '&quot;').replace(/'/g, '&#39;');
}

function debounce(fn, ms) {
  let t;
  return (...args) => {
    clearTimeout(t);
    t = setTimeout(() => fn(...args), ms);
  };
}

// ─────────────────────────────────────────────────────────────────────
// Tab navigation (sidebar + mobile top-tabs are both wired to activateTab)
// ─────────────────────────────────────────────────────────────────────
function activateTab(tabName) {
  $$('.tab, .nav-item').forEach(b => {
    const on = b.dataset.tab === tabName;
    b.classList.toggle('is-active', on);
    b.setAttribute('aria-selected', on ? 'true' : 'false');
  });
  $$('.tab-panel').forEach(p => {
    p.classList.toggle('is-hidden', p.dataset.panel !== tabName);
  });
  if (tabName === 'library') renderPlaylistGrid();
  if (tabName === 'search') $('search-input').focus();
}
$$('.tab, .nav-item').forEach(btn => btn.addEventListener('click', () => activateTab(btn.dataset.tab)));

// ─────────────────────────────────────────────────────────────────────
// State machine within the Beranda tab
// ─────────────────────────────────────────────────────────────────────
const stateInput   = $('state-input');
const stateLoading = $('state-loading');
const stateResult  = $('state-result');
const stateError   = $('state-error');
const allStates    = [stateInput, stateLoading, stateResult, stateError];

function showState(el) {
  activateTab('home');
  allStates.forEach(s => s.classList.add('is-hidden'));
  el.classList.remove('is-hidden');
}

// ── Mood labels (used as fallback if backend omits label) ──
const MOOD_LABELS = {
  happy:       'Bahagia',
  sad:         'Sedih',
  angry:       'Marah',
  anxious:     'Cemas',
  focused:     'Fokus',
  energetic:   'Bersemangat',
  calm:        'Tenang',
  melancholic: 'Melankolis',
  romantic:    'Romantis',
  hopeful:     'Penuh Harapan',
  confident:   'Percaya Diri',
  dreamy:      'Melamun',
};

const PILL_CLASSES = ['folk', 'amb', 'alt', 'p4'];
const DAYS_ID = ['Min', 'Sen', 'Sel', 'Rab', 'Kam', 'Jum', 'Sab'];

function currentTimeString() {
  const now = new Date();
  const h   = String(now.getHours()).padStart(2, '0');
  const m   = String(now.getMinutes()).padStart(2, '0');
  return { time: `${h}:${m}`, day: DAYS_ID[now.getDay()] };
}

// ── Currently-displayed setlist (used by "Save all" button) ──
let currentSetlist = [];      // [{id?, title, artist}, ...]
let currentMoodKey = null;

// ─────────────────────────────────────────────────────────────────────
// Track row component — reused by setlist, search results, playlist detail
// ─────────────────────────────────────────────────────────────────────
const PLAY_ICON = `<svg width="14" height="14" viewBox="0 0 24 24" fill="currentColor" aria-hidden="true"><polygon points="6 4 20 12 6 20 6 4"/></svg>`;
const PLAYING_BARS = `<span class="track-playing-bars" aria-hidden="true"><i></i><i></i><i></i></span>`;
const ADD_ICON = `<svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><line x1="12" y1="5" x2="12" y2="19"></line><line x1="5" y1="12" x2="19" y2="12"></line></svg>`;
const REMOVE_ICON = `<svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><polyline points="3 6 5 6 21 6"></polyline><path d="M19 6l-2 14a2 2 0 0 1-2 2H9a2 2 0 0 1-2-2L5 6"></path></svg>`;

// Tracks the row currently associated with the playing video (across all lists)
let currentTrackRow = null;

function setActiveTrack(row) {
  if (currentTrackRow) {
    currentTrackRow.classList.remove('is-playing');
    const btn = currentTrackRow.querySelector('.yt-btn');
    if (btn) btn.innerHTML = PLAY_ICON;
  }
  currentTrackRow = row;
  if (row) {
    row.classList.add('is-playing');
    const btn = row.querySelector('.yt-btn');
    if (btn) btn.innerHTML = PLAYING_BARS;
  }
}

/**
 * Create a track row DOM element.
 * @param {object} track  - {title, artist, id?}
 * @param {object} opts   - {num?, action: 'add'|'remove'|'none', onRemove?}
 */
function createTrackRow(track, opts = {}) {
  const { num = null, action = 'add', onRemove = null } = opts;
  const row = document.createElement('div');
  row.className = 'track';
  row.setAttribute('role', 'listitem');
  row.setAttribute('tabindex', '0');

  const numCell = num !== null
    ? `<div class="track-num" aria-hidden="true">${String(num).padStart(2, '0')}</div>`
    : `<div class="track-num" aria-hidden="true"><svg width="14" height="14" viewBox="0 0 24 24" fill="currentColor"><path d="M9 17V5h2v12h-2zm4 0V5h2v12h-2zM6 17V5h1.5v12H6zm10.5 0V5H18v12h-1.5z" opacity="0"/><circle cx="12" cy="12" r="3"/></svg></div>`;

  let secondaryBtn = '';
  if (action === 'add') {
    secondaryBtn = `<button class="track-action-btn" data-act="add" aria-label="Simpan ${escapeHtml(track.title)} ke playlist">${ADD_ICON}</button>`;
  } else if (action === 'remove') {
    secondaryBtn = `<button class="track-action-btn" data-act="remove" aria-label="Hapus ${escapeHtml(track.title)} dari playlist">${REMOVE_ICON}</button>`;
  }

  row.innerHTML = `
    ${numCell}
    <div class="track-meta">
      <div class="track-title">${escapeHtml(track.title)}</div>
      <div class="track-artist">${escapeHtml(track.artist)}</div>
    </div>
    <div class="track-actions">
      ${secondaryBtn}
      <button class="yt-btn" aria-label="Putar ${escapeHtml(track.title)}">${PLAY_ICON}</button>
    </div>
  `;

  const playFn = () => playTrack(track.title, track.artist, row);
  row.addEventListener('click', (e) => {
    if (e.target.closest('.yt-btn') || e.target.closest('.track-action-btn')) return;
    playFn();
  });
  row.addEventListener('keydown', (e) => {
    if (e.key === 'Enter' || e.key === ' ') { e.preventDefault(); playFn(); }
  });
  row.querySelector('.yt-btn').addEventListener('click', (e) => {
    e.stopPropagation(); playFn();
  });

  const actBtn = row.querySelector('.track-action-btn');
  if (actBtn) {
    actBtn.addEventListener('click', (e) => {
      e.stopPropagation();
      if (action === 'add') openAddToPlaylistSheet(track);
      else if (action === 'remove' && onRemove) onRemove();
    });
  }

  return row;
}

// ─────────────────────────────────────────────────────────────────────
// Render the mood-result page
// ─────────────────────────────────────────────────────────────────────
function renderResult(data) {
  currentSetlist = data.tracks.slice();
  currentMoodKey = data.mood;

  const { time, day } = currentTimeString();
  $('mood-time').innerHTML = `${time} <span class="dot" aria-hidden="true"></span> ${day}`;

  $('mood-label').textContent = data.label || MOOD_LABELS[data.mood] || data.mood;

  const confEl = $('confidence-val');
  if (data.source === 'manual') {
    confEl.textContent = 'dipilih manual';
  } else if (data.confidence > 0) {
    confEl.textContent = `${Math.round(data.confidence * 100)}% yakin`;
  } else {
    confEl.textContent = 'estimasi default';
  }

  const dotsEl = $('energy-dots');
  dotsEl.innerHTML = '';
  for (let i = 0; i < 5; i++) {
    const dot = document.createElement('span');
    if (i < data.energy) dot.classList.add('on');
    dotsEl.appendChild(dot);
  }
  dotsEl.setAttribute('aria-label', `${data.energy} dari 5`);

  $('bpm-val').textContent = data.bpm_range;

  const pillsEl = $('genre-pills');
  pillsEl.innerHTML = '';
  data.genres.forEach((genre, i) => {
    const pill = document.createElement('span');
    pill.className = `pill ${PILL_CLASSES[i % PILL_CLASSES.length]}`;
    pill.textContent = genre;
    pillsEl.appendChild(pill);
  });

  $('atmosphere-text').textContent = data.atmosphere;
  $('track-count').textContent = `${data.tracks.length} lagu`;

  const tracklistEl = $('tracklist');
  tracklistEl.innerHTML = '';
  currentTrackRow = null;

  data.tracks.forEach((track, i) => {
    tracklistEl.appendChild(createTrackRow(track, { num: i + 1, action: 'add' }));
  });
}

// ─────────────────────────────────────────────────────────────────────
// API calls — mood detection
// ─────────────────────────────────────────────────────────────────────
async function detectText(text) {
  showState(stateLoading);
  try {
    const res = await fetch(`${API_BASE}/detect/text`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ text }),
    });
    if (!res.ok) {
      const err = await res.json().catch(() => ({}));
      throw new Error(err.detail || `Server error ${res.status}`);
    }
    renderResult(await res.json());
    showState(stateResult);
  } catch (err) { showError(err.message); }
}

async function detectImage(file) {
  if (file.size > MAX_IMAGE_BYTES) {
    showError('Ukuran gambar maksimal 5 MB');
    return;
  }
  showState(stateLoading);
  try {
    const formData = new FormData();
    formData.append('file', file);
    const res = await fetch(`${API_BASE}/detect/image`, { method: 'POST', body: formData });
    if (!res.ok) {
      const err = await res.json().catch(() => ({}));
      throw new Error(err.detail || `Server error ${res.status}`);
    }
    renderResult(await res.json());
    showState(stateResult);
  } catch (err) { showError(err.message); }
}

async function pickMoodManually(moodKey) {
  showState(stateLoading);
  try {
    const res = await fetch(`${API_BASE}/mood/${encodeURIComponent(moodKey)}`);
    if (!res.ok) throw new Error('Mood tidak ditemukan');
    renderResult(await res.json());
    showState(stateResult);
  } catch (err) { showError(err.message); }
}

function showError(msg) {
  $('error-msg').textContent = (msg && msg.length < 300) ? msg : 'Koneksi ke server gagal.';
  showState(stateError);
}

function resetToInput() {
  $('feel-input').value = '';
  $('file-input').value = '';
  closePlayer();
  showState(stateInput);
  $('feel-input').focus();
}

// ─────────────────────────────────────────────────────────────────────
// Mood picker chips (populated from /moods)
// ─────────────────────────────────────────────────────────────────────
async function loadMoodChips() {
  try {
    const res = await fetch(`${API_BASE}/moods`);
    if (!res.ok) return;
    const data = await res.json();
    const moods = Array.isArray(data) ? data : (data.moods || []);
    const wrap = $('mood-chips');
    wrap.innerHTML = '';
    moods.forEach(m => {
      const chip = document.createElement('button');
      chip.type = 'button';
      chip.className = 'mood-chip';
      chip.dataset.mood = m.key;
      chip.setAttribute('role', 'listitem');
      chip.innerHTML = `
        <span class="mood-chip-label">${escapeHtml(m.label)}</span>
        <span class="mood-chip-meta">${m.track_count} lagu</span>
      `;
      chip.addEventListener('click', () => pickMoodManually(m.key));
      wrap.appendChild(chip);
    });
  } catch (e) {
    // Non-fatal — the chip row simply stays empty.
    console.warn('[mood-chips] failed to load', e);
  }
}

// ─────────────────────────────────────────────────────────────────────
// Search tab
// ─────────────────────────────────────────────────────────────────────
const searchInput   = $('search-input');
const searchClear   = $('search-clear');
const searchResults = $('search-results');
const searchMeta    = $('search-meta');
const searchEmpty   = $('search-empty');

async function runSearch(q) {
  q = q.trim();
  if (!q) {
    searchResults.innerHTML = '';
    searchMeta.textContent = '';
    searchEmpty.classList.remove('is-hidden');
    return;
  }
  searchEmpty.classList.add('is-hidden');
  try {
    const res = await fetch(`${API_BASE}/search?q=${encodeURIComponent(q)}`);
    if (!res.ok) throw new Error(`HTTP ${res.status}`);
    const data = await res.json();
    renderSearchResults(data.results || [], q, data.total ?? (data.results || []).length);
  } catch (e) {
    searchMeta.textContent = 'Pencarian gagal.';
    searchResults.innerHTML = '';
  }
}

function renderSearchResults(results, query, total) {
  searchResults.innerHTML = '';
  if (!results.length) {
    searchMeta.textContent = `Tidak ada hasil untuk "${query}"`;
    return;
  }
  const shownNote = total > results.length ? ` (menampilkan ${results.length})` : '';
  searchMeta.textContent = `${total} hasil untuk "${query}"${shownNote}`;
  results.forEach((t, i) => {
    const row = createTrackRow(t, { num: i + 1, action: 'add' });
    // Annotate with mood badge
    const meta = row.querySelector('.track-meta');
    const badge = document.createElement('span');
    badge.className = 'track-mood-badge';
    badge.textContent = t.mood_label || MOOD_LABELS[t.mood] || t.mood;
    meta.appendChild(badge);
    searchResults.appendChild(row);
  });
}

const runSearchDebounced = debounce(runSearch, 220);
searchInput.addEventListener('input', (e) => {
  const v = e.target.value;
  searchClear.classList.toggle('is-hidden', !v);
  runSearchDebounced(v);
});
searchClear.addEventListener('click', () => {
  searchInput.value = '';
  searchClear.classList.add('is-hidden');
  runSearch('');
  searchInput.focus();
});

// ─────────────────────────────────────────────────────────────────────
// Playlists (localStorage)
//
// Schema in localStorage[PLAYLIST_STORAGE_KEY]:
// {
//   playlists: [
//     { id: "abc123", name: "Pagi", createdAt: 1700000000000,
//       tracks: [{ title, artist, id? }, ...]
//     }
//   ]
// }
// ─────────────────────────────────────────────────────────────────────

function loadPlaylists() {
  try {
    const raw = localStorage.getItem(PLAYLIST_STORAGE_KEY);
    if (!raw) return { playlists: [] };
    const parsed = JSON.parse(raw);
    if (!parsed || !Array.isArray(parsed.playlists)) return { playlists: [] };
    return parsed;
  } catch {
    return { playlists: [] };
  }
}

function savePlaylists(data) {
  localStorage.setItem(PLAYLIST_STORAGE_KEY, JSON.stringify(data));
}

function genId() {
  return Math.random().toString(36).slice(2, 10) + Date.now().toString(36).slice(-4);
}

function createPlaylist(name) {
  const data = loadPlaylists();
  const playlist = {
    id: genId(),
    name: name.trim() || 'Playlist baru',
    createdAt: Date.now(),
    tracks: [],
  };
  data.playlists.unshift(playlist);
  savePlaylists(data);
  return playlist;
}

function deletePlaylist(playlistId) {
  const data = loadPlaylists();
  data.playlists = data.playlists.filter(p => p.id !== playlistId);
  savePlaylists(data);
}

function trackKey(t) {
  // Stable key for dedupe — backend id if present, else title|artist lowercase
  return t.id || `${(t.title || '').toLowerCase()}|${(t.artist || '').toLowerCase()}`;
}

function addTrackToPlaylist(playlistId, track) {
  const data = loadPlaylists();
  const p = data.playlists.find(x => x.id === playlistId);
  if (!p) return { ok: false, reason: 'missing' };
  const key = trackKey(track);
  if (p.tracks.some(t => trackKey(t) === key)) return { ok: false, reason: 'duplicate' };
  p.tracks.push({ id: track.id, title: track.title, artist: track.artist });
  savePlaylists(data);
  return { ok: true };
}

function removeTrackFromPlaylist(playlistId, trackIdx) {
  const data = loadPlaylists();
  const p = data.playlists.find(x => x.id === playlistId);
  if (!p) return;
  p.tracks.splice(trackIdx, 1);
  savePlaylists(data);
}

// ── Sidebar playlist list (always in sync with localStorage) ──
function renderSidebarPlaylists() {
  const el = $('sidebar-playlists');
  if (!el) return;
  const { playlists } = loadPlaylists();
  el.innerHTML = '';
  if (!playlists.length) {
    const empty = document.createElement('div');
    empty.className = 'sidebar-playlist-empty';
    empty.textContent = 'Belum ada playlist.';
    el.appendChild(empty);
    return;
  }
  playlists.forEach(p => {
    const btn = document.createElement('button');
    btn.type = 'button';
    btn.className = 'sidebar-playlist-item';
    btn.title = `${p.name} — ${p.tracks.length} lagu`;
    btn.textContent = p.name;
    btn.addEventListener('click', () => {
      activateTab('library');
      openPlaylistDetail(p.id);
    });
    el.appendChild(btn);
  });
}

// ── Library overview ──
function renderPlaylistGrid() {
  // Always show overview first when entering Library
  $('library-overview').classList.remove('is-hidden');
  $('library-detail').classList.add('is-hidden');

  const { playlists } = loadPlaylists();
  const grid = $('playlist-grid');
  grid.innerHTML = '';
  $('library-empty').classList.toggle('is-hidden', playlists.length > 0);

  playlists.forEach(p => {
    const card = document.createElement('button');
    card.type = 'button';
    card.className = 'playlist-card';
    card.innerHTML = `
      <div class="playlist-card-art" aria-hidden="true">
        <svg width="22" height="22" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round"><path d="M9 18V5l12-2v13"></path><circle cx="6" cy="18" r="3"></circle><circle cx="18" cy="16" r="3"></circle></svg>
      </div>
      <div class="playlist-card-body">
        <div class="playlist-card-name">${escapeHtml(p.name)}</div>
        <div class="playlist-card-meta">${p.tracks.length} lagu</div>
      </div>
    `;
    card.addEventListener('click', () => openPlaylistDetail(p.id));
    grid.appendChild(card);
  });
}

// ── Playlist detail ──
let currentDetailPlaylistId = null;

function openPlaylistDetail(playlistId) {
  const { playlists } = loadPlaylists();
  const p = playlists.find(x => x.id === playlistId);
  if (!p) return;
  currentDetailPlaylistId = playlistId;

  $('library-overview').classList.add('is-hidden');
  $('library-detail').classList.remove('is-hidden');

  $('detail-name').textContent = p.name;
  $('detail-count').textContent = `${p.tracks.length} lagu`;

  const listEl = $('detail-tracks');
  listEl.innerHTML = '';
  $('detail-empty').classList.toggle('is-hidden', p.tracks.length > 0);

  p.tracks.forEach((track, idx) => {
    const row = createTrackRow(track, {
      num: idx + 1,
      action: 'remove',
      onRemove: () => {
        removeTrackFromPlaylist(playlistId, idx);
        openPlaylistDetail(playlistId);
        renderSidebarPlaylists();
        toast(`Dihapus: ${track.title}`);
      },
    });
    listEl.appendChild(row);
  });
}

$('btn-back-library').addEventListener('click', renderPlaylistGrid);

function promptCreatePlaylist() {
  const name = prompt('Nama playlist:', 'Playlist baru');
  if (name === null) return null;
  const p = createPlaylist(name);
  renderPlaylistGrid();
  renderSidebarPlaylists();
  toast(`Playlist "${p.name}" dibuat`);
  return p;
}

$('btn-new-playlist').addEventListener('click', promptCreatePlaylist);
const sidebarNewBtn = $('sidebar-new-playlist');
if (sidebarNewBtn) sidebarNewBtn.addEventListener('click', () => {
  activateTab('library');
  promptCreatePlaylist();
});

$('btn-delete-playlist').addEventListener('click', () => {
  if (!currentDetailPlaylistId) return;
  const { playlists } = loadPlaylists();
  const p = playlists.find(x => x.id === currentDetailPlaylistId);
  if (!p) return;
  if (!confirm(`Hapus playlist "${p.name}"?`)) return;
  deletePlaylist(currentDetailPlaylistId);
  currentDetailPlaylistId = null;
  renderPlaylistGrid();
  renderSidebarPlaylists();
  toast('Playlist dihapus');
});

// ─────────────────────────────────────────────────────────────────────
// Add-to-playlist sheet
// ─────────────────────────────────────────────────────────────────────
const sheetOverlay = $('sheet-overlay');
const sheetBody    = $('sheet-body');

let pendingTracks = [];  // tracks to add when a playlist is picked (single or batch)

function openAddToPlaylistSheet(trackOrTracks) {
  pendingTracks = Array.isArray(trackOrTracks) ? trackOrTracks : [trackOrTracks];
  $('sheet-title').textContent = pendingTracks.length > 1
    ? `Simpan ${pendingTracks.length} lagu ke...`
    : 'Simpan ke playlist';
  renderSheetBody();
  sheetOverlay.classList.remove('is-hidden');
}

function closeSheet() {
  sheetOverlay.classList.add('is-hidden');
  pendingTracks = [];
}

function renderSheetBody() {
  const { playlists } = loadPlaylists();
  sheetBody.innerHTML = '';
  if (!playlists.length) {
    const p = document.createElement('p');
    p.className = 'sheet-empty';
    p.textContent = 'Belum ada playlist. Buat satu di bawah.';
    sheetBody.appendChild(p);
    return;
  }
  playlists.forEach(p => {
    const btn = document.createElement('button');
    btn.type = 'button';
    btn.className = 'sheet-playlist';
    btn.innerHTML = `
      <span class="sheet-playlist-name">${escapeHtml(p.name)}</span>
      <span class="sheet-playlist-meta">${p.tracks.length} lagu</span>
    `;
    btn.addEventListener('click', () => commitAddToPlaylist(p.id));
    sheetBody.appendChild(btn);
  });
}

function commitAddToPlaylist(playlistId) {
  let added = 0, skipped = 0;
  pendingTracks.forEach(t => {
    const r = addTrackToPlaylist(playlistId, t);
    if (r.ok) added++; else if (r.reason === 'duplicate') skipped++;
  });
  closeSheet();
  renderSidebarPlaylists();
  if (added && skipped) toast(`${added} ditambahkan, ${skipped} sudah ada`);
  else if (added) toast(`Ditambahkan ke playlist (${added})`);
  else if (skipped) toast('Sudah ada di playlist');
}

$('sheet-close').addEventListener('click', closeSheet);
sheetOverlay.addEventListener('click', (e) => {
  if (e.target === sheetOverlay) closeSheet();
});
$('sheet-new-playlist').addEventListener('click', () => {
  const name = prompt('Nama playlist:', 'Playlist baru');
  if (name === null) return;
  const p = createPlaylist(name);
  commitAddToPlaylist(p.id);
});

// "Save all" button on the result page → batch-add the whole setlist
$('btn-save-all').addEventListener('click', () => {
  if (!currentSetlist.length) return;
  openAddToPlaylistSheet(currentSetlist);
});

// ─────────────────────────────────────────────────────────────────────
// Toast
// ─────────────────────────────────────────────────────────────────────
let toastTimer = null;
function toast(msg) {
  const el = $('toast');
  el.textContent = msg;
  el.classList.add('is-visible');
  clearTimeout(toastTimer);
  toastTimer = setTimeout(() => el.classList.remove('is-visible'), 2400);
}

// ─────────────────────────────────────────────────────────────────────
// YouTube mini player
// ─────────────────────────────────────────────────────────────────────
let ytPlayer       = null;
let ytReady        = false;
let ytPendingId    = null;
let progressTimer  = null;
let currentYtQuery = '';

const miniPlayer = $('mini-player');
const miniBar    = $('mini-player-bar');
const btnPP      = $('btn-pp');
const iconPlay   = $('icon-play');
const iconPause  = $('icon-pause');

window.onYouTubeIframeAPIReady = function () {
  ytPlayer = new YT.Player('yt-frame', {
    height: '1', width: '1',
    playerVars: { autoplay: 1, controls: 0, playsinline: 1, rel: 0 },
    events: {
      onReady: () => {
        ytReady = true;
        if (ytPendingId) { ytPlayer.loadVideoById(ytPendingId); ytPendingId = null; }
      },
      onStateChange: (e) => {
        if (e.data === YT.PlayerState.PLAYING)  setPlayState(true);
        if (e.data === YT.PlayerState.PAUSED || e.data === YT.PlayerState.ENDED) {
          setPlayState(false);
        }
      },
      onError: () => {
        stopLoading();
        setPlayState(false);
        showPlayerFallback();
      },
    },
  });
};

function setPlayState(playing) {
  iconPlay.style.display  = playing ? 'none' : '';
  iconPause.style.display = playing ? ''     : 'none';
  clearInterval(progressTimer);
  if (playing) progressTimer = setInterval(updateProgress, 1000);
}

function updateProgress() {
  if (!ytPlayer || typeof ytPlayer.getCurrentTime !== 'function') return;
  const cur = ytPlayer.getCurrentTime();
  const dur = ytPlayer.getDuration();
  if (dur > 0) miniBar.style.setProperty('--progress', `${(cur / dur) * 100}%`);
}

function showMiniPlayer(title, artist) {
  $('mini-player-title').textContent  = title;
  $('mini-player-artist').textContent = artist;
  miniPlayer.classList.add('is-visible', 'is-loading');
  miniPlayer.setAttribute('aria-hidden', 'false');
}

function stopLoading() { miniPlayer.classList.remove('is-loading'); }

function showPlayerFallback() {
  const ytUrl = `https://www.youtube.com/results?search_query=${encodeURIComponent(currentYtQuery)}`;
  $('mini-player-artist').innerHTML =
    `Video tidak bisa diputar — <a href="${ytUrl}" target="_blank" rel="noopener" style="color:var(--color-primary);text-decoration:underline">buka di YouTube</a>`;
}

function closePlayer() {
  miniPlayer.classList.remove('is-visible', 'is-loading');
  miniPlayer.setAttribute('aria-hidden', 'true');
  clearInterval(progressTimer);
  miniBar.style.setProperty('--progress', '0%');
  setPlayState(false);
  setActiveTrack(null);
  if (ytPlayer && typeof ytPlayer.stopVideo === 'function') ytPlayer.stopVideo();
}

async function playTrack(title, artist, row) {
  showMiniPlayer(title, artist);
  setPlayState(false);
  setActiveTrack(row);
  currentYtQuery = `${title} ${artist}`;

  try {
    const res = await fetch(
      `${API_BASE}/search/youtube?title=${encodeURIComponent(title)}&artist=${encodeURIComponent(artist)}`
    );
    const { video_id } = await res.json();
    if (!video_id) throw new Error('Video tidak ditemukan');

    stopLoading();
    if (ytReady && ytPlayer && typeof ytPlayer.loadVideoById === 'function') {
      ytPlayer.loadVideoById(video_id);
    } else {
      ytPendingId = video_id;
    }
  } catch {
    stopLoading();
    setActiveTrack(null);
    $('mini-player-title').textContent = 'Gagal memuat lagu';
    showPlayerFallback();
  }
}

btnPP.addEventListener('click', () => {
  if (!ytPlayer || typeof ytPlayer.getPlayerState !== 'function') return;
  const state = ytPlayer.getPlayerState();
  if (state === YT.PlayerState.PLAYING) ytPlayer.pauseVideo();
  else ytPlayer.playVideo();
});
$('btn-close-player').addEventListener('click', closePlayer);

// ─────────────────────────────────────────────────────────────────────
// Input listeners (Beranda)
// ─────────────────────────────────────────────────────────────────────
$('btn-submit-text').addEventListener('click', () => {
  const text = $('feel-input').value.trim();
  if (!text) { $('feel-input').focus(); return; }
  detectText(text);
});

$('feel-input').addEventListener('keydown', (e) => {
  if (e.key === 'Enter' && (e.ctrlKey || e.metaKey)) {
    const text = e.target.value.trim();
    if (text) detectText(text);
  }
});

const uploadZone = $('upload-zone');
const fileInput  = $('file-input');

uploadZone.addEventListener('click', () => fileInput.click());
uploadZone.addEventListener('keydown', (e) => {
  if (e.key === 'Enter' || e.key === ' ') { e.preventDefault(); fileInput.click(); }
});
uploadZone.addEventListener('dragover', (e) => { e.preventDefault(); uploadZone.classList.add('drag-over'); });
uploadZone.addEventListener('dragleave', () => uploadZone.classList.remove('drag-over'));
uploadZone.addEventListener('drop', (e) => {
  e.preventDefault();
  uploadZone.classList.remove('drag-over');
  const file = e.dataTransfer.files[0];
  if (file && file.type.startsWith('image/')) detectImage(file);
});
fileInput.addEventListener('change', (e) => {
  const file = e.target.files[0];
  if (file) detectImage(file);
});

$$('.btn-retry').forEach(btn => btn.addEventListener('click', resetToInput));

// ─────────────────────────────────────────────────────────────────────
// Init
// ─────────────────────────────────────────────────────────────────────
showState(stateInput);
loadMoodChips();
renderSidebarPlaylists();
