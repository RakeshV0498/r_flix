/** Admin → Watching: who is watching what right now, and a way to end a stream. */
import { h } from './util.js';
import { get, post } from './api.js';
import { fmtTime } from './util.js';
import { notice } from './ui.js';

export async function mount(root) {
  const note = notice();
  const box = h('div');
  root.replaceChildren(h('p', { class: 'muted' }, 'Streams that reported progress in the last minute. “Stop” ends a stream within about 15 seconds.'), note.el, box);

  async function load() {
    const { sessions } = await get('/api/admin/watching');
    if (!sessions.length) {
      box.replaceChildren(h('p', { class: 'empty' }, 'Nobody is watching right now.'));
      return;
    }
    box.replaceChildren(
      h('table', { class: 'table' },
        h('thead', null, h('tr', null, ['Who', 'Watching', 'Where', 'How', 'Position', ''].map((t) => h('th', null, t)))),
        h('tbody', null, sessions.map((s) => h('tr', null,
          h('td', null, s.userName),
          h('td', null, s.title || 'Unknown title', s.subtitle ? h('div', { class: 'muted small' }, s.subtitle) : null),
          h('td', null, s.serverName),
          h('td', null, { DirectPlay: 'Direct play', DirectStream: 'Remuxed', Transcode: 'Converted' }[s.playMethod] || s.playMethod, s.paused ? ' · paused' : ''),
          h('td', null, `${fmtTime(s.positionSeconds)}${s.durationSeconds ? ` / ${fmtTime(s.durationSeconds)}` : ''}`),
          h('td', null, s.stopping
            ? h('span', { class: 'muted' }, 'Stopping…')
            : h('button', { class: 'btn small', type: 'button', onclick: async (e) => {
              e.currentTarget.disabled = true;
              try { await post('/api/admin/watching/stop', { key: s.key }); note.show('Told the player to stop.'); } catch (err) { note.show(err.message, 'error'); }
              load().catch(() => {});
            } }, 'Stop')))))));
  }
  await load();
  const timer = setInterval(() => load().catch(() => {}), 5000);
  return () => clearInterval(timer);
}
