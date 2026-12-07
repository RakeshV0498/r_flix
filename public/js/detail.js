/** Title page: details, play/resume, and (for series) seasons + episodes. */
import { h, fmtRuntime, fmtTime } from './util.js';
import { get, put, del, img, post } from './api.js';
import { metaLine } from './home.js';
import { icon } from './icons.js';
import { row } from './cards.js';
import { reportForm } from './report.js';

/** Which episode should "Play" start? In-progress first, then first unwatched, else the first. */
export function pickEpisode(flat) {
  const resume = flat.find((e) => e.progress != null && !e.played);
  const next = resume || flat.find((e) => !e.played && e.season !== 0) || flat.find((e) => !e.played);
  return { ep: next || flat[0], resuming: !!resume, rewatch: !next };
}

export async function mount(root, { id, query, season }) {
  root.replaceChildren(h('div', { 'aria-busy': 'true' }, h('div', { class: 'skel skel-hero' })));
  let d;
  try {
    d = await get(`/api/items/${id}`);
  } catch (err) {
    root.replaceChildren(h('div', { class: 'page' }, h('p', { class: 'error' }, err.message)));
    return;
  }

  let seasons = [];
  let playHref = `#/watch/${id}`;
  let playLabel = d.resumeSeconds > 0 ? `Resume · ${fmtTime(d.resumeSeconds)}` : 'Play';

  if (d.type === 'Series') {
    try {
      seasons = (await get(`/api/items/${id}/episodes`)).seasons;
    } catch (err) {
      root.replaceChildren(h('div', { class: 'page' }, h('h1', null, d.title), h('p', { class: 'error' }, err.message)));
      return;
    }
    const flat = seasons.flatMap((s) => s.episodes);
    if (flat.length) {
      const { ep, resuming } = pickEpisode(flat);
      playHref = `#/watch/${ep.id}`;
      playLabel = `${resuming ? 'Resume' : 'Play'} S${ep.season}:E${ep.number ?? '?'}`;
      // Hero "Play" on a series lands here with ?play=1: jump straight into the episode.
      // Replace the URL first so Back returns to a normal title page instead of re-triggering autoplay.
      if (query.get('play') === '1' && ep.available) {
        history.replaceState(null, '', `#/title/${id}`);
        location.hash = playHref.slice(1);
        return;
      }
    }
  }

  const reportBox = h('div', { class: 'report-box' });
  // After a watched/unwatched change, rebuild the page in place (same scroll position, same season).
  let shownSeason = season;
  const again = async () => {
    const y = scrollY;
    await mount(root, { id, query: new URLSearchParams(), season: shownSeason });
    scrollTo(0, y);
  };

  const backdrop = h('img', { class: 'hero-img', src: img(id, 'Backdrop', 1280), alt: '' });
  backdrop.addEventListener('error', () => backdrop.remove());
  const poster = h('img', { src: img(id, 'Primary', 400), alt: '' });
  poster.addEventListener('error', () => poster.remove());

  const canPlay = d.available && (d.type === 'Movie' || seasons.length);
  const facts = [
    d.directors.length ? h('div', { class: 'facts' }, h('b', null, 'Director: '), d.directors.join(', ')) : null,
    d.cast.length ? h('div', { class: 'facts' }, h('b', null, 'Cast: '), d.cast.map((c) => c.name).join(', ')) : null,
    d.studios.length ? h('div', { class: 'facts' }, h('b', null, 'Studio: '), d.studios.join(', ')) : null,
    d.servers.length ? h('div', { class: 'facts' }, h('b', null, 'Available on: '), d.servers.join(' + ')) : null,
  ];

  const hero = h(
    'section',
    { class: 'detail-hero' },
    backdrop,
    h(
      'div',
      { class: 'detail-body' },
      h('div', { class: 'detail-poster' }, h('div', { class: 'thumb' }, poster)),
      h(
        'div',
        { class: 'detail-text' },
        h('h1', null, d.title),
        d.tagline ? h('p', { class: 'tagline' }, d.tagline) : null,
        metaLine(d),
        h('p', { class: 'overview' }, d.overview),
        h('div', { class: 'actions' },
          canPlay ? h('a', { class: 'btn primary', href: playHref, 'data-autofocus': '' }, icon('play'), playLabel) : h('button', { class: 'btn', disabled: true }, 'Unavailable'),
          listButton(id, d.inList),
          canPlay ? watchedButton([id], d.type === 'Series' ? flatAll(seasons).length > 0 && flatAll(seasons).every((e) => e.played) : d.played, again) : null,
          h('a', { class: 'btn', href: '#/', onclick: (e) => { e.preventDefault(); history.back(); } }, icon('back'), 'Back'),
          reportToggle(id, d.title)),
        reportBox,
        d.available ? null : h('p', { class: 'notice' }, 'The server holding this title is offline right now.'),
        ...facts,
      ),
    ),
  );

  const parts = [hero];
  let cleanup;
  if (seasons.length) {
    const list = h('div', { class: 'ep-list' });
    const pills = h('div', { class: 'pills', role: 'group', 'aria-label': 'Seasons' });
    const heading = h('h2', null, 'Episodes');
    const flat = seasons.flatMap((s) => s.episodes);
    let current = season ?? (Number.isInteger(Number(query.get('season'))) && query.get('season') !== '' ? Number(query.get('season')) : undefined) ?? pickEpisode(flat).ep?.season ?? seasons[0].number;
    if (!seasons.some((s) => s.number === current)) current = seasons[0].number;

    const draw = () => {
      pills.replaceChildren(
        ...seasons.map((s) => h('button', { class: 'pill-btn', 'aria-pressed': String(s.number === current), onclick: () => { current = s.number; shownSeason = current; draw(); } }, s.name)),
      );
      const season = seasons.find((s) => s.number === current);
      list.replaceChildren(...season.episodes.map((e) => episode(e, again)));
      seasonMark.replaceChildren(watchedButton(season.episodes.map((e) => e.id), season.episodes.every((e) => e.played), again, { small: true, noun: 'season' }));
    };
    const seasonMark = h('div', { class: 'season-mark' });
    shownSeason = current;
    parts.push(h('section', { class: 'episodes' }, h('div', { class: 'ep-top' }, heading, seasonMark), pills, list));
    draw();
  }
  root.replaceChildren(...parts);
  // "More like this" arrives after the page is already usable.
  get(`/api/items/${id}/similar`).then(({ items }) => {
    if (items.length && root.isConnected) root.append(h('div', { class: 'rows more-like' }, row({ title: 'More like this', items, kind: 'poster' })));
  }).catch(() => { /* optional */ });
  return cleanup;
}

