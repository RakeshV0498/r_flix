/**
 * Video player.
 *
 *  - Asks the backend how to play the title (direct play, or HLS when the server
 *    has to remux/transcode) and which server it will come from.
 *  - Resumes where you left off; reports progress every 15 s and on exit so
 *    Continue Watching works (and stays in sync across both servers).
 *  - If playback fails it retries once as a transcode, then fails over to the
 *    other server's copy, resuming at the same position.
 *  - Fully usable with a TV remote / keyboard (see onKey) and with touch/mouse.
 */
import { h, fmtTime, store } from './util.js';
import { get, img } from './api.js';
import { icon, setIcon } from './icons.js';
import { detectCaps } from './caps.js';

const REPORT_EVERY_MS = 15000;
const HIDE_CONTROLS_MS = 3500;
const HIDE_PAUSED_MS = 6000;
const NEXT_COUNTDOWN_S = 8;
const SEEK_S = 10;
// Holding or repeating ←/→ speeds up: 10 s, 10 s, 20 s, 30 s, 60 s, 60 s, 120 s (resets after a pause).
const SEEK_MULT = [1, 1, 2, 3, 6, 6, 12];
const SPEEDS = [0.5, 0.75, 1, 1.25, 1.5, 1.75, 2];
// Viewer-chosen bitrate ceilings (Mbit/s). "Auto" = the most the admin allows. Lower ones save bandwidth.
const QUALITIES = [['Auto (best)', 'auto'], ['4K / 40 Mbps', 40], ['1080p / 16 Mbps', 16], ['720p / 6 Mbps', 6], ['480p / 2.5 Mbps', 2.5]];
const NEXT_EARLY_S = 25; // show "Next episode" this long before the end when no credits marker is known
const SUB_SIZES = [['Small', 'sm'], ['Medium', 'md'], ['Large', 'lg']];
const IN_APP = /rflix-androidtv/.test(navigator.userAgent); // the Android TV wrapper: system handles fullscreen

