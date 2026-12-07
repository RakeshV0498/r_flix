/** Movies / Shows grid with genre + sort filters and incremental loading. */
import { h } from './util.js';
import { get } from './api.js';
import { grid, skeletonGrid } from './cards.js';

const SORTS = [['added', 'Recently added'], ['name', 'A–Z'], ['zname', 'Z–A'], ['year', 'Newest'], ['oldest', 'Oldest'], ['rating', 'Top rated']];
const STATUSES = [['', 'All'], ['unwatched', 'Unwatched'], ['inprogress', 'In progress'], ['watched', 'Watched']];
const PAGE = 60;

const TITLES = { movies: 'Movies', shows: 'TV Shows', cartoons: 'Cartoons', anime: 'Anime' };

export async function mount(root, { category, lang = '' }) {
  const state = { genre: '', lang, status: '', sort: 'added', offset: 0, total: 0, busy: false };
  let alive = true;
  const heading = h('h1', null, TITLES[category] || 'Library');
  const langPills = h('div', { class: 'pills', role: 'group', 'aria-label': 'Language' });
  const statusPills = h('div', { class: 'pills', role: 'group', 'aria-label': 'Watch status' });
  const sortPills = h('div', { class: 'pills', role: 'group', 'aria-label': 'Sort' });
  const genrePills = h('div', { class: 'pills', role: 'group', 'aria-label': 'Genre' });
  const results = h('div', null, skeletonGrid());
  const more = h('button', { class: 'btn', hidden: true, onclick: () => loadPage() }, 'Load more');
  root.replaceChildren(h('div', { class: 'page' }, heading, langPills, statusPills, sortPills, genrePills, results, h('div', null, more)));

  const pill = (label, pressed, onclick) => h('button', { class: 'pill-btn', 'aria-pressed': String(pressed), onclick }, label);

  let languages = [];
  function drawPills(genres) {
    // Language first: it is how most people choose what to watch. Hidden when everything is in one language.
    langPills.hidden = languages.length < 2;
    langPills.replaceChildren(
      pill('All languages', !state.lang, () => { state.lang = ''; reset(); }),
      ...languages.map((l) => pill(`${l.name} · ${l.count}`, state.lang === l.name, () => { state.lang = l.name; reset(); })),
    );
    statusPills.replaceChildren(...STATUSES.map(([k, label]) => pill(label, state.status === k, () => { state.status = k; reset(); })));
    sortPills.replaceChildren(...SORTS.map(([k, label]) => pill(label, state.sort === k, () => { state.sort = k; reset(); })));
    genrePills.replaceChildren(
      pill('All genres', !state.genre, () => { state.genre = ''; reset(); }),
      ...genres.map((g) => pill(g, state.genre === g, () => { state.genre = g; reset(); })),
    );
  }

  let genres = [];
  function reset() {
    state.offset = 0;
    results.replaceChildren();
    drawPills(genres);
    loadPage();
  }

  async function loadPage() {
    if (state.busy || !alive) return;
    state.busy = true;
    more.hidden = true;
    try {
      const q = new URLSearchParams({ category, sort: state.sort, offset: state.offset, limit: PAGE });
      if (state.lang) q.set('lang', state.lang);
      if (state.genre) q.set('genre', state.genre);
      if (state.status) q.set('status', state.status);
      const d = await get(`/api/browse?${q}`);
      if (!alive) return;
      if (!genres.length) { genres = d.genres; languages = d.languages || []; drawPills(genres); }
      state.total = d.total;
      if (state.offset === 0) results.replaceChildren(); // first page: clear the loading skeleton
      if (state.offset === 0 && !d.items.length) results.append(h('p', { class: 'empty' }, state.status === 'unwatched' ? 'Nothing unwatched here. You are all caught up.' : 'Nothing here.'));
      else results.append(grid(d.items));
      state.offset += d.items.length;
      more.hidden = state.offset >= state.total;
    } catch (err) {
      results.append(h('p', { class: 'error' }, err.message));
    } finally {
      state.busy = false;
    }
  }

  // Load the next page automatically when the button scrolls into view; the button stays as a fallback.
  const io = 'IntersectionObserver' in window ? new IntersectionObserver((e) => e[0].isIntersecting && !more.hidden && loadPage(), { rootMargin: '400px' }) : null;
  io?.observe(more);

  await loadPage();
  return () => {
    alive = false;
    io?.disconnect();
  };
}
