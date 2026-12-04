/**
 * Inline SVG icons (no icon font, no network). Each is a 24x24 drawing that takes its colour from the
 * surrounding text (currentColor), so buttons and themes can recolour them with plain CSS.
 *   icon('play')  ->  an <svg> element
 */
const NS = 'http://www.w3.org/2000/svg';

// [filled?, markup]. Filled shapes use fill; the rest are 2px rounded strokes.
const ICONS = {
  play: [true, '<polygon points="7 4 20 12 7 20 7 4"/>'],
  pause: [true, '<rect x="6" y="4" width="4.5" height="16" rx="1.4"/><rect x="13.5" y="4" width="4.5" height="16" rx="1.4"/>'],
  info: [false, '<circle cx="12" cy="12" r="10"/><line x1="12" y1="16" x2="12" y2="12"/><line x1="12" y1="8" x2="12.01" y2="8"/>'],
  back: [false, '<line x1="19" y1="12" x2="5" y2="12"/><polyline points="12 19 5 12 12 5"/>'],
  rewind: [false, '<polyline points="1 4 1 10 7 10"/><path d="M3.51 15a9 9 0 1 0 2.13-9.36L1 10"/>'],
  forward: [false, '<polyline points="23 4 23 10 17 10"/><path d="M20.49 15a9 9 0 1 1-2.12-9.36L23 10"/>'],
  next: [true, '<polygon points="5 4 15 12 5 20 5 4"/><rect x="17.5" y="4" width="2.5" height="16" rx="1"/>'],
  episodes: [false, '<rect x="3" y="4" width="18" height="4" rx="1.2"/><rect x="3" y="10" width="18" height="4" rx="1.2"/><rect x="3" y="16" width="18" height="4" rx="1.2"/>'],
  plus: [false, '<line x1="12" y1="5" x2="12" y2="19"/><line x1="5" y1="12" x2="19" y2="12"/>'],
  prev: [true, '<polygon points="19 4 9 12 19 20 19 4"/><rect x="4" y="4" width="2.5" height="16" rx="1"/>'],
  audio: [false, '<path d="M4 6h16a1 1 0 0 1 1 1v9a1 1 0 0 1-1 1h-8l-5 4v-4H4a1 1 0 0 1-1-1V7a1 1 0 0 1 1-1z"/><line x1="8" y1="10" x2="16" y2="10"/><line x1="8" y1="13" x2="13" y2="13"/>'],
  speed: [false, '<path d="M4.9 19a9 9 0 1 1 14.2 0"/><line x1="12" y1="13" x2="16.5" y2="8.5"/><circle cx="12" cy="13" r="1.2"/>'],
  check: [false, '<polyline points="4 12 10 18 20 6"/>'],
  volume: [false, '<polygon points="11 5 6 9 2 9 2 15 6 15 11 19 11 5"/><path d="M15.54 8.46a5 5 0 0 1 0 7.07"/><path d="M19.07 4.93a10 10 0 0 1 0 14.14"/>'],
  mute: [false, '<polygon points="11 5 6 9 2 9 2 15 6 15 11 19 11 5"/><line x1="23" y1="9" x2="17" y2="15"/><line x1="17" y1="9" x2="23" y2="15"/>'],
  captions: [false, '<rect x="2" y="5" width="20" height="14" rx="3"/><path d="M10 10a2 2 0 1 0 0 4"/><path d="M17 10a2 2 0 1 0 0 4"/>'],
  fullscreen: [false, '<path d="M8 3H5a2 2 0 0 0-2 2v3m18 0V5a2 2 0 0 0-2-2h-3m0 18h3a2 2 0 0 0 2-2v-3M3 16v3a2 2 0 0 0 2 2h3"/>'],
  star: [true, '<polygon points="12 2 15.1 8.6 22 9.6 17 14.5 18.2 21.5 12 18.2 5.8 21.5 7 14.5 2 9.6 8.9 8.6 12 2"/>'],
};

/** @param {keyof typeof ICONS} name */
export function icon(name) {
  const [filled, markup] = ICONS[name];
  const svg = document.createElementNS(NS, 'svg');
  svg.setAttribute('viewBox', '0 0 24 24');
  svg.setAttribute('aria-hidden', 'true');
  svg.setAttribute('focusable', 'false');
  if (filled) svg.setAttribute('fill', 'currentColor');
  else {
    svg.setAttribute('fill', 'none');
    svg.setAttribute('stroke', 'currentColor');
    svg.setAttribute('stroke-width', '2');
    svg.setAttribute('stroke-linecap', 'round');
    svg.setAttribute('stroke-linejoin', 'round');
  }
  // The markup above is a fixed constant in this file (never user data), so innerHTML is safe here.
  svg.innerHTML = markup;
  return svg;
}

/** Replace a button's icon in place (used for play/pause and mute toggles). */
export function setIcon(button, name) {
  const old = button.querySelector('svg');
  const fresh = icon(name);
  if (old) old.replaceWith(fresh);
  else button.prepend(fresh);
}
