/**
 * Library organisation that Jellyfin does not give us directly: which LANGUAGE a title is in, and which
 * CATEGORY it belongs to (Movies, TV Shows, Cartoons, Anime). Pure functions over the slim item
 * (see catalogue.js `slim`), so they are cheap and easy to test.
 *
 * Language is decided from, in order of trust:
 *   1. something you set on purpose: a Jellyfin tag ("Malayalam" or "lang:ml") or a folder/library name containing the language
 *   2. the language of the file's audio track (first audio stream)
 *   3. the script of the original title (Malayalam, Tamil, Hindi, Japanese, Korean letters ...)
 *   4. the production country (Japan, South Korea, USA ...), only where that implies one language
 * and otherwise "Other".
 */

/** ISO 639-1 / 639-2 codes -> display name. */
const CODES = {
  en: 'English', eng: 'English', ml: 'Malayalam', mal: 'Malayalam', ta: 'Tamil', tam: 'Tamil', te: 'Telugu', tel: 'Telugu',
  hi: 'Hindi', hin: 'Hindi', kn: 'Kannada', kan: 'Kannada', bn: 'Bengali', ben: 'Bengali', mr: 'Marathi', mar: 'Marathi',
  pa: 'Punjabi', pan: 'Punjabi', ja: 'Japanese', jpn: 'Japanese', ko: 'Korean', kor: 'Korean', zh: 'Chinese', zho: 'Chinese', chi: 'Chinese',
  cmn: 'Chinese', yue: 'Chinese', es: 'Spanish', spa: 'Spanish', fr: 'French', fra: 'French', fre: 'French', de: 'German', deu: 'German', ger: 'German',
  it: 'Italian', ita: 'Italian', pt: 'Portuguese', por: 'Portuguese', ru: 'Russian', rus: 'Russian', th: 'Thai', tha: 'Thai',
  tr: 'Turkish', tur: 'Turkish', ar: 'Arabic', ara: 'Arabic', id: 'Indonesian', ind: 'Indonesian', ur: 'Urdu', urd: 'Urdu',
};
export const LANGUAGE_NAMES = [...new Set(Object.values(CODES))];

const SCRIPTS = [
  [/[ഀ-ൿ]/, 'Malayalam'], [/[஀-௿]/, 'Tamil'], [/[ఀ-౿]/, 'Telugu'], [/[ಀ-೿]/, 'Kannada'],
  [/[ঀ-৿]/, 'Bengali'], [/[਀-੿]/, 'Punjabi'], [/[ऀ-ॿ]/, 'Hindi'],
  [/[぀-ヿ]/, 'Japanese'], [/[가-힯]/, 'Korean'], [/[一-鿿]/, 'Chinese'],
  [/[฀-๿]/, 'Thai'], [/[؀-ۿ]/, 'Arabic'], [/[Ѐ-ӿ]/, 'Russian'],
];

const COUNTRIES = {
  japan: 'Japanese', 'south korea': 'Korean', korea: 'Korean', china: 'Chinese', taiwan: 'Chinese', 'hong kong': 'Chinese',
  'united states of america': 'English', 'united states': 'English', usa: 'English', 'united kingdom': 'English', australia: 'English', canada: 'English', ireland: 'English',
  france: 'French', germany: 'German', italy: 'Italian', spain: 'Spanish', mexico: 'Spanish', argentina: 'Spanish', brazil: 'Portuguese', portugal: 'Portuguese',
  russia: 'Russian', thailand: 'Thai', turkey: 'Turkish', indonesia: 'Indonesian',
};

const word = (text, name) => new RegExp(`(^|[^a-z])${name}($|[^a-z])`, 'i').test(text);

/** @param {{tags?:string[], path?:string, audioLangs?:string[], origTitle?:string, countries?:string[]}} it */
export function languageOf(it) {
  // 1. deliberate: tag "lang:ml" / "Malayalam", or a folder/library named after the language
  for (const t of it.tags || []) {
    const m = /^(?:lang(?:uage)?\s*[:=]\s*)?(.+)$/i.exec(String(t).trim());
    const v = m?.[1].trim().toLowerCase();
    if (v && CODES[v] && (v.length > 3 || /^lang/i.test(t))) return CODES[v];
    const name = LANGUAGE_NAMES.find((n) => n.toLowerCase() === v);
    if (name) return name;
  }
  if (it.path) {
    const p = it.path.replace(/\\/g, '/').toLowerCase();
    const hit = LANGUAGE_NAMES.find((n) => word(p, n.toLowerCase()));
    if (hit) return hit;
  }
  // 2. what you actually hear
  for (const l of it.audioLangs || []) {
    const name = CODES[String(l).toLowerCase()];
    if (name) return name;
  }
  // 3. the letters of the original title
  const ot = it.origTitle || '';
  for (const [re, name] of SCRIPTS) if (re.test(ot)) return name;
  // 4. where it was made
  for (const c of it.countries || []) {
    const name = COUNTRIES[String(c).toLowerCase()];
    if (name) return name;
  }
  return 'Other';
}

export const CATEGORIES = [
  { id: 'movies', label: 'Movies' },
  { id: 'shows', label: 'TV Shows' },
  { id: 'cartoons', label: 'Cartoons' },
  { id: 'anime', label: 'Anime' },
];

/**
 * Anime: genre/tag/folder says so, or it is animation in Japanese.
 * Cartoons: other animation (genre, tag or folder "cartoon(s)"/"kids animation").
 * Otherwise Movies or TV Shows by type.
 */
export function categoryOf(it) {
  const genres = (it.genres || []).map((g) => g.toLowerCase());
  const tags = (it.tags || []).map((t) => String(t).toLowerCase());
  const path = (it.path || '').replace(/\\/g, '/').toLowerCase();
  const animated = genres.includes('animation') || tags.includes('animation') || tags.includes('cartoon');
  if (genres.includes('anime') || tags.includes('anime') || word(path, 'anime') || (animated && languageOf(it) === 'Japanese')) return 'anime';
  if (animated || tags.includes('cartoons') || word(path, 'cartoons?')) return 'cartoons';
  return it.type === 'Series' ? 'shows' : 'movies';
}
