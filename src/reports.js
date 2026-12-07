/**
 * "Report a problem" and "Request a title": small notes from viewers to the administrator, kept in the
 * database and shown on the Admin > Reports tab. Nothing leaves the Pi (no e-mail or external service).
 */
import { HttpError } from './http-error.js';

export const KINDS = {
  broken: "Won't play / keeps buffering",
  audio: 'Wrong or missing audio',
  subtitles: 'Wrong or missing subtitles',
  info: 'Wrong title, poster or details',
  request: 'Request a title',
  other: 'Something else',
};
const MAX_OPEN_PER_USER = 20;

export class Reports {
  constructor(db) {
    this.db = db;
  }

  /** Add a report. An identical open one from the same person is returned instead of creating a duplicate. */
  add(userId, { kind, title, uid = null, note = '' }) {
    if (!KINDS[kind]) throw new HttpError(400, 'Choose what is wrong');
    const name = String(title || '').trim().slice(0, 120);
    if (!name) throw new HttpError(400, kind === 'request' ? 'Type the name of the title you want' : 'Missing title');
    const text = String(note || '').trim().slice(0, 500);
    const dupe = this.db
      .prepare("SELECT id FROM reports WHERE user_id = ? AND kind = ? AND status = 'open' AND title = ? AND COALESCE(uid, '') = ?")
      .get(userId, kind, name, uid || '');
    if (dupe) return { id: Number(dupe.id), duplicate: true };
    const open = this.db.prepare("SELECT COUNT(*) AS n FROM reports WHERE user_id = ? AND status = 'open'").get(userId).n;
    if (open >= MAX_OPEN_PER_USER) throw new HttpError(429, 'You already have a lot of open reports. Please wait for the administrator to look at them.');
    const { lastInsertRowid } = this.db
      .prepare('INSERT INTO reports(user_id, kind, title, uid, note, created_at) VALUES (?, ?, ?, ?, ?, ?)')
      .run(userId, kind, name, uid, text, Date.now());
    return { id: Number(lastInsertRowid), duplicate: false };
  }

  list(status) {
    const where = status === 'open' || status === 'resolved' ? 'WHERE r.status = ?' : '';
    const rows = this.db
      .prepare(
        `SELECT r.*, u.username, u.display_name FROM reports r JOIN users u ON u.id = r.user_id ${where} ORDER BY r.status = 'open' DESC, r.created_at DESC LIMIT 300`,
      )
      .all(...(where ? [status] : []));
    return rows.map((r) => ({
      id: Number(r.id), kind: r.kind, kindLabel: KINDS[r.kind], title: r.title, uid: r.uid, note: r.note, status: r.status,
      createdAt: r.created_at, resolvedAt: r.resolved_at, user: r.display_name || r.username,
    }));
  }

  openCount() {
    return this.db.prepare("SELECT COUNT(*) AS n FROM reports WHERE status = 'open'").get().n;
  }

  setStatus(id, status) {
    if (!['open', 'resolved'].includes(status)) throw new HttpError(400, 'Bad status');
    const r = this.db.prepare('UPDATE reports SET status = ?, resolved_at = ? WHERE id = ?').run(status, status === 'resolved' ? Date.now() : null, id);
    if (!r.changes) throw new HttpError(404, 'Report not found');
  }

  remove(id) {
    this.db.prepare('DELETE FROM reports WHERE id = ?').run(id);
  }
}