export async function mount(root, { id, goBack }) {
  document.body.classList.add('in-player');
  const S = {
    info: null, hls: null, exclude: new Set(), forceTranscode: false, failovers: 0,
    started: false, stopped: false, reportTimer: null, hideTimer: null, nextTimer: null,
    dragging: false, wakeLock: null, destroyed: false,
    quality: store.get('rflix.quality', 'auto'), nextDismissed: false, nextCard: null, audio: undefined, defaultAudio: undefined, audioChecked: false, sub: -1, seekN: 0, seekDir: 0, seekAt: 0, pending: null, seekTimer: null,
  };

  // ---------------------------------------------------------------- DOM
  const video = h('video', { playsinline: true, preload: 'auto' });
  video.volume = store.get('rflix.volume', 1);
  video.muted = store.get('rflix.muted', false);
  const savedSpeed = Number(store.get('rflix.speed', 1));
  video.defaultPlaybackRate = SPEEDS.includes(savedSpeed) ? savedSpeed : 1; // survives a change of source
  video.playbackRate = video.defaultPlaybackRate;

  const title = h('div', { class: 'p-title' });
  const sub = h('div', { class: 'p-sub' });
  const seek = h('input', { type: 'range', min: '0', max: '1000', value: '0', tabindex: '-1', 'aria-label': 'Seek' });
  const time = h('span', { class: 'p-time' }, '0:00');
  // Icon buttons: an inline SVG plus an optional short text label (the "10" on the skip buttons).
  const btn = (label, iconName, onclick, { text, ...extra } = {}) =>
    h('button', { class: 'p-btn', 'aria-label': label, title: label, onclick, ...extra }, icon(iconName), text ? h('span', null, text) : null);
  const bPlay = btn('Play / pause', 'play', () => toggle(), { class: 'p-btn main' });
  const bBack = btn('Back 10 seconds', 'rewind', () => skip(-SEEK_S), { text: '10' });
  const bFwd = btn('Forward 10 seconds', 'forward', () => skip(SEEK_S), { text: '10' });
  const bPrev = btn('Previous episode', 'prev', () => playPrev(), { hidden: true });
  const bNext = btn('Next episode', 'next', () => playNext(), { hidden: true });
  const bSpeed = btn('Playback speed', 'speed', () => cycleSpeed(), { text: '1×' });
  const bMenu = btn('Audio and subtitles', 'audio', () => (menuEl ? closeMenu() : openMenu()), { text: 'Audio & subtitles' });
  const bMute = btn('Mute', 'volume', () => { video.muted = !video.muted; });
  const bEps = btn('Episodes', 'episodes', () => (menuEl ? closeMenu() : openEpisodes()), { text: 'Episodes', hidden: true });
  const bFull = btn('Fullscreen', 'fullscreen', () => toggleFullscreen(), { hidden: IN_APP || !document.fullscreenEnabled });
  const bExit = btn('Back', 'back', () => exit());
  for (const b of [bEps, bMenu]) b.querySelector('span')?.classList.add('lbl');
  const controls = [bExit, bPrev, bPlay, bBack, bFwd, bNext, bEps, bSpeed, bMenu, bMute, bFull];

  // Artwork shown while the stream starts (landscape backdrop; episodes have none, so their still).
  const cover = h('img', { class: 'p-cover', alt: '', src: img(id, 'Backdrop', 1280) });
  cover.addEventListener('error', () => {
    if (!cover.dataset.fallback) { cover.dataset.fallback = '1'; cover.src = img(id, 'Primary', 1280); } else cover.remove();
  });
  // "Skip Intro" / "Skip Recap" / "Skip Credits": appears while playback is inside a known segment.
  const skipBtn = h('button', { class: 'btn primary p-skip', hidden: true, onclick: () => skipSegment() });
  const center = h('div', { class: 'p-center' });
  const spinner = h('div', { class: 'spinner' });
  const wrap = h(
    'div',
    { class: 'player show-controls buffering loading' },
    video,
    cover,
    skipBtn,
    h('div', { class: 'p-top' }, bExit, h('div', null, title, sub)),
    center,
    h('div', { class: 'p-bottom' },
      h('div', { class: 'p-seek' }, seek, time),
      h('div', { class: 'p-btns' }, bPrev, bPlay, bBack, bFwd, bNext, h('span', { class: 'p-spacer' }), bEps, bSpeed, bMenu, bMute, bFull)),
  );
  center.append(spinner);
  root.replaceChildren(wrap);

  // ---------------------------------------------------------------- helpers
  const toast = (text, action) => {
    wrap.querySelector('.p-toast')?.remove();
    const el = h('div', { class: 'p-toast' }, text, action ? h('button', { class: 'btn', onclick: () => { action.fn(); el.remove(); } }, action.label) : null);
    wrap.append(el);
    setTimeout(() => el.remove(), action ? 9000 : 1600);
  };
  // The played part of the seek bar is painted with the accent gradient via a CSS variable (CSSOM: allowed by our CSP).
  const fillSeek = () => seek.style.setProperty('--p', `${Number(seek.value) / 10}%`);
  const duration = () => (Number.isFinite(video.duration) && video.duration > 0 ? video.duration : S.info?.durationSeconds || 0);

  /** Fade the controls out (after a few seconds idle, even while paused). Stays up for menus, errors and the next-episode card. */
  function hideControls() {
    if (S.destroyed || menuEl || S.dragging || wrap.querySelector('.p-next') || center.querySelector('button')) return;
    const a = document.activeElement;
    if (wrap.contains(a) && a.tagName === 'BUTTON') a.blur(); // back to playback keys: ←/→ seek again
    wrap.classList.remove('show-controls');
  }

  function showControls() {
    wrap.classList.add('show-controls');
    clearTimeout(S.hideTimer);
    S.hideTimer = setTimeout(hideControls, video.paused ? HIDE_PAUSED_MS : HIDE_CONTROLS_MS);
  }

  function toggle() {
    if (video.paused) video.play().catch(() => {});
    else video.pause();
    showControls();
  }

  /** Seek by ±delta seconds. Repeated presses in the same direction go faster, and are applied together. */
  function skip(delta) {
    const now = Date.now();
    const dir = Math.sign(delta);
    S.seekN = S.seekDir === dir && now - S.seekAt < 800 ? S.seekN + 1 : 0;
    S.seekDir = dir;
    S.seekAt = now;
    const d = duration();
    const from = S.pending ?? video.currentTime;
    S.pending = Math.max(0, Math.min(d ? d - 1 : Infinity, from + delta * SEEK_MULT[Math.min(S.seekN, SEEK_MULT.length - 1)]));
    const shown = S.pending - video.currentTime;
    toast(`${fmtTime(S.pending)}  (${shown >= 0 ? '+' : '−'}${Math.round(Math.abs(shown))}s)`);
    clearTimeout(S.seekTimer);
    S.seekTimer = setTimeout(() => { video.currentTime = S.pending; S.pending = null; }, 350);
    showControls();
  }

  function setSpeed(r) {
    video.defaultPlaybackRate = r;
    video.playbackRate = r;
    store.set('rflix.speed', r);
    toast(`Speed ${r}×`);
  }
  function cycleSpeed() {
    const i = SPEEDS.indexOf(video.playbackRate);
    setSpeed(SPEEDS[(i + 1) % SPEEDS.length]);
    showControls();
  }
  function stepSpeed(dir) {
    const i = Math.max(0, SPEEDS.indexOf(video.playbackRate));
    setSpeed(SPEEDS[Math.max(0, Math.min(SPEEDS.length - 1, i + dir))]);
    showControls();
  }

  function toggleFullscreen() {
    if (document.fullscreenElement) document.exitFullscreen?.();
    else wrap.requestFullscreen?.().then(lockLandscape).catch(() => {});
  }

  /** Phones: play sideways. Android Chrome allows the lock in full screen (or an installed app); iOS Safari has no lock. */
  const lockLandscape = () => screen.orientation?.lock?.('landscape').catch(() => {});
  const unlockOrientation = () => { try { screen.orientation?.unlock?.(); } catch { /* not supported */ } };

  /** Show subtitle track `i` (-1 = off) and remember the language for the next title. */
  function setSub(i, { quiet = false } = {}) {
    const subs = S.info?.subtitles || [];
    const tracks = [...video.textTracks];
    tracks.forEach((t, n) => { t.mode = n === i ? 'showing' : 'disabled'; });
    S.sub = i;
    if (!quiet) {
      store.set('rflix.sub', i < 0 ? 'off' : subs[i]?.lang || subs[i]?.label || 'on');
      toast(i < 0 ? 'Subtitles off' : `Subtitles: ${subs[i]?.label}`);
    }
  }
  /** Initial choice: the remembered language (or "off"), else the file's default track, else none. */
  function pickInitialSub(subs) {
    const pref = store.get('rflix.sub', null);
    if (pref === 'off') return -1;
    if (pref) {
      const i = subs.findIndex((x) => x.lang === pref || x.label === pref);
      if (i >= 0) return i;
    }
    return subs.findIndex((x) => x.default);
  }
  function cycleSubs() {
    const n = S.info?.subtitles.length || 0;
    if (!n) return toast('No subtitles for this title');
    const next = S.sub + 1;
    setSub(next < n ? next : -1);
  }
  function setSubSize(cls) {
    wrap.classList.remove('sub-sm', 'sub-md', 'sub-lg');
    wrap.classList.add(`sub-${cls}`);
    store.set('rflix.subsize', cls);
  }
  setSubSize(store.get('rflix.subsize', 'md'));

  /** Switch audio track: Jellyfin has to remux the stream with that track, so reload at the same position. */
  function setAudio(index) {
    const t = S.info?.audioTracks.find((x) => x.index === index);
    if (!t || index === S.audio) return;
    S.audio = index;
    store.set('rflix.audio', t.lang || t.label);
    toast(`Audio: ${t.label}`);
    start(S.pending ?? S.nativePos ?? video.currentTime);
  }

  // ---- the Audio / Subtitles / Speed panel (remote friendly: ↑↓ within a column, ←→ between columns)
  let menuEl = null;
  function closeMenu({ refocus = true } = {}) {
    if (!menuEl) return;
    menuEl.remove();
    menuEl = null;
    if (refocus) bMenu.focus();
  }
  function openMenu(focus = { col: 0, row: -1 }) {
    const info = S.info;
    if (!info) return;
    menuEl?.remove();
    const columns = [];
    const add = (name, items) => items.length && columns.push({ name, items });
    if (info.audioTracks.length > 1) {
      add('Audio', info.audioTracks.map((t) => ({ label: t.label, on: t.index === (S.audio ?? S.defaultAudio), pick: () => { closeMenu(); setAudio(t.index); } })));
    }
    if (info.subtitles.length) {
      add('Subtitles', [
        { label: 'Off', on: S.sub < 0, pick: () => { setSub(-1); openMenu(at()); } },
        ...info.subtitles.map((t, i) => ({ label: t.label, on: S.sub === i, pick: () => { setSub(i); openMenu(at()); } })),
      ]);
      const cur = [...wrap.classList].find((c) => /^sub-(sm|md|lg)$/.test(c))?.slice(4);
      add('Subtitle size', SUB_SIZES.map(([label, cls]) => ({ label, on: cur === cls, pick: () => { setSubSize(cls); openMenu(at()); } })));
    }
    add('Quality', QUALITIES.map(([label, v]) => ({ label, on: String(S.quality) === String(v), pick: () => { closeMenu(); setQuality(v); } })));
    add('Speed', SPEEDS.map((r) => ({ label: r === 1 ? 'Normal' : `${r}×`, on: video.playbackRate === r, pick: () => { setSpeed(r); openMenu(at()); } })));

    const at = () => {
      const a = document.activeElement;
      const col = columns.findIndex((c) => c.btns?.includes(a));
      return { col: Math.max(0, col), row: columns[col]?.btns.indexOf(a) ?? -1 };
    };
    menuEl = h('div', { class: 'p-menu', role: 'dialog', 'aria-label': 'Audio, subtitles and speed' },
      ...columns.map((c) => {
        c.btns = c.items.map((it) =>
          h('button', { class: 'p-opt', role: 'menuitemradio', 'aria-checked': String(it.on), onclick: it.pick }, h('span', { class: 'tick' }, it.on ? icon('check') : null), h('span', null, it.label)));
        return h('div', { class: 'p-col', role: 'menu', 'aria-label': c.name }, h('div', { class: 'p-col-h' }, c.name), ...c.btns);
      }));
    menuEl.columns = columns;
    menuEl.append(h('div', { class: 'p-stat' }, statsText()));
    wrap.append(menuEl);
    const col = columns[Math.min(focus.col, columns.length - 1)];
    const sel = focus.row >= 0 ? focus.row : Math.max(0, col.items.findIndex((x) => x.on));
    col.btns[Math.min(sel, col.btns.length - 1)].focus();
    showControls();
  }
  /** ↑↓ ←→ inside the panel. */
  function menuKey(key) {
    const cols = menuEl.columns;
    const a = document.activeElement;
    let c = cols.findIndex((x) => x.btns.includes(a));
    if (c < 0) c = 0;
    let r = Math.max(0, cols[c].btns.indexOf(a));
    if (key === 'ArrowDown') r = Math.min(cols[c].btns.length - 1, r + 1);
    else if (key === 'ArrowUp') r = Math.max(0, r - 1);
    else {
      const n = c + (key === 'ArrowRight' ? 1 : -1);
      if (n < 0 || n >= cols.length) return;
      c = n;
      r = Math.min(r, cols[c].btns.length - 1);
    }
    cols[c].btns[r].focus();
  }

  /** One plain-English line: what the file is and what is actually being delivered. */
  function statsText() {
    const i = S.info;
    if (!i) return '';
    const src = i.source || {};
    const res = src.height ? `${src.width}×${src.height}` : '';
    const file = [res, src.videoCodec?.toUpperCase(), src.bitDepth > 8 ? `${src.bitDepth}-bit` : '', src.range && src.range !== 'SDR' ? src.range : '', src.videoBitrateMbps ? `${src.videoBitrateMbps} Mbps` : ''].filter(Boolean).join(' · ');
    const how = i.playMethod === 'DirectPlay' ? 'Original quality (direct play)' : i.playMethod === 'DirectStream' ? 'Original video (remuxed)' : `Converted by the server (limit ${i.maxMbps} Mbps)`;
    const why = i.playMethod === 'Transcode' && i.transcodeReasons?.length ? ` — ${i.transcodeReasons.map((r) => r.replace(/([a-z])([A-Z])/g, '$1 $2').toLowerCase()).join(', ')}` : '';
    const fmt = (n) => `${Math.floor(n / 60)}:${String(Math.floor(n % 60)).padStart(2, '0')}`;
    const marks = i.segments?.length
      ? i.segments.map((x) => `${x.type} ${fmt(x.start)}–${fmt(x.end)}`).join(', ')
      : 'none found on the server (add the Intro Skipper plugin to Jellyfin, or name chapters "Intro" and "Credits")';
    return `File: ${file || 'unknown'}\nPlaying: ${how}${why}\nSkip markers: ${marks}\nThis device decodes: ${['H.264', ...detectCaps()].join(', ')}`;
  }

  function setQuality(v) {
    if (String(v) === String(S.quality)) return;
    S.quality = v;
    store.set('rflix.quality', v);
    S.forceTranscode = false;
    toast(`Quality: ${QUALITIES.find(([, x]) => String(x) === String(v))?.[0]}`);
    start(S.pending ?? S.nativePos ?? video.currentTime);
  }

  // ---- Skip Intro / Recap / Credits
  const SEG_LABEL = { intro: 'Skip Intro', recap: 'Skip Recap', outro: 'Skip Credits', credits: 'Skip Credits', preview: 'Skip Preview', commercial: 'Skip' };
  function currentSegment() {
    const t = video.currentTime;
    return (S.info?.segments || []).find((x) => t >= x.start && t < x.end - 1 && (x.type !== 'outro' || x.end - t > 3));
  }
  function skipSegment() {
    const seg = currentSegment();
    if (!seg) return;
    const d = duration();
    if (seg.type === 'outro' && S.info?.next && (!d || seg.end >= d - 5)) return playNext(); // credits run to the end: go straight to the next episode
    video.currentTime = seg.end;
    skipBtn.hidden = true;
  }
  function updateSkip() {
    const seg = currentSegment();
    if (seg) {
      skipBtn.textContent = SEG_LABEL[seg.type] || 'Skip';
      if (skipBtn.hidden) { skipBtn.hidden = false; if (!menuEl && !wrap.contains(document.activeElement)) skipBtn.focus({ preventScroll: true }); }
    } else if (!skipBtn.hidden) {
      if (document.activeElement === skipBtn) skipBtn.blur();
      skipBtn.hidden = true;
    }
  }

  // ---- Episodes panel (jump to another episode without leaving the player)
  async function openEpisodes() {
    const info = S.info;
    if (!info?.seriesId) return;
    menuEl?.remove();
    let seasons;
    try { seasons = (await get(`/api/items/${info.seriesId}/episodes`)).seasons; } catch { return toast('Could not load episodes'); }
    const curSeason = seasons.find((s) => s.episodes.some((e) => e.id === id) || s.episodes.some((e) => e.id === info.next?.id || e.id === info.prev?.id)) || seasons[0];
    const draw = (season, focus) => {
      menuEl?.remove();
      const seasonBtns = seasons.length > 1 ? seasons.map((s) => h('button', { class: 'p-opt', role: 'menuitemradio', 'aria-checked': String(s === season), onclick: () => draw(s, 'season') }, h('span', { class: 'tick' }, s === season ? icon('check') : null), h('span', null, s.name))) : [];
      const epBtns = season.episodes.map((e) => h('button', { class: 'p-opt ep-opt', role: 'menuitem', 'aria-checked': String(e.id === id), disabled: !e.available, onclick: () => { sendStop(); location.replace(`#/watch/${e.id}`); } },
        h('span', { class: 'tick' }, e.id === id ? icon('play') : null),
        h('span', null, `${e.number ?? '•'}. ${e.title}${e.played ? '  ✓' : ''}${e.progress != null && !e.played ? `  (${Math.round(e.progress)}%)` : ''}`)));
      const cols = [];
      if (seasonBtns.length) cols.push({ btns: seasonBtns, head: 'Season' });
      cols.push({ btns: epBtns, head: 'Episodes' });
      menuEl = h('div', { class: 'p-menu p-eps', role: 'dialog', 'aria-label': 'Episodes' },
        ...cols.map((c) => h('div', { class: 'p-col', role: 'menu' }, h('div', { class: 'p-col-h' }, c.head), ...c.btns)));
      menuEl.columns = cols.map((c) => ({ btns: c.btns, items: c.btns }));
      wrap.append(menuEl);
      const target = focus === 'season' && seasonBtns.length ? seasonBtns[seasons.indexOf(season)] : epBtns.find((b) => b.getAttribute('aria-checked') === 'true') || epBtns[0];
      target?.focus();
      target?.scrollIntoView({ block: 'center' });
      showControls();
    };
    draw(curSeason);
  }

  function playPrev() {
    if (!S.info?.prev) return;
    sendStop();
    location.replace(`#/watch/${S.info.prev.id}`);
  }

  function exit() {
    goBack();
  }

  // ---------------------------------------------------------------- loading / failover
  function setCenterMessage(text, actions = []) {
    center.replaceChildren(spinner);
    if (text) center.append(h('p', { class: 'p-msg' }, text));
    if (actions.length) center.append(h('div', { class: 'actions' }, actions));
  }

  function showError(message) {
    wrap.classList.remove('buffering');
    wrap.classList.add('show-controls');
    setCenterMessage(message, [
      h('button', { class: 'btn primary', 'data-autofocus': '', onclick: () => { S.exclude.clear(); S.failovers = 0; S.forceTranscode = false; start(video.currentTime || 0); } }, 'Try again'),
      h('button', { class: 'btn', onclick: exit }, 'Back'),
    ]);
    center.querySelector('button')?.focus();
  }

  /** Fetch a playback plan and attach it. `at` = resume position in seconds (undefined: use saved position). */
  async function start(at) {
    if (S.destroyed) return;
    teardownMedia();
    wrap.classList.add('buffering');
    setCenterMessage('');
    const q = new URLSearchParams();
    if (S.exclude.size) q.set('exclude', [...S.exclude].join(','));
    if (at != null) q.set('start', String(Math.floor(at)));
    if (S.forceTranscode) q.set('transcode', '1');
    if (S.audio !== undefined && S.audio !== S.defaultAudio) q.set('audio', String(S.audio));
    if (S.quality !== 'auto') q.set('quality', String(S.quality));
    const caps = window.RflixNative ? String(window.RflixNative.caps() || '').split(',').filter(Boolean) : detectCaps();
    if (caps.length) q.set('caps', caps.join(','));
    let info;
    try {
      info = await get(`/api/play/${id}?${q}`);
      // First load of a title: if the viewer's usual audio language isn't the file's default, pick it
      // (one extra request, then it plays the right track from the start).
      if (!S.audioChecked) {
        S.audioChecked = true;
        S.defaultAudio = info.audioTracks.find((t) => t.default)?.index;
        const pref = store.get('rflix.audio', null);
        const want = pref && info.audioTracks.find((t) => t.lang === pref || t.label === pref);
        if (want && !want.default) {
          S.audio = want.index;
          q.set('audio', String(want.index));
          info = await get(`/api/play/${id}?${q}`);
        }
      }
    } catch (err) {
      // The server's message says which server is offline (or what went wrong); show it as it is.
      if (!S.destroyed) showError(`${err.message}${/[.!?]$/.test(err.message) ? '' : '.'}`);
      return;
    }
    if (S.destroyed) return;
    S.info = info;
    S.started = false;
    S.stopped = false;
    title.textContent = info.title;
    sub.textContent = info.subtitle || '';
    bNext.hidden = !info.next;
    bPrev.hidden = !info.prev;
    bEps.hidden = !info.seriesId;
    S.nextDismissed = false;
    S.nextCard?.remove();
    S.nextCard = null;
    skipBtn.hidden = true;
    closeMenu({ refocus: false });
    if (window.RflixNative) { startNative(info); return; }
    attach(info, info.startSeconds);
    if (info.startSeconds > 0 && at == null) {
      toast(`Resuming from ${fmtTime(info.startSeconds)}`, { label: 'Start over', fn: () => { video.currentTime = 0; } });
    }
    setupMediaSession(info);
  }

  /**
   * Android TV app: hand the stream to the native ExoPlayer screen (hardware decoding of everything the TV
   * supports, surround passthrough). It reports progress itself and calls back here when it closes.
   */
  function startNative(info) {
    wrap.classList.remove('buffering');
    setCenterMessage('Playing on this TV…');
    window.__rflixNativeDone = (r) => {
      window.__rflixNativeDone = null;
      if (S.destroyed) return;
      S.nativePos = r.positionSeconds || 0;
      if (r.error) return onFailure(`native ${r.error}`);
      if (r.reloadQuality != null) return setQuality(r.reloadQuality === 'auto' ? 'auto' : Number(r.reloadQuality));
      if (r.reloadAudio != null) return setAudio(r.reloadAudio);
      if (r.nextId) return void location.replace(`#/watch/${r.nextId}`);
      if (r.prevId) return void location.replace(`#/watch/${r.prevId}`);
      exit();
    };
    const subPref = store.get('rflix.sub', null);
    window.RflixNative.play(JSON.stringify({
      ...info,
      id, quality: S.quality,
      nextId: info.next?.id || '', prevId: info.prev?.id || '',
      audioLang: store.get('rflix.audio', '') || '',
      subLang: subPref === 'off' ? 'off' : subPref || '',
    }));
  }

  function attach(info, startAt) {
    for (const s of info.subtitles) {
      video.append(h('track', { kind: 'subtitles', label: s.label, srclang: s.lang || 'und', src: s.url }));
    }
    setSub(pickInitialSub(info.subtitles), { quiet: true });

    const seekOnReady = () => video.addEventListener('loadedmetadata', () => { if (startAt > 0) video.currentTime = startAt; }, { once: true });
    if (info.mode === 'hls') {
      if (window.Hls?.isSupported()) {
        const hls = new Hls({
          startPosition: startAt > 0 ? startAt : -1,
          maxBufferLength: 40, maxMaxBufferLength: 90, maxBufferSize: 60 * 1000 * 1000, backBufferLength: 20, // enough runway for high-bitrate video, still modest for TVs/phones
          enableWorker: true,
        });
        S.hls = hls;
        let mediaRecoveries = 0;
        const recent = []; // the last few hls.js errors (fatal or not), for the error message
        hls.on(Hls.Events.ERROR, (_, data) => {
          recent.push(`${data.details}${data.reason ? ` "${String(data.reason).slice(0, 60)}"` : ''}`);
          if (recent.length > 3) recent.shift();
          if (!data.fatal) return;
          if (data.type === Hls.ErrorTypes.MEDIA_ERROR && mediaRecoveries++ < 2) return hls.recoverMediaError();
          // Last resort for decoding problems: let the browser's own HLS player (built into Android Chrome
          // and Safari) have a go, since it may accept a stream that the script-based player cannot.
          if (data.type === Hls.ErrorTypes.MEDIA_ERROR && !S.triedNative && video.canPlayType('application/vnd.apple.mpegurl')) {
            S.triedNative = true;
            hls.destroy();
            S.hls = null;
            video.src = info.url;
            seekOnReady();
            toast('Trying the browser\'s own video player…');
            video.play().catch(() => {});
            return;
          }
          // What the playlist promised and what went wrong: this is what to report if playback fails.
          const lvl = hls.levels?.[0];
          const codecs = lvl?.attrs?.CODECS || [lvl?.videoCodec, lvl?.audioCodec].filter(Boolean).join(',');
          onFailure(`hls ${data.type}: ${recent.join('; ')}${codecs ? `; codecs ${codecs}` : ''}`);
        });
        hls.loadSource(info.url);
        hls.attachMedia(video);
      } else if (video.canPlayType('application/vnd.apple.mpegurl')) {
        video.src = info.url; // Safari / iOS play HLS natively
        seekOnReady();
      } else {
        showError('This browser cannot play HLS video.');
        return;
      }
    } else {
      video.src = info.url;
      seekOnReady();
    }
    video.play().catch(() => { /* autoplay blocked: user presses play */ });
  }

  function teardownMedia() {
    S.hls?.destroy();
    S.hls = null;
    video.querySelectorAll('track').forEach((t) => t.remove());
    video.pause();
    video.removeAttribute('src');
    video.load(); // closes the proxied connection so the Pi and Jellyfin stop sending
  }

  /** Ask the stream URL what is wrong, so the error says more than "failed". */
  async function explain(url) {
    try {
      const r = await fetch(url, { headers: { Range: 'bytes=0-1' }, signal: AbortSignal.timeout(25000) });
      if (r.ok) {
        r.body?.cancel();
        return 'The server sent the video, but this browser could not play its format.';
      }
      let msg = '';
      try { msg = (await r.json()).error; } catch { /* not JSON */ }
      return msg ? `The server said: ${msg}.` : `The server answered with an error (${r.status}).`;
    } catch (err) {
      return err.name === 'TimeoutError' ? 'The server took too long to start the video.' : 'The server could not be reached.';
    }
  }

  /** Something broke: retry as a transcode, then try the other server. */
  async function onFailure(why) {
    if (S.destroyed || S.recovering) return;
    S.recovering = true;
    const pos = S.nativePos ?? (video.currentTime || S.info?.startSeconds || 0);
    try {
      // Is the server itself down? Then skip the "transcode instead" step and go straight to the other copy.
      const serverDown = await get('/api/status')
        .then((s) => s.servers[S.info?.serverIndex]?.online === false)
        .catch(() => false);
      // How many OTHER servers hold a copy? (the id lists every copy: "<slot><id>-<slot><id>")
      const otherCopies = id.split('-').length - 1 - S.exclude.size;
      if (S.info?.playMethod === 'DirectPlay' && !S.forceTranscode && !serverDown) {
        S.forceTranscode = true; // maybe the browser can't decode the original file
        toast('Switching to a compatible stream…');
      } else if (S.failovers < 2 && S.info && otherCopies > 0) {
        S.failovers++;
        S.forceTranscode = false;
        S.exclude.add(S.info.serverIndex);
        S.audio = undefined; // stream indexes differ between files: re-pick by language on the other copy
        S.audioChecked = false;
        toast(`Trying another server… (${why})`);
      } else {
        // Nowhere left to go. Say what actually happened instead of a vague "not reachable".
        const detail = S.info ? await explain(S.info.url) : '';
        // The bracket is the technical reason (browser error code, delivery method): useful when reporting a problem.
        showError(`Couldn't play this${S.info ? ` from ${S.info.serverName}` : ''}. ${detail} [${why}${S.info ? `, ${S.info.playMethod}/${S.info.mode}` : ''}]`.trim());
        return;
      }
      await start(pos);
    } finally {
      S.recovering = false;
    }
  }

  // ---------------------------------------------------------------- progress reporting
  function report(event, { beacon = false } = {}) {
    const info = S.info;
    if (!info || (event !== 'start' && !S.started)) return;
    const body = JSON.stringify({
      uid: id, event,
      positionSeconds: Math.max(0, video.currentTime || 0),
      durationSeconds: duration(),
      playSessionId: info.playSessionId, serverIndex: info.serverIndex, mediaSourceId: info.mediaSourceId,
      playMethod: info.playMethod, paused: video.paused,
      title: info.title || '', subtitle: info.subtitle || '', // shown to the admin under Watching
    });
    if (beacon && navigator.sendBeacon) navigator.sendBeacon('/api/progress', new Blob([body], { type: 'application/json' }));
    else {
      fetch('/api/progress', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body, keepalive: true })
        .then((r) => (r.status === 200 && event !== 'stop' ? r.json() : null))
        .then((answer) => { if (answer?.stop) stoppedByAdmin(); })
        .catch(() => {});
    }
  }

  /** The administrator ended this stream (Admin > Watching): say so, then leave the player. */
  function stoppedByAdmin() {
    video.pause();
    setCenterMessage('This stream was stopped by the administrator.', [h('button', { class: 'btn primary', onclick: exit }, 'Close')]);
  }

  function sendStop(opts) {
    if (!S.started || S.stopped) return;
    S.stopped = true;
    report('stop', opts);
  }

  // ---------------------------------------------------------------- next episode
  function playNext() {
    if (!S.info?.next) return;
    sendStop();
    // replace, so Back from the next episode returns to the title page, not the previous episode
    location.replace(`#/watch/${S.info.next.id}`);
  }

  /** The "Next episode" card. `auto` = playback has ended: count down and play. Otherwise it is an early offer (credits). */
  function showNextCard(auto) {
    const next = S.info.next;
    S.nextCard?.remove();
    clearInterval(S.nextTimer);
    let left = NEXT_COUNTDOWN_S;
    const label = h('span', null, auto ? `Next episode in ${left}s` : 'Up next');
    const card = h('div', { class: 'p-next' },
      h('div', null, label),
      h('div', { class: 'p-sub' }, next.title),
      h('div', { class: 'actions' },
        h('button', { class: 'btn primary', 'data-autofocus': '', onclick: playNext }, icon('play'), 'Play now'),
        h('button', { class: 'btn', onclick: () => { clearInterval(S.nextTimer); card.remove(); S.nextCard = null; S.nextDismissed = true; if (auto) exit(); } }, auto ? 'Close' : 'Watch credits')));
    S.nextCard = card;
    wrap.append(card);
    wrap.classList.add('show-controls');
    if (auto || !wrap.contains(document.activeElement) || document.activeElement === skipBtn) card.querySelector('button').focus();
    if (auto) {
      S.nextTimer = setInterval(() => {
        left--;
        label.textContent = `Next episode in ${left}s`;
        if (left <= 0) { clearInterval(S.nextTimer); playNext(); }
      }, 1000);
    }
  }

  /** Offer the next episode as the credits start: at the "outro" marker if Jellyfin has one, else near the end. */
  function maybeOfferNext() {
    if (!S.info?.next || S.nextCard || S.nextDismissed) return;
    const d = duration();
    if (!d || video.paused) return;
    const outro = (S.info.segments || []).find((x) => x.type === 'outro' && x.end >= d - 8);
    const at = outro ? outro.start : d - NEXT_EARLY_S;
    if (video.currentTime >= at && d > 120) showNextCard(false);
  }

  // ---------------------------------------------------------------- media events
  const on = (target, ev, fn, opts) => { target.addEventListener(ev, fn, opts); disposers.push(() => target.removeEventListener(ev, fn, opts)); };
  const disposers = [];

  on(video, 'playing', () => {
    wrap.classList.remove('buffering', 'loading');
    if (!S.started) {
      S.started = true;
      report('start');
      clearInterval(S.reportTimer);
      S.reportTimer = setInterval(() => !video.paused && report('progress'), REPORT_EVERY_MS);
    }
    requestWakeLock();
  });
  on(video, 'waiting', () => wrap.classList.add('buffering'));
  on(video, 'canplay', () => wrap.classList.remove('buffering'));
  on(video, 'pause', () => { setIcon(bPlay, 'play'); showControls(); report('progress'); });
  on(video, 'play', () => { setIcon(bPlay, 'pause'); showControls(); });
  on(video, 'seeked', () => report('progress'));
  on(video, 'ratechange', () => {
    const r = video.playbackRate;
    bSpeed.querySelector('span').textContent = `${r}×`;
  });
  on(video, 'volumechange', () => {
    setIcon(bMute, video.muted || video.volume === 0 ? 'mute' : 'volume');
    store.set('rflix.volume', video.volume);
    store.set('rflix.muted', video.muted);
  });
  on(video, 'timeupdate', () => {
    const d = duration();
    time.textContent = `${fmtTime(video.currentTime)} / ${fmtTime(d)}`;
    if (!S.dragging && d) seek.value = String(Math.round((video.currentTime / d) * 1000));
    fillSeek();
    updateSkip();
    maybeOfferNext();
  });
  on(video, 'ended', () => {
    sendStop();
    if (S.info?.next && !S.nextDismissed) showNextCard(true);
    else exit();
  });
  on(video, 'error', () => onFailure(`media error ${video.error?.code ?? ''}`));
  on(seek, 'pointerdown', () => { S.dragging = true; });
  on(seek, 'input', () => { const d = duration(); if (d) video.currentTime = (Number(seek.value) / 1000) * d; fillSeek(); });
  on(seek, 'change', () => { S.dragging = false; });
  on(video, 'click', toggle);
  on(video, 'dblclick', toggleFullscreen);
  on(wrap, 'pointermove', showControls);
  on(wrap, 'pointerdown', (e) => { showControls(); if (menuEl && !menuEl.contains(e.target) && !bMenu.contains(e.target)) closeMenu({ refocus: false }); });
  on(window, 'pagehide', () => sendStop({ beacon: true }));
  on(document, 'visibilitychange', () => { if (document.visibilityState === 'hidden') report('progress', { beacon: true }); });

  // ---------------------------------------------------------------- keyboard / remote
  /**
   * Two modes. "Playback" (nothing focused): ←/→ seek, Enter/Space pause, ↑/↓ open the controls.
   * "Controls" (a button focused): ←/→ move between buttons, Enter presses, ↓ or Esc leaves them.
   * Also: j/l ±10 s (repeat to go faster), m mute, f fullscreen, c cycle subtitles, a audio/subtitles panel,
   * < > speed, p/n previous/next episode, and TV media keys (Menu/Info also open the panel).
   */
  function onKey(e) {
    if (e.ctrlKey || e.metaKey || e.altKey) return;
    const a = document.activeElement;
    const inControls = wrap.contains(a) && a.tagName === 'BUTTON' && a !== skipBtn;
    const key = e.key;
    const code = e.keyCode;
    let handled = true;

    if (menuEl) {
      // Panel open: it owns the keys. Back closes it (not the player).
      if (key === 'Escape' || key === 'BrowserBack' || key === 'GoBack' || key === 'XF86Back' || code === 10009 || code === 461 || key === 'Backspace') closeMenu();
      else if (key.startsWith('Arrow')) menuKey(key);
      else if (key === 'Enter' || key === ' ') handled = false; // the focused option handles it
      else handled = false;
      if (handled) { e.preventDefault(); e.stopImmediatePropagation(); }
      showControls();
      return;
    }

    if (key === 'Escape' || key === 'BrowserBack' || key === 'GoBack' || key === 'XF86Back' || code === 10009 || code === 461 || key === 'Backspace') {
      if (inControls && key === 'Escape') a.blur();
      else exit();
    } else if ((key === 'Enter' || key === ' ') && inControls) {
      handled = false; // the focused button handles it natively
    } else if (key === 'Enter' && !skipBtn.hidden && !inControls) {
      skipSegment();
    } else if (key === ' ' || key === 'Enter' || key === 'k' || key === 'MediaPlayPause' || key === 'MediaPlay' || key === 'MediaPause' || code === 415 || code === 19 || code === 179) {
      if (code === 415 && !video.paused) { /* play key while playing: ignore */ } else if (code === 19 && video.paused) { /* pause key while paused */ } else toggle();
    } else if (key === 'ArrowLeft' || key === 'ArrowRight') {
      const dir = key === 'ArrowRight' ? 1 : -1;
      if (inControls) {
        const vis = controls.filter((b) => !b.hidden);
        const i = vis.indexOf(a) + dir;
        if (vis[i]) vis[i].focus();
      } else skip(dir * SEEK_S);
    } else if (key === 'ArrowUp' || key === 'ArrowDown') {
      showControls();
      if (!inControls) bPlay.focus();
      else if (key === 'ArrowDown') a.blur();
    } else if (key === 'j' || key === 'MediaRewind' || code === 412) skip(-SEEK_S);
    else if (key === 'l' || key === 'MediaFastForward' || code === 417) skip(SEEK_S);
    else if (key === 'm') video.muted = !video.muted;
    else if (key === 'f') toggleFullscreen();
    else if (key === 'c') cycleSubs();
    else if (key === 'i') toast(statsText().replace('\n', '  |  '));
    else if (key === 'a' || key === 's' || key === 'ContextMenu' || key === 'Info' || code === 82) openMenu();
    else if (key === '>' || key === '.') stepSpeed(1);
    else if (key === '<' || key === ',') stepSpeed(-1);
    else if (key === 'p' || key === 'MediaTrackPrevious') playPrev();
    else if (key === 'n' || key === 'MediaTrackNext') playNext();
    else handled = false;

    if (handled) {
      e.preventDefault();
      e.stopImmediatePropagation();
    }
    if (handled || key.startsWith('Arrow')) showControls();
  }
  on(document, 'keydown', onKey, true); // capture: runs before the global navigation handler

  // ---------------------------------------------------------------- wake lock + media session
  async function requestWakeLock() {
    try {
      if (!S.wakeLock && navigator.wakeLock) {
        S.wakeLock = await navigator.wakeLock.request('screen');
        S.wakeLock.addEventListener('release', () => { S.wakeLock = null; });
      }
    } catch { /* not allowed: fine */ }
  }

  function setupMediaSession(info) {
    if (!('mediaSession' in navigator)) return;
    try {
      navigator.mediaSession.metadata = new MediaMetadata({ title: info.title, artist: info.subtitle || '' });
      navigator.mediaSession.setActionHandler('play', () => video.play());
      navigator.mediaSession.setActionHandler('pause', () => video.pause());
      navigator.mediaSession.setActionHandler('seekbackward', () => skip(-SEEK_S));
      navigator.mediaSession.setActionHandler('seekforward', () => skip(SEEK_S));
      navigator.mediaSession.setActionHandler('nexttrack', info.next ? playNext : null);
    } catch { /* unsupported action */ }
  }

  // ---------------------------------------------------------------- go
  showControls();
  start();
  // Open full screen straight away where the browser allows it (a click just started this page).
  if (!IN_APP) {
    lockLandscape(); // works straight away in an installed app
    if (document.fullscreenEnabled && !document.fullscreenElement) wrap.requestFullscreen?.().then(lockLandscape).catch(() => {});
    // Still upright (iPhone, or the browser refused): say so once instead of leaving a tiny picture.
    setTimeout(() => {
      if (!S.destroyed && matchMedia('(orientation: portrait) and (max-width: 700px)').matches) toast('Rotate your phone for a bigger picture');
    }, 1200);
  }
  on(document, 'fullscreenchange', () => { if (document.fullscreenElement) lockLandscape(); else unlockOrientation(); });

  return () => {
    S.destroyed = true;
    sendStop();
    clearInterval(S.reportTimer);
    clearInterval(S.nextTimer);
    clearTimeout(S.hideTimer);
    clearTimeout(S.seekTimer);
    disposers.forEach((d) => d());
    teardownMedia();
    S.wakeLock?.release().catch(() => {});
    if (document.fullscreenElement) document.exitFullscreen?.().catch(() => {});
    unlockOrientation();
    if ('mediaSession' in navigator) navigator.mediaSession.metadata = null;
    document.body.classList.remove('in-player');
  };
}
