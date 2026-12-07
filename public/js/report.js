/**
 * "Report a problem" / "Request a title": one small form shared by the title page and the search page.
 * Goes to the administrator (Admin > Reports); nothing is sent outside r_flix.
 */
import { h } from './util.js';
import { get, post } from './api.js';
import { field, notice } from './ui.js';

/**
 * @param {{ request?: boolean, title?: string, uid?: string, onDone?: () => void }} opts
 *   request: a "please add this title" form (asks for the name) instead of a problem report about `title`
 */
export function reportForm({ request = false, title = '', uid = null, onDone } = {}) {
  const note = notice();
  const kind = h('select', { 'aria-label': 'What is wrong?' });
  const name = h('input', { type: 'text', maxlength: '120', placeholder: 'Title name (and year, if you know it)', value: title });
  const text = h('textarea', { rows: '3', maxlength: '500', placeholder: request ? 'Anything that helps find it: year, language, season…' : 'Anything that helps: which episode, what you saw…' });
  const send = h('button', { class: 'btn primary', type: 'submit' }, request ? 'Send request' : 'Send report');

  if (!request) {
    get('/api/reports/kinds')
      .then(({ kinds }) => kind.replaceChildren(...kinds.filter((k) => k.id !== 'request').map((k) => h('option', { value: k.id }, k.label))))
      .catch(() => kind.replaceChildren(h('option', { value: 'other' }, 'Something else')));
  }

  const form = h('form', { class: 'report-form panel', novalidate: true },
    h('h3', null, request ? 'Request a title' : 'Report a problem'),
    request ? field('What would you like added?', name) : field('What is wrong?', kind),
    field('Details (optional)', text),
    note.el, send);
  form.addEventListener('submit', async (e) => {
    e.preventDefault();
    send.disabled = true;
    note.clear();
    try {
      const r = await post('/api/reports', { kind: request ? 'request' : kind.value, title: request ? name.value : title, uid, note: text.value });
      form.replaceChildren(h('p', { class: 'notice-line ok' }, r.duplicate ? 'You already sent this one. The administrator will see it.' : 'Thanks! The administrator has been told.'));
      onDone?.();
    } catch (err) {
      note.show(err.message, 'error');
      send.disabled = false;
    }
  });
  return form;
}
