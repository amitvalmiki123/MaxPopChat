import { DatabaseSync } from 'node:sqlite';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { hashPassword } from './auth.mjs';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const DB_PATH = path.join(__dirname, 'maxpopchat.sqlite');

export const db = new DatabaseSync(DB_PATH);

export function initDb() {
  db.exec(`
    PRAGMA foreign_keys = ON;

    CREATE TABLE IF NOT EXISTS users (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      name TEXT NOT NULL,
      username TEXT UNIQUE NOT NULL,
      password_hash TEXT NOT NULL,
      avatar TEXT NOT NULL,
      bio TEXT DEFAULT 'Hey there! I am using MaxPopChat.',
      phone TEXT DEFAULT '',
      status TEXT DEFAULT 'online',
      last_seen INTEGER DEFAULT (unixepoch() * 1000),
      created_at INTEGER DEFAULT (unixepoch() * 1000)
    );

    CREATE TABLE IF NOT EXISTS chats (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      name TEXT,
      is_group INTEGER DEFAULT 0,
      avatar TEXT,
      category TEXT DEFAULT 'all',
      created_at INTEGER DEFAULT (unixepoch() * 1000)
    );

    CREATE TABLE IF NOT EXISTS chat_members (
      chat_id INTEGER NOT NULL,
      user_id INTEGER NOT NULL,
      pinned INTEGER DEFAULT 0,
      unread_count INTEGER DEFAULT 0,
      muted INTEGER DEFAULT 0,
      is_favorite INTEGER DEFAULT 0,
      PRIMARY KEY (chat_id, user_id),
      FOREIGN KEY (chat_id) REFERENCES chats(id) ON DELETE CASCADE,
      FOREIGN KEY (user_id) REFERENCES users(id) ON DELETE CASCADE
    );

    CREATE TABLE IF NOT EXISTS messages (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      chat_id INTEGER NOT NULL,
      sender_id INTEGER NOT NULL,
      text TEXT DEFAULT '',
      media_urls TEXT DEFAULT '[]',
      reactions TEXT DEFAULT '[]',
      status TEXT DEFAULT 'read',
      created_at INTEGER DEFAULT (unixepoch() * 1000),
      FOREIGN KEY (chat_id) REFERENCES chats(id) ON DELETE CASCADE,
      FOREIGN KEY (sender_id) REFERENCES users(id) ON DELETE CASCADE
    );

    CREATE TABLE IF NOT EXISTS stories (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      user_id INTEGER NOT NULL,
      media_url TEXT NOT NULL,
      caption TEXT DEFAULT '',
      count INTEGER DEFAULT 1,
      seen INTEGER DEFAULT 0,
      created_at INTEGER DEFAULT (unixepoch() * 1000),
      FOREIGN KEY (user_id) REFERENCES users(id) ON DELETE CASCADE
    );

    CREATE TABLE IF NOT EXISTS calls (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      user_id INTEGER NOT NULL,
      peer_id INTEGER NOT NULL,
      type TEXT DEFAULT 'voice',
      direction TEXT DEFAULT 'outgoing',
      duration TEXT DEFAULT '0:00',
      missed INTEGER DEFAULT 0,
      created_at INTEGER DEFAULT (unixepoch() * 1000),
      FOREIGN KEY (user_id) REFERENCES users(id) ON DELETE CASCADE,
      FOREIGN KEY (peer_id) REFERENCES users(id) ON DELETE CASCADE
    );
  `);

  // Additive migrations for existing databases (local / sandbox / Render)
  const addColumnIfMissing = (table, column, definition) => {
    const cols = db.prepare(`PRAGMA table_info(${table})`).all();
    if (!cols.some((c) => c.name === column)) {
      db.exec(`ALTER TABLE ${table} ADD COLUMN ${column} ${definition}`);
    }
  };
  addColumnIfMissing('users', 'public_key', 'TEXT');
  addColumnIfMissing('messages', 'type', "TEXT DEFAULT 'text'");
  addColumnIfMissing('messages', 'duration', 'INTEGER DEFAULT 0');
  addColumnIfMissing('messages', 'reply_to_id', 'INTEGER');
  addColumnIfMissing('messages', 'reply_to_text', 'TEXT');
  addColumnIfMissing('messages', 'reply_to_sender', 'TEXT');
  addColumnIfMissing('messages', 'edited_at', 'INTEGER');
  addColumnIfMissing('messages', 'deleted', 'INTEGER DEFAULT 0');
  addColumnIfMissing('messages', 'forwarded', 'INTEGER DEFAULT 0');

  cleanupSeededDemoContent();

  const existing = db.prepare('SELECT COUNT(*) as c FROM users').get();
  if (existing.c > 0) return;

  seedDb();
}