/** "Report a problem": opens the small form just below the buttons (see report.js). */
function reportToggle(uid, title) {
  const b = h('button', { class: 'btn', type: 'button', 'aria-expanded': 'false' }, 'Report a problem');
  b.addEventListener('click', () => {
    const box = b.closest('.detail-text')?.querySelector('.report-box');
    if (!box) return;
    const open = b.getAttribute('aria-expanded') === 'true';
    b.setAttribute('aria-expanded', String(!open));
    box.replaceChildren(...(open ? [] : [reportForm({ title, uid, onDone: () => b.setAttribute('aria-expanded', 'false') })]));
  });
  return b;
}

/** "+ My List" / "✓ In My List" toggle. Updates at once and rolls back if the server says no. */
function listButton(id, initial) {
  let on = !!initial;
  const label = h('span', null);
  const b = h('button', { class: 'btn', type: 'button', 'aria-pressed': String(on) }, label);
  const draw = () => {
    b.querySelector('svg')?.remove();
    b.prepend(icon(on ? 'check' : 'plus'));
    label.textContent = on ? 'In My List' : 'My List';
    b.setAttribute('aria-pressed', String(on));
  };
  draw();
  b.addEventListener('click', async () => {
    on = !on;
    draw();
    b.disabled = true;
    try {
      await (on ? put : del)(`/api/mylist/${id}`);
    } catch {
      on = !on;
      draw();
    }
    b.disabled = false;
    b.focus();
  });
  return b;
}

function episode(e, again) {
  const pic = h('img', { src: img(e.id, 'Primary', 400), alt: '', loading: 'lazy', decoding: 'async' });
  pic.addEventListener('error', () => pic.remove());
  const thumb = h('div', { class: 'ep-thumb' }, pic);
  if (e.progress != null) {
    const fill = h('i');
    fill.style.width = `${Math.max(2, e.progress)}%`;
    thumb.append(h('div', { class: 'bar' }, fill));
  }
  const link = h(
    'a',
    { class: `ep${e.available ? '' : ' unavailable'}`, href: `#/watch/${e.id}` },
    h('div', { class: 'ep-n' }, e.number != null ? String(e.number) : '•'),
    thumb,
    h('div', null,
      h('div', { class: 'ep-head' }, h('span', null, e.title), h('span', null, fmtRuntime(e.runtime))),
      h('div', { class: 'ep-overview' }, e.overview)),
  );
  return h('div', { class: 'ep-row' }, link, watchedButton([e.id], e.played, again, { round: true, noun: 'episode' }));
}

/**
 * "Mark as watched / unwatched" toggle for one or more titles (a series cascades to its episodes on
 * Jellyfin). Saves for the signed-in person only, on every server that has the title.
 */
function watchedButton(uids, initial, after, { round = false, small = false, noun = '' } = {}) {
  let on = !!initial;
  const label = h('span', null);
  const b = h('button', { class: `btn mark${round ? ' round' : ''}${small ? ' small' : ''}${on ? ' on' : ''}`, type: 'button' }, round ? null : label);
  const draw = () => {
    b.querySelector('svg')?.remove();
    b.prepend(icon('check'));
    const text = `Mark ${noun ? `${noun} ` : ''}as ${on ? 'unwatched' : 'watched'}`;
    label.textContent = text;
    b.title = text;
    b.setAttribute('aria-label', text);
    b.setAttribute('aria-pressed', String(on));
    b.classList.toggle('on', on);
  };
  draw();
  b.addEventListener('click', async (ev) => {
    ev.preventDefault();
    ev.stopPropagation();
    b.disabled = true;
    try {
      await post('/api/watched', { uids, watched: !on });
      on = !on;
      draw();
      b.disabled = false;
      await after?.();
    } catch (err) {
      label.textContent = round ? '' : 'Could not update';
      b.title = err.message;
      b.disabled = false;
      setTimeout(draw, 2500);
    }
  });
  return b;
}

const flatAll = (seasons) => seasons.flatMap((s) => s.episodes);
