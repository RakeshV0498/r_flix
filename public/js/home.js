/** Home: hero banner + rows (Continue Watching, Recently Added, Movies, TV Shows, genres). */
import { h, fmtRuntime } from './util.js';
import { get, img } from './api.js';
import { row, skeletonHome } from './cards.js';
import { icon } from './icons.js';

/** Rating, year, age rating, length and genres as small glass tags. */
export function metaLine(item) {
  return h(
    'div',
    { class: 'meta' },
    item.rating ? h('span', { class: 'match' }, `★ ${item.rating}`) : null,
    item.year ? h('span', null, String(item.year)) : null,
    item.officialRating ? h('span', { class: 'pill' }, item.officialRating) : null,
    item.runtime ? h('span', null, fmtRuntime(item.runtime)) : null,
    item.type === 'Series' ? h('span', null, 'Series') : null,
    item.genres.slice(0, 3).map((g) => h('span', null, g)),
  );
}

const SLIDE_MS = 8000;

/** One slide: backdrop, logo/title, facts and the Play / More info buttons. */
function slide(item, i) {
  const playHref = item.type === 'Movie' ? `#/watch/${item.id}` : `#/title/${item.id}?play=1`;
  const backdrop = h('img', { class: 'hero-img', src: img(item.id, 'Backdrop', 1280), alt: '', decoding: 'async', ...(i > 0 ? { loading: 'lazy' } : {}) });
  backdrop.addEventListener('error', () => backdrop.remove());
  const title = h('h1', { class: 'hero-title' }, item.title);
  let heading = title;
  // Prefer the title's logo artwork; fall back to plain text if it fails to load.
  if (item.logo) {
    const logo = h('img', { class: 'hero-logo', src: img(item.id, 'Logo', 500), alt: item.title });
    logo.addEventListener('error', () => logo.replaceWith(title));
    heading = logo;
  }
  const where = item.servers?.length ? ` · ${item.servers.join(' + ')}` : '';
  return h(
    'div',
    { class: 'hero-slide', 'aria-roledescription': 'slide', 'aria-label': item.title },
    backdrop,
    h(
      'div',
      { class: 'hero-body' },
      h('span', { class: 'eyebrow' }, `New ${item.type === 'Series' ? 'show' : 'movie'}${where}`),
      h('div', null, heading),
      metaLine(item),
      h('p', { class: 'hero-text' }, item.overview),
      h('div', { class: 'actions' },
        h('a', { class: 'btn primary', href: playHref, ...(i === 0 ? { 'data-autofocus': '' } : {}) }, icon('play'), 'Play'),
        h('a', { class: 'btn', href: `#/title/${item.id}` }, icon('info'), 'More info')),
    ),
  );
}

/**
 * Home carousel: the newest titles from every server. Advances by itself every few seconds; pauses while
 * you hover or focus anything in it; the dots at the bottom are focusable (←/→ on a remote switches slide).
 * @returns {{el: HTMLElement, stop: () => void}}
 */
function carousel(items) {
  const slides = items.map(slide);
  const dots = items.map((it, i) => h('button', { class: 'hero-dot', type: 'button', 'aria-label': `Show ${it.title}`, onclick: () => show(i), onfocus: () => show(i, { user: true }) }));
  const el = h('section', { class: 'hero', 'aria-label': 'Recently added', 'aria-roledescription': 'carousel' }, ...slides,
    items.length > 1 ? h('div', { class: 'hero-dots', role: 'group', 'aria-label': 'Choose slide' }, ...dots) : null);
  let cur = -1;
  let timer = null;
  let paused = false;

  function show(i) {
    if (i === cur) return;
    cur = (i + items.length) % items.length;
    slides.forEach((sl, n) => {
      const on = n === cur;
      sl.classList.toggle('active', on);
      sl.inert = !on; // inactive slides take no focus and are hidden from assistive tech
    });
    dots.forEach((d, n) => d.setAttribute('aria-current', String(n === cur)));
    restart();
  }
  function restart() {
    clearInterval(timer);
    if (items.length > 1 && !paused) timer = setInterval(() => !document.hidden && show(cur + 1), SLIDE_MS);
  }
  const hold = (v) => { paused = v; restart(); };
  el.addEventListener('mouseenter', () => hold(true));
  el.addEventListener('mouseleave', () => hold(el.contains(document.activeElement)));
  el.addEventListener('focusin', () => hold(true));
  el.addEventListener('focusout', (e) => { if (!el.contains(e.relatedTarget)) hold(false); });
  show(0);
  return { el, stop: () => clearInterval(timer) };
}

export async function mount(root) {
  root.replaceChildren(skeletonHome());
  let alive = true;
  let hero = null;

  async function load(initial) {
    try {
      const data = await get('/api/home');
      if (!alive) return;
      if (!initial) {
        // A server came or went: refresh quietly, keeping scroll position.
        const y = scrollY;
        draw(data);
        scrollTo(0, y);
      } else draw(data);
    } catch (err) {
      if (initial && alive) root.replaceChildren(h('div', { class: 'page' }, h('p', { class: 'error' }, err.message)));
    }
  }

  function draw(data) {
    const frag = document.createDocumentFragment();
    hero?.stop();
    hero = null;
    const slides = data.carousel?.length ? data.carousel : data.featured ? [data.featured] : [];
    if (slides.length) { hero = carousel(slides); frag.append(hero.el); }
    const rows = h('div', { class: `rows${slides.length ? '' : ' no-hero'}` });
    for (const r of data.rows) rows.append(row({ ...r, play: r.id === 'continue' || r.id.startsWith('nextup') }));
    if (!data.rows.length) rows.append(h('div', { class: 'page' }, h('p', { class: 'empty' }, 'No titles found yet. Is a Jellyfin server reachable and does the configured user have libraries?')));
    frag.append(rows);
    root.replaceChildren(frag);
  }

  const onStatus = () => load(false);
  addEventListener('statuschange', onStatus);
  addEventListener('rflix:refresh', onStatus); // a card was marked watched/unwatched
  await load(true);
  return () => {
    alive = false;
    hero?.stop();
    removeEventListener('statuschange', onStatus);
    removeEventListener('rflix:refresh', onStatus);
  };
}