// One-time cleanup (v2 "real users"): removes the old seeded demo content
// (fake contacts/chats/stories/calls from the original seed) from existing
// databases, while preserving the demo account and every real registered
// user with their chats. Runs once, guarded by the app_meta flag.
function cleanupSeededDemoContent() {
  db.exec('CREATE TABLE IF NOT EXISTS app_meta (key TEXT PRIMARY KEY, value TEXT)');
  const done = db.prepare("SELECT value FROM app_meta WHERE key = 'real_users_v2'").get();
  if (done) return;

  const seededNames = ['kira', 'kaja', 'ayana', 'khadija', 'cansaas', 'zoya', 'akbar', 'khai', 'imran', 'stella'];
  const seededIds = seededNames
    .map((u) => db.prepare('SELECT id FROM users WHERE username = ?').get(u)?.id)
    .filter((id) => typeof id === 'number');

  if (seededIds.length) {
    const ph = seededIds.map(() => '?').join(',');
    const chatIds = db
      .prepare(`SELECT DISTINCT chat_id FROM chat_members WHERE user_id IN (${ph})`)
      .all(...seededIds)
      .map((r) => r.chat_id);
    if (chatIds.length) {
      const cph = chatIds.map(() => '?').join(',');
      db.prepare(`DELETE FROM messages WHERE chat_id IN (${cph})`).run(...chatIds);
      db.prepare(`DELETE FROM chat_members WHERE chat_id IN (${cph})`).run(...chatIds);
      db.prepare(`DELETE FROM chats WHERE id IN (${cph})`).run(...chatIds);
    }
    db.prepare(`DELETE FROM stories WHERE user_id IN (${ph})`).run(...seededIds);
    db.prepare(`DELETE FROM calls WHERE user_id IN (${ph}) OR peer_id IN (${ph})`).run(...seededIds, ...seededIds);
    db.prepare(`DELETE FROM messages WHERE sender_id IN (${ph})`).run(...seededIds);
    db.prepare(`DELETE FROM chat_members WHERE user_id IN (${ph})`).run(...seededIds);
    db.prepare(`DELETE FROM users WHERE id IN (${ph})`).run(...seededIds);
  }

  db.prepare("INSERT OR REPLACE INTO app_meta (key, value) VALUES ('real_users_v2', '1')").run();
}

function seedDb() {
  // Real app: a fresh database contains ONLY the demo account.
  // No fake contacts, chats, stories or calls — every other user,
  // conversation and update is created by real people registering
  // and using the app. The demo account is also (re)created lazily
  // by POST /api/auth/demo if missing.
  const now = Date.now();
  db.prepare(
    'INSERT INTO users (name, username, password_hash, avatar, bio, phone, status, last_seen) VALUES (?, ?, ?, ?, ?, ?, ?, ?)'
  ).run(
    'You',
    'you',
    hashPassword('demo123'),
    'https://images.unsplash.com/photo-1535713875002-d1d0cf377fde?w=160&h=160&fit=crop&crop=faces',
    'Hey there! I am using MaxPopChat.',
    '',
    'online',
    now
  );
}
