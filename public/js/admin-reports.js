/** Admin → Reports: problems and title requests sent by viewers. */
import { h } from './util.js';
import { get, put, del } from './api.js';
import { date, notice } from './ui.js';

export async function mount(root) {
  let filter = 'open';
  const note = notice();
  const list = h('div');
  const pills = h('div', { class: 'pills', role: 'group', 'aria-label': 'Show' });
  root.replaceChildren(h('p', { class: 'muted' }, 'Sent from the title page (“Report a problem”) and the search page (“Request a title”).'), pills, note.el, list);

  async function load() {
    const { reports } = await get(`/api/admin/reports?status=${filter}`);
    pills.replaceChildren(...[['open', 'Open'], ['resolved', 'Resolved'], ['', 'All']].map(([k, label]) =>
      h('button', { class: 'pill-btn', type: 'button', 'aria-pressed': String(filter === k), onclick: () => { filter = k; load().catch((e) => note.show(e.message, 'error')); } }, label)));
    if (!reports.length) {
      list.replaceChildren(h('p', { class: 'empty' }, filter === 'open' ? 'No open reports.' : 'Nothing here.'));
      return;
    }
    list.replaceChildren(...reports.map((r) => h('section', { class: `panel report${r.status === 'resolved' ? ' off' : ''}` },
      h('h3', null, r.title, r.uid ? h('a', { class: 'small', href: `#/title/${r.uid}` }, '  open title ›') : null),
      h('p', { class: 'muted small' }, `${r.kindLabel} · ${r.user} · ${date(r.createdAt)}${r.status === 'resolved' ? ' · resolved' : ''}`),
      r.note ? h('p', null, r.note) : null,
      h('div', { class: 'btn-row' },
        h('button', { class: 'btn small', type: 'button', onclick: async () => { await put(`/api/admin/reports/${r.id}`, { status: r.status === 'open' ? 'resolved' : 'open' }); load(); } }, r.status === 'open' ? 'Mark resolved' : 'Reopen'),
        h('button', { class: 'btn small', type: 'button', onclick: async () => { await del(`/api/admin/reports/${r.id}`); load(); } }, 'Delete')))));
  }
  await load();
}
