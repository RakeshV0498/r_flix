/**
 * Recommendation rows for the home page. Everything is computed from data r_flix already has:
 * the merged catalogue (genres, ratings) and each person's Jellyfin watch history. Nothing is
 * stored, nothing leaves the Pi, and the maths is deliberately simple so a Pi 3B+ never notices.
 *
 *   "Because you watched X"  titles sharing genres with what you finished most recently
 *   "Top picks for you"      unwatched titles scored by the genres you watch most (recent plays count more)
 *   "Trending on r_flix"     what other people on this r_flix watched in the last 30 days
 */
import { cleanId } from './ids.js';

const HISTORY_TTL = 60_000; // a person's own history: fresh enough that finishing an episode shows up quickly
const TREND_TTL = 10 * 60_000; // everyone's history: a slower-moving aggregate
const TREND_DAYS = 30;
const MAX_TREND_USERS = 25;
const MIN_ROW = 4; // a row shorter than this looks broken, so it is left out
const BECAUSE_MAX = 12; // keeps "Because you watched" short so "Top picks" still has titles left
const CACHE_MAX = 60;
const DECAY = 0.96; // each older play counts a little less than the one after it

export class Recommender {
  /** @param {import('./catalogue.js').Catalogue} catalogue */
  constructor(catalogue) {
    this.cat = catalogue;
    /** Replaced by the app: returns every enabled r_flix user with its Jellyfin mapping. */
    this.allUsers = () => [];
    this.cache = new Map(); // identity -> { at, data }
    this.trendCache = new Map(); // viewer identity -> { at, list }
  }

  // ------------------------------------------------------------------ history

  /** Who this is on Jellyfin, so people sharing one account (or none) share one history fetch. */
  identity(user) {
    const map = user?.map || {};
    const keys = Object.keys(map).sort();
    return keys.length ? keys.map((k) => `${k}=${map[k]}`).join(',') : 'shared';
  }

  /**
   * Titles this person has finished, newest first: [{ group, last }]. Episodes count for their series.
   * One request per reachable server; servers that fail simply contribute nothing.
   */
  async history(user) {
    const id = this.identity(user);
    const hit = this.cache.get(id);
    if (hit && Date.now() - hit.at < HISTORY_TTL) return hit.data;

    const cat = this.cat;
    const per = await Promise.allSettled(
      cat.reg.list().map(async (srv) => {
        if (srv.online === false) return [];
        const items = await srv.history(cat.jfUser(user, srv.index));
        return items.map((it) => ({ slot: srv.index, it }));
      }),
    );
    const best = new Map(); // uid -> { group, last }
    for (const r of per) {
      if (r.status !== 'fulfilled') continue;
      for (const { slot, it } of r.value) {
        const ref = it.Type === 'Episode' ? it.SeriesId : it.Id;
        const group = ref && cat.byServerId.get(`${slot}:${cleanId(ref)}`);
        if (!group) continue;
        const last = Date.parse(it.UserData?.LastPlayedDate) || 0;
        const cur = best.get(group.uid);
        if (!cur || last > cur.last) best.set(group.uid, { group, last });
      }
    }
    const data = [...best.values()].sort((a, b) => b.last - a.last);
    this.remember(id, data);
    return data;
  }

  remember(id, data) {
    this.cache.set(id, { at: Date.now(), data });
    while (this.cache.size > CACHE_MAX) this.cache.delete(this.cache.keys().next().value); // oldest first
  }

  // --------------------------------------------------------------------- rows

