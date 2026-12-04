/** Each person's "My List": titles they saved to watch later. Stored per r_flix user, newest first. */
const MAX = 500;

export class MyList {
  /** @param {import('node:sqlite').DatabaseSync} db */
  constructor(db) {
    this.db = db;
  }

  /** Saved title uids, newest first. */
  uids(userId) {
    return this.db.prepare('SELECT uid FROM my_list WHERE user_id = ? ORDER BY added_at DESC, rowid DESC').all(userId).map((r) => r.uid);
  }

  has(userId, uid) {
    return !!this.db.prepare('SELECT 1 FROM my_list WHERE user_id = ? AND uid = ?').get(userId, uid);
  }

  /** @returns {boolean} false when the list is full */
  add(userId, uid) {
    if (this.has(userId, uid)) return true;
    if (this.db.prepare('SELECT COUNT(*) AS n FROM my_list WHERE user_id = ?').get(userId).n >= MAX) return false;
    this.db.prepare('INSERT INTO my_list (user_id, uid, added_at) VALUES (?, ?, ?)').run(userId, uid, Date.now());
    return true;
  }

  remove(userId, uid) {
    this.db.prepare('DELETE FROM my_list WHERE user_id = ? AND uid = ?').run(userId, uid);
  }
}
