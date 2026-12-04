/** My List page: the titles this person saved, newest first. */
import { h } from './util.js';
import { get } from './api.js';
import { grid, skeletonGrid } from './cards.js';

export async function mount(root) {
  const ctl = new AbortController();
  root.replaceChildren(h('div', { class: 'page' }, h('h1', null, 'My List'), skeletonGrid()));
  try {
    const { items } = await get('/api/mylist', { signal: ctl.signal });
    root.replaceChildren(
      h('div', { class: 'page' }, h('h1', null, 'My List'),
        items.length
          ? grid(items)
          : h('p', { class: 'empty' }, 'Nothing here yet. Open a movie or show and choose “My List” to save it for later.')),
    );
    root.querySelector('.card')?.setAttribute('data-autofocus', '');
  } catch (err) {
    if (err.name !== 'AbortError') root.replaceChildren(h('div', { class: 'page' }, h('p', { class: 'error' }, err.message)));
  }
  return () => ctl.abort();
}
