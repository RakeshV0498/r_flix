/**
 * Search: results across the merged catalogue, plus an on-screen keyboard so it works with a TV remote
 * (arrow keys move over the keys, OK types). A physical keyboard works too, in the box at the top.
 */
import { h, debounce } from './util.js';
import { get } from './api.js';
import { grid, skeletonGrid } from './cards.js';
import { reportForm } from './report.js';

const KEYS = [...'abcdefghijklmnopqrstuvwxyz0123456789'];
const IN_APP = /rflix-androidtv/.test(navigator.userAgent);

export async function mount(root, { q: initial }) {
  let q = initial;
  let ctl = null;

  // inputmode=none: on the TV app the system keyboard would pop up over the page; our own keys replace it.
  const box = h('input', { type: 'search', class: 'osk-box', placeholder: 'Search titles', 'aria-label': 'Search titles', autocomplete: 'off', value: q, ...(IN_APP ? { inputmode: 'none' } : {}) });
  const key = (label, onclick, cls = '', aria = label) => h('button', { type: 'button', class: `osk-key ${cls}`, 'aria-label': aria, onclick }, label);
  const keyboard = h('div', { class: 'osk', role: 'group', 'aria-label': 'On-screen keyboard' },
    ...KEYS.map((c) => key(c.toUpperCase(), () => set(q + c), '', c)),
    key('Space', () => set(`${q} `), 'wide', 'Space'),
    key('⌫', () => set(q.slice(0, -1)), 'wide', 'Delete'),
    key('Clear', () => set(''), 'wide', 'Clear'));
  const results = h('div', { class: 'osk-results' });
  root.replaceChildren(h('div', { class: 'page search-page' }, h('div', { class: 'osk-side' }, box, keyboard), results));

  const nav = document.getElementById('search');
  const run = debounce(async () => {
    ctl?.abort();
    const term = q.trim();
    if (!term) {
      results.replaceChildren(h('p', { class: 'empty' }, 'Type to search your library.'));
      return;
    }
    ctl = new AbortController();
    results.replaceChildren(h('h1', null, `Results for “${term}”`), skeletonGrid());
    try {
      const { items } = await get(`/api/search?q=${encodeURIComponent(term)}`, { signal: ctl.signal });
      const ask = h('div', { class: 'request-box' });
      const askBtn = h('button', { class: 'btn', type: 'button', onclick: () => { askBtn.hidden = true; ask.replaceChildren(reportForm({ request: true, title: term })); } }, items.length ? 'Not what you wanted? Request a title' : 'Request this title');
      results.replaceChildren(h('h1', null, `Results for “${term}”`), items.length ? grid(items) : h('p', { class: 'empty' }, 'No matching titles.'), h('div', { class: 'request-row' }, askBtn), ask);
    } catch (err) {
      if (err.name !== 'AbortError') results.replaceChildren(h('p', { class: 'error' }, err.message));
    }
  }, 350);

  /** Change the text everywhere: the box, the top bar, the address (without adding history entries). */
  function set(next) {
    q = next.replace(/^\s+/, '').slice(0, 100);
    if (box.value !== q) box.value = q;
    if (nav.value !== q) nav.value = q;
    history.replaceState(null, '', q.trim() ? `#/search/${encodeURIComponent(q.trim())}` : '#/search');
    run();
  }
  const onQuery = (e) => { if (e.detail !== q) set(e.detail); };
  addEventListener('rflix:query', onQuery);
  box.addEventListener('input', () => set(box.value));

  nav.value = q;
  if (q.trim()) run();
  else results.replaceChildren(h('p', { class: 'empty' }, 'Type to search your library.'));
  // Remote: start on the keyboard. Keyboard/mouse: start in the text box.
  (document.body.classList.contains('using-keys') || IN_APP ? keyboard.querySelector('button') : box).focus({ preventScroll: true });

  return () => { ctl?.abort(); removeEventListener('rflix:query', onQuery); };
}