  /** @returns {Promise<{id:string,title:string,groups:object[]}[]>} rows to show, best first */
  async rows(user, { limit = 30 } = {}) {
    await this.cat.ensureLoaded();
    const hist = await this.history(user);
    const watched = new Set(hist.map((h) => h.group.uid));
    const pool = this.cat.groups.filter((g) => !watched.has(g.uid) && g.variants.some((v) => this.cat.isUp(v.s)));
    const meta = (g) => this.cat.pick(g).item;
    const used = new Set();
    const out = [];
    const take = (id, title, scored, max = limit) => {
      const groups = scored
        .filter((x) => x.score > 0 && !used.has(x.group.uid))
        .sort((a, b) => b.score - a.score)
        .slice(0, max)
        .map((x) => x.group);
      if (groups.length < MIN_ROW) return;
      groups.forEach((g) => used.add(g.uid));
      out.push({ id, title, groups });
    };

    // "Because you watched …": the two most recent plays that have genres to match on.
    const seeds = hist.filter((h) => meta(h.group).genres.length).slice(0, 2);
    for (const seed of seeds) {
      const sm = meta(seed.group);
      const genres = new Set(sm.genres);
      take(
        `because-${seed.group.uid}`,
        `Because you watched ${sm.name}`,
        pool.map((group) => {
          const m = meta(group);
          const shared = m.genres.filter((g) => genres.has(g)).length;
          // Sharing most of the seed's genres matters most; same kind (film/series) and rating break ties.
          return { group, score: shared ? shared / genres.size + (group.type === seed.group.type ? 0.25 : 0) + (m.rating || 0) / 40 : 0 };
        }),
        Math.min(limit, BECAUSE_MAX),
      );
    }

    // "Top picks": weight each genre by how much (and how recently) this person watches it.
    if (hist.length) {
      const weight = new Map();
      hist.slice(0, 80).forEach((h, i) => {
        for (const g of meta(h.group).genres) weight.set(g, (weight.get(g) || 0) + DECAY ** i);
      });
      const top = Math.max(0, ...weight.values()) || 1;
      take(
        'picks',
        'Top picks for you',
        pool.map((group) => {
          const m = meta(group);
          const taste = m.genres.reduce((sum, g) => sum + (weight.get(g) || 0) / top, 0) / Math.sqrt(Math.max(1, m.genres.length));
          return { group, score: taste ? taste + (m.rating || 0) / 20 : 0 };
        }),
      );
    }

    // "Trending": watched by other people here recently, not yet by you.
    const trending = await this.trending(user, watched, used, limit).catch(() => []);
    if (trending.length >= MIN_ROW) out.push({ id: 'trending', title: 'Trending on r_flix', groups: trending });
    return out;
  }

  /** Titles other r_flix accounts finished in the last 30 days, most-watched first. */
  async trending(user, watched, used, limit) {
    const mine = this.identity(user);
    let hit = this.trendCache.get(mine);
    if (!hit || Date.now() - hit.at > TREND_TTL) {
      hit = { at: Date.now(), list: await this.tally(mine) };
      this.trendCache.set(mine, hit);
      while (this.trendCache.size > CACHE_MAX) this.trendCache.delete(this.trendCache.keys().next().value);
    }
    return hit.list
      .filter((t) => !watched.has(t.group.uid) && !used.has(t.group.uid) && t.group.variants.some((v) => this.cat.isUp(v.s)))
      .slice(0, limit)
      .map((t) => t.group);
  }

  /** Everyone else's recent finishes, counted per title: [{ group, n, last }] most-watched first. */
  async tally(mine) {
    const people = new Map(); // identity -> user, so a shared Jellyfin account counts once
    for (const u of this.allUsers().slice(0, MAX_TREND_USERS)) {
      const id = this.identity(u);
      if (id !== mine && !people.has(id)) people.set(id, u);
    }
    const cutoff = Date.now() - TREND_DAYS * 86_400_000;
    const counts = new Map(); // uid -> { group, n, last }
    const lists = await Promise.allSettled([...people.values()].map((u) => this.history(u)));
    for (const r of lists) {
      if (r.status !== 'fulfilled') continue;
      for (const { group, last } of r.value) {
        if (last < cutoff) continue;
        const t = counts.get(group.uid) || { group, n: 0, last: 0 };
        t.n++;
        t.last = Math.max(t.last, last);
        counts.set(group.uid, t);
      }
    }
    return [...counts.values()].sort((a, b) => b.n - a.n || b.last - a.last);
  }
}
