/** Watch history: everything this person has finished, newest first, with a way to take a title back out. */
import { h } from './util.js';
import { get, post } from './api.js';
import { card, skeletonGrid } from './cards.js';

const when = (ms) => {
  if (!ms) return '';
  const days = Math.floor((Date.now() - ms) / 86_400_000);
  return days <= 0 ? 'Today' : days === 1 ? 'Yesterday' : days < 30 ? `${days} days ago` : new Date(ms).toLocaleDateString();
};

export async function mount(root) {
  const ctl = new AbortController();
  const body = h('div', null, skeletonGrid());
  root.replaceChildren(h('div', { class: 'page' }, h('h1', null, 'Watch history'), body));
  try {
    const { items } = await get('/api/history', { signal: ctl.signal });
    if (!items.length) {
      body.replaceChildren(h('p', { class: 'empty' }, 'Nothing here yet. Titles you finish (or mark as watched) will show up here.'));
      return;
    }
    const grid = h('div', { class: 'grid' }, items.map(entry));
    body.replaceChildren(h('p', { class: 'muted' }, 'A show is listed once, with the day you last finished an episode of it. “Remove” marks it as not watched.'), grid);
  } catch (err) {
    if (err.name !== 'AbortError') body.replaceChildren(h('p', { class: 'error' }, err.message));
  }
  return () => ctl.abort();

  function entry(item) {
    const remove = h('button', { class: 'btn small', type: 'button' }, 'Remove');
    const wrap = h('div', { class: 'hist-item' }, card(item, 'poster'), h('div', { class: 'hist-when' }, when(item.watchedAt)), remove);
    remove.addEventListener('click', async () => {
      remove.disabled = true;
      try {
        await post('/api/watched', { uids: [item.id], watched: false });
        wrap.remove();
        if (!body.querySelector('.hist-item')) body.replaceChildren(h('p', { class: 'empty' }, 'Nothing here yet.'));
      } catch (err) {
        remove.disabled = false;
        remove.textContent = 'Could not remove';
        setTimeout(() => { remove.textContent = 'Remove'; }, 2500);
      }
    });
    return wrap;
  }
}
