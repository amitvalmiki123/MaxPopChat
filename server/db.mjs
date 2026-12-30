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

  const existing = db.prepare('SELECT COUNT(*) as c FROM users').get();
  if (existing.c > 0) return;

  seedDb();
}

function seedDb() {
  const now = Date.now();
  const min = 60 * 1000;
  const hour = 60 * min;

  const insertUser = db.prepare(
    'INSERT INTO users (name, username, password_hash, avatar, bio, phone, status, last_seen) VALUES (?, ?, ?, ?, ?, ?, ?, ?)'
  );

  const demoPass = hashPassword('demo123');

  const users = [
    ['You', 'you', demoPass, 'https://images.unsplash.com/photo-1535713875002-d1d0cf377fde?w=160&h=160&fit=crop&crop=faces', 'Designing warm conversations ☕', '+1 415 555 0100', 'online', now],
    ['Kira Lindegaard', 'kira', demoPass, 'https://images.unsplash.com/photo-1494790108377-be9c29b29330?w=160&h=160&fit=crop&crop=faces', 'Product designer in Copenhagen', '+45 20 11 22 33', 'online', now],
    ['Kaja Kumar', 'kaja', demoPass, 'https://images.unsplash.com/photo-1507003211169-0a1dd7228f2d?w=160&h=160&fit=crop&crop=faces', 'Photographer & coffee nerd', '+91 98765 43210', 'online', now],
    ['Ayana Izquierdo', 'ayana', demoPass, 'https://images.unsplash.com/photo-1534528741775-53994a69daeb?w=160&h=160&fit=crop&crop=faces', 'Living for sunsets & road trips', '+34 612 345 678', 'away', now - 15 * min],
    ['Khadija Dubois', 'khadija', demoPass, 'https://images.unsplash.com/photo-1517841905240-472988babdf9?w=160&h=160&fit=crop&crop=faces', 'Architecture & warm tones', '+33 6 12 34 56 78', 'online', now],
    ['Cansaas', 'cansaas', demoPass, 'https://images.unsplash.com/photo-1614850523296-d8c1af93d400?w=160&h=160&fit=crop', 'Modern SaaS & Mobile Design Studio', '+1 415 555 0199', 'offline', now - 2 * hour],
    ['Zoya Ziegler', 'zoya', demoPass, 'https://images.unsplash.com/photo-1524504388940-b1c1722653e1?w=160&h=160&fit=crop&crop=faces', 'Music producer · Berlin', '+49 170 1234567', 'online', now],
    ['Akbar Lazuardi', 'akbar', demoPass, 'https://images.unsplash.com/photo-1500648767791-00dcc994a43e?w=160&h=160&fit=crop&crop=faces', 'Bali road trips & surf', '+62 812 3456 7890', 'offline', now - 30 * min],
    ['Khai Azzahra', 'khai', demoPass, 'https://images.unsplash.com/photo-1544005313-94ddf0286df2?w=160&h=160&fit=crop&crop=faces', 'Explorer & foodie', '+62 813 9876 5432', 'online', now],
    ['Imran Sheikh', 'imran', demoPass, 'https://images.unsplash.com/photo-1506794778202-cad84cf45f1d?w=160&h=160&fit=crop&crop=faces', 'Frontend & motion', '+44 7700 900077', 'online', now],
    ['Stella Novak', 'stella', demoPass, 'https://images.unsplash.com/photo-1531746020798-e6953c6e8e04?w=160&h=160&fit=crop&crop=faces', 'Film photography & travel', '+420 601 234 567', 'away', now - 10 * min],
  ];

  const userIds = users.map((u) => Number(insertUser.run(...u).lastInsertRowid));
  const [youId, kiraId, kajaId, ayanaId, khadijaId, cansaasId, zoyaId, akbarId, khaiId, imranId, stellaId] = userIds;

  const insertChat = db.prepare('INSERT INTO chats (name, is_group, avatar, category) VALUES (?, ?, ?, ?)');
  const insertMember = db.prepare('INSERT INTO chat_members (chat_id, user_id, pinned, unread_count, is_favorite) VALUES (?, ?, ?, ?, ?)');
  const insertMsg = db.prepare('INSERT INTO messages (chat_id, sender_id, text, media_urls, reactions, status, created_at) VALUES (?, ?, ?, ?, ?, ?, ?)');

  // 1. Visit Denpasar (Group, Pinned, Unread 4)
  const denpasarId = Number(insertChat.run('Visit Denpasar', 1, 'https://images.unsplash.com/photo-1537996194471-e657df975ab4?w=160&h=160&fit=crop', 'groups').lastInsertRowid);
  for (const uid of [youId, akbarId, khaiId, kiraId, kajaId]) {
    insertMember.run(denpasarId, uid, uid === youId ? 1 : 0, uid === youId ? 4 : 0, uid === youId ? 1 : 0);
  }
  insertMsg.run(denpasarId, youId, 'Do we need to prepare a van?', '[]', '[]', 'read', now - 35 * min);
  insertMsg.run(denpasarId, kiraId, "Oh, I think that's a good idea", '[]', '[]', 'read', now - 32 * min);
  insertMsg.run(denpasarId, kiraId, 'Now how we get that? 🤔', '[]', '[]', 'read', now - 31 * min);
  insertMsg.run(denpasarId, akbarId, 'We can use my dad van', '[]', '[]', 'read', now - 28 * min);
  insertMsg.run(
    denpasarId,
    akbarId,
    '',
    JSON.stringify([
      'https://images.unsplash.com/photo-1523987355523-c7b5b0dd90a7?w=500&h=500&fit=crop',
      'https://images.unsplash.com/photo-1469854523086-cc02fe5d8800?w=500&h=500&fit=crop',
      'https://images.unsplash.com/photo-1501785888041-af3ef285b470?w=500&h=500&fit=crop',
      'https://images.unsplash.com/photo-1507525428034-b723cf961d3e?w=500&h=500&fit=crop',
      'https://images.unsplash.com/photo-1476514525535-07fb3b4ae5f1?w=500&h=500&fit=crop',
    ]),
    JSON.stringify([{ emoji: '🔥', count: 3 }, { emoji: '❤️', count: 2 }]),
    'read',
    now - 27 * min
  );
  insertMsg.run(denpasarId, khaiId, "Oh that's nice Akbar", '[]', '[]', 'read', now - 25 * min);
  insertMsg.run(denpasarId, khaiId, '@Rohmad would be the driver 😍', '[]', '[]', 'read', now - 24 * min);
  insertMsg.run(denpasarId, khaiId, 'Are they still open at sunday?', '[]', '[]', 'read', now - 24 * min);

  // 2. Kira Lindegaard
  const kiraChatId = Number(insertChat.run(null, 0, null, 'favorites').lastInsertRowid);
  insertMember.run(kiraChatId, youId, 0, 0, 1);
  insertMember.run(kiraChatId, kiraId, 0, 0, 1);
  insertMsg.run(kiraChatId, kiraId, 'Hey! Did you get a chance to review the warm palette?', '[]', '[]', 'read', now - 15 * min);
  insertMsg.run(kiraChatId, youId, 'Got it, thanks Kira!!', '[]', '[]', 'read', now - 2 * min);

  // 3. Kaja Kumar
  const kajaChatId = Number(insertChat.run(null, 0, null, 'favorites').lastInsertRowid);
  insertMember.run(kajaChatId, youId, 0, 0, 1);
  insertMember.run(kajaChatId, kajaId, 0, 0, 1);
  insertMsg.run(kajaChatId, kajaId, 'Sending the RAW files over in a bit.', '[]', '[]', 'read', now - 12 * min);
  insertMsg.run(kajaChatId, youId, 'Thanks bro, see you later', '[]', '[]', 'read', now - 2 * min);

  // 4. Ayana Izquierdo
  const ayanaChatId = Number(insertChat.run(null, 0, null, 'all').lastInsertRowid);
  insertMember.run(ayanaChatId, youId, 0, 0, 0);
  insertMember.run(ayanaChatId, ayanaId, 0, 0, 0);
  insertMsg.run(ayanaChatId, youId, 'We should totally rent scooters next weekend.', '[]', '[]', 'read', now - 10 * min);
  insertMsg.run(ayanaChatId, ayanaId, 'Sure hahaha', '[]', '[]', 'read', now - 5 * min);

  // 5. Khadija Dubois (Unread 2)
  const khadijaChatId = Number(insertChat.run(null, 0, null, 'work').lastInsertRowid);
  insertMember.run(khadijaChatId, youId, 0, 2, 0);
  insertMember.run(khadijaChatId, khadijaId, 0, 0, 0);
  insertMsg.run(khadijaChatId, youId, 'Should we move the kickoff call to 9pm?', '[]', '[]', 'read', now - 20 * min);
  insertMsg.run(khadijaChatId, khadijaId, 'No, I think we can start at 8pm, wdyt?', '[]', '[]', 'read', now - 12 * min);

  // 6. Cansaas (Work Group)
  const cansaasChatId = Number(insertChat.run('Cansaas', 1, 'https://images.unsplash.com/photo-1614850523296-d8c1af93d400?w=160&h=160&fit=crop', 'work').lastInsertRowid);
  for (const uid of [youId, kiraId, imranId, stellaId]) {
    insertMember.run(cansaasChatId, uid, 0, 0, 0);
  }
  insertMsg.run(cansaasChatId, stellaId, 'Just pushed the new chat bubble tokens!', '[]', '[]', 'read', now - 40 * min);
  insertMsg.run(cansaasChatId, youId, 'Looking good guys!!, btw anyone have different ideas for the empty state?', '[]', '[]', 'read', now - 18 * min);

  // 7. Zoya Ziegler
  const zoyaChatId = Number(insertChat.run(null, 0, null, 'communities').lastInsertRowid);
  insertMember.run(zoyaChatId, youId, 0, 0, 0);
  insertMember.run(zoyaChatId, zoyaId, 0, 0, 0);
  insertMsg.run(zoyaChatId, zoyaId, 'Check out the new synth patch I recorded tonight 🎧', '[]', '[]', 'read', now - 20 * min);

  // Stories
  const insertStory = db.prepare('INSERT INTO stories (user_id, media_url, caption, count, seen, created_at) VALUES (?, ?, ?, ?, ?, ?)');
  insertStory.run(kajaId, 'https://images.unsplash.com/photo-1519681393784-d120267933ba?w=400&h=600&fit=crop', 'Golden hour in Kyoto', 3, 0, now - 1 * hour);
  insertStory.run(imranId, 'https://images.unsplash.com/photo-1501785888041-af3ef285b470?w=400&h=600&fit=crop', 'Weekend escape 🏕️', 5, 0, now - 2 * hour);
  insertStory.run(stellaId, 'https://images.unsplash.com/photo-1554118811-1e0d58224f24?w=400&h=600&fit=crop', 'Morning espresso ritual', 1, 0, now - 3 * hour);
  insertStory.run(khadijaId, 'https://images.unsplash.com/photo-1480714378408-67cf0d13bc1b?w=400&h=600&fit=crop', 'City lights', 3, 1, now - 5 * hour);
  insertStory.run(ayanaId, 'https://images.unsplash.com/photo-1476514525535-07fb3b4ae5f1?w=400&h=600&fit=crop', 'Next stop: Bali', 2, 0, now - 6 * hour);

  // Calls
  const insertCall = db.prepare('INSERT INTO calls (user_id, peer_id, type, direction, duration, missed, created_at) VALUES (?, ?, ?, ?, ?, ?, ?)');
  insertCall.run(youId, kiraId, 'video', 'incoming', '14:22', 0, now - 45 * min);
  insertCall.run(youId, kajaId, 'voice', 'outgoing', '03:18', 0, now - 3 * hour);
  insertCall.run(youId, khadijaId, 'voice', 'incoming', '00:00', 1, now - 6 * hour);
  insertCall.run(youId, zoyaId, 'video', 'outgoing', '28:05', 0, now - 24 * hour);
}
