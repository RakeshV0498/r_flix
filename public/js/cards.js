/** Shared UI pieces: title cards, horizontally scrolling rows, grids and loading skeletons. */
import { h } from './util.js';
import { img, hrefFor, post } from './api.js';
import { icon } from './icons.js';

/** A stable hue (0-359) from a title, so a card without artwork still gets its own colour. */
export function hueOf(text) {
  let n = 0;
  for (const ch of String(text)) n = (n * 31 + ch.charCodeAt(0)) % 360;
  return n;
}

/**
 * One title card.
 * @param {object} item  card JSON from the backend
 * @param {'poster'|'landscape'} kind
 * @param {{play?:boolean}} [opts] play: clicking a movie starts it (used by Continue Watching)
 */
export function card(item, kind, { play = false } = {}) {
  const src = kind === 'poster' ? img(item.id, 'Primary', 300) : img(item.id, item.type === 'Episode' ? 'Primary' : 'Landscape', 600);
  const picture = h('img', { src, alt: '', loading: 'lazy', decoding: 'async' });
  // No artwork? Drop the broken image and let the coloured title tile show through.
  picture.addEventListener('error', () => picture.remove());

  const fallback = h('div', { class: 'fallback' }, item.title);
  fallback.style.setProperty('--h', String(hueOf(item.title))); // CSSOM is allowed by our CSP; inline attributes are not
  const thumb = h('div', { class: 'thumb' }, fallback, picture);
  if (item.progress != null) thumb.append(h('div', { class: 'bar' }, bar(item.progress)));
  if (!item.available) thumb.append(h('span', { class: 'chip off' }, 'Offline'));
  if (item.available) thumb.append(markButton(item));
  // Shown on hover/focus: the rating and, for titles on several servers, which ones.
  const info = [item.rating ? h('span', { class: 'chip rate' }, `★ ${item.rating}`) : null, item.servers.length > 1 ? h('span', { class: 'chip srv' }, item.servers.join(' + ')) : null].filter(Boolean);
  if (info.length) thumb.append(h('div', { class: 'thumb-info' }, info));

  return h(
    'a',
    {
      class: `card ${kind}${item.available ? '' : ' unavailable'}`,
      href: hrefFor(item, { play }),
      title: [item.title, item.subtitle, item.year].filter(Boolean).join(' · '),
    },
    thumb,
    h('div', { class: 'card-title' }, item.title),
    item.subtitle ? h('div', { class: 'card-sub' }, item.subtitle) : item.year ? h('div', { class: 'card-sub' }, String(item.year)) : null,
  );
}

/**
 * A small tick on the artwork: mark this title watched / unwatched without opening it. Touch screens always
 * show it (there is no hover); it is left out of keyboard/remote focus order (the title page has the same option).
 * The home page redraws afterwards so Continue Watching and Next Up update.
 */
function markButton(item) {
  let on = !!item.played;
  const b = h('button', { class: 'mark-btn', type: 'button', tabindex: '-1' });
  const draw = () => {
    b.replaceChildren(icon('check'));
    const text = on ? 'Mark as unwatched' : 'Mark as watched';
    b.title = text;
    b.setAttribute('aria-label', text);
    b.setAttribute('aria-pressed', String(on));
    b.classList.toggle('on', on);
  };
  draw();
  b.addEventListener('click', async (ev) => {
    ev.preventDefault();
    ev.stopPropagation(); // do not open the title
    b.disabled = true;
    try {
      await post('/api/watched', { uids: [item.id], watched: !on });
      on = !on;
      item.played = on;
      draw();
      dispatchEvent(new CustomEvent('rflix:refresh'));
    } catch (err) {
      b.title = err.message;
      b.classList.add('failed');
      setTimeout(() => b.classList.remove('failed'), 2000);
    }
    b.disabled = false;
  });
  return b;
}

function bar(pct) {
  const fill = h('i');
  fill.style.width = `${Math.max(2, Math.min(100, pct))}%`;
  return fill;
}

/** A titled, horizontally scrolling row with mouse arrows (keyboard/touch scroll natively). */
export function row({ title, items, kind, more, play }) {
  const track = h('div', { class: 'track' }, items.map((it) => card(it, kind, { play })));
  const scrollBy = (dir) => track.scrollBy({ left: dir * track.clientWidth * 0.85, behavior: 'smooth' });
  return h(
    'section',
    { class: 'row', 'aria-label': title },
    h('div', { class: 'row-head' }, h('h2', null, title), more ? h('a', { class: 'more', href: more }, 'See all ›') : null),
    h(
      'div',
      { class: 'row-wrap' },
      h('button', { class: 'arrow prev', tabindex: '-1', 'aria-hidden': 'true', onclick: () => scrollBy(-1) }, '‹'),
      track,
      h('button', { class: 'arrow next', tabindex: '-1', 'aria-hidden': 'true', onclick: () => scrollBy(1) }, '›'),
    ),
  );
}

export function grid(items, kind = 'poster') {
  return h('div', { class: 'grid' }, items.map((it) => card(it, kind)));
}

// ------------------------------------------------------------------ loading skeletons
// Shimmering placeholders shaped like the page that is about to appear, instead of a plain "Loading…".

const skelCards = (n) => Array.from({ length: n }, () => h('div', { class: 'skel skel-card' }));

/** Home: a hero block and two rows of cards. */
export function skeletonHome() {
  return h('div', { 'aria-busy': 'true', 'aria-label': 'Loading your library' },
    h('div', { class: 'skel skel-hero' }),
    h('div', { class: 'skel skel-line' }), h('div', { class: 'skel-row' }, skelCards(8)),
    h('div', { class: 'skel skel-line' }), h('div', { class: 'skel-row' }, skelCards(8)));
}

/** Browse / search: a heading and a grid of cards. */
export function skeletonGrid() {
  return h('div', { class: 'grid', 'aria-busy': 'true' }, skelCards(12));
}
