import express from 'express';
import http from 'node:http';
import path from 'node:path';
import fs from 'node:fs';
import { fileURLToPath } from 'node:url';
import cors from 'cors';
import { Server } from 'socket.io';
import { db, initDb } from './db.mjs';
import { createToken, hashPassword, verifyPassword, verifyToken } from './auth.mjs';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
initDb();

const app = express();
const server = http.createServer(app);
const io = new Server(server, {
  cors: { origin: true, credentials: true },
});

app.use(cors({ origin: true, credentials: true }));
app.use(express.json({ limit: '12mb' }));
app.use((req, _res, next) => {
  console.log(`[REQ] ${req.method} ${req.url}`);
  next();
});

// Track online users: userId -> Set<socketId>
const onlineUsers = new Map();

function sanitizeUser(u) {
  if (!u) return null;
  const { password_hash, ...rest } = u;
  return {
    ...rest,
    online: onlineUsers.has(u.id) || u.status === 'online',
  };
}

function getAuthUser(req) {
  const header = req.headers.authorization || '';
  const token = header.startsWith('Bearer ') ? header.slice(7) : null;
  const userId = verifyToken(token);
  if (!userId) return null;
  return db.prepare('SELECT * FROM users WHERE id = ?').get(userId) || null;
}

function requireAuth(req, res, next) {
  const user = getAuthUser(req);
  if (!user) return res.status(401).json({ error: 'Unauthorized' });
  req.user = user;
  next();
}

// Health check
app.get('/api/health', (_req, res) => {
  res.json({ ok: true, time: Date.now() });
});

// ---- Auth ----
app.post('/api/auth/login', (req, res) => {
  const { username, password } = req.body || {};
  if (!username || !password) return res.status(400).json({ error: 'Username and password required' });
  const user = db.prepare('SELECT * FROM users WHERE lower(username) = lower(?)').get(username.trim());
  if (!user || !verifyPassword(password, user.password_hash)) {
    return res.status(401).json({ error: 'Invalid credentials' });
  }
  const token = createToken(user.id);
  res.json({ token, user: sanitizeUser(user) });
});

app.post('/api/auth/demo', (_req, res) => {
  // Get-or-create the shared demo account (real app: starts with an
  // empty inbox like every other user; only the account is seeded).
  let user = db.prepare('SELECT * FROM users WHERE username = ?').get('you');
  if (!user) {
    const info = db
      .prepare(
        'INSERT INTO users (name, username, password_hash, avatar, bio, phone, status) VALUES (?, ?, ?, ?, ?, ?, ?)'
      )
      .run(
        'You',
        'you',
        hashPassword('demo123'),
        'https://images.unsplash.com/photo-1535713875002-d1d0cf377fde?w=160&h=160&fit=crop&crop=faces',
        'Hey there! I am using MaxPopChat.',
        '',
        'online'
      );
    user = db.prepare('SELECT * FROM users WHERE id = ?').get(Number(info.lastInsertRowid));
  }
  const token = createToken(user.id);
  res.json({ token, user: sanitizeUser(user) });
});

app.post('/api/auth/register', (req, res) => {
  const { name, username, password } = req.body || {};
  if (!name || !username || !password) {
    return res.status(400).json({ error: 'Name, username, and password are required' });
  }
  const cleanUser = username.trim().toLowerCase().replace(/[^a-z0-9_]/g, '');
  if (!cleanUser) return res.status(400).json({ error: 'Invalid username' });
  const existing = db.prepare('SELECT id FROM users WHERE lower(username) = ?').get(cleanUser);
  if (existing) return res.status(409).json({ error: 'Username already taken' });

  const avatar = `https://api.dicebear.com/9.x/thumbs/svg?seed=${encodeURIComponent(cleanUser)}`;
  const hash = hashPassword(password);
  const info = db
    .prepare('INSERT INTO users (name, username, password_hash, avatar, status) VALUES (?, ?, ?, ?, ?)')
    .run(name.trim(), cleanUser, hash, avatar, 'online');
  const userId = Number(info.lastInsertRowid);

  // Real app: new users start with an empty inbox — no fake chats.

  const user = db.prepare('SELECT * FROM users WHERE id = ?').get(userId);
  const token = createToken(userId);
  res.status(201).json({ token, user: sanitizeUser(user) });
});

app.get('/api/auth/me', requireAuth, (req, res) => {
  res.json({ user: sanitizeUser(req.user) });
});

app.patch('/api/users/me', requireAuth, (req, res) => {
  const { name, bio, phone, avatar, status } = req.body || {};
  db.prepare(
    'UPDATE users SET name = COALESCE(?, name), bio = COALESCE(?, bio), phone = COALESCE(?, phone), avatar = COALESCE(?, avatar), status = COALESCE(?, status) WHERE id = ?'
  ).run(name ?? null, bio ?? null, phone ?? null, avatar ?? null, status ?? null, req.user.id);
  const updated = db.prepare('SELECT * FROM users WHERE id = ?').get(req.user.id);
  io.emit('user:updated', sanitizeUser(updated));
  res.json({ user: sanitizeUser(updated) });
});

// E2EE: clients publish their ECDH public key here. The matching private
// key never leaves the user's device — the server only ever sees
// ciphertext plus public keys.
app.put('/api/users/me/public-key', requireAuth, (req, res) => {
  const { publicKey } = req.body || {};
  if (!publicKey || typeof publicKey !== 'string' || publicKey.length > 4000) {
    return res.status(400).json({ error: 'publicKey required' });
  }
  db.prepare('UPDATE users SET public_key = ? WHERE id = ?').run(publicKey, req.user.id);
  res.json({ ok: true });
});

app.get('/api/users', requireAuth, (req, res) => {
  const rows = db.prepare('SELECT * FROM users WHERE id != ? ORDER BY name ASC').all(req.user.id);
  res.json({ users: rows.map(sanitizeUser) });
});

// ---- Chats ----
function buildChatListForUser(userId) {
  const rows = db
    .prepare(
      `SELECT c.*, cm.pinned, cm.unread_count, cm.muted, cm.is_favorite
       FROM chats c
       JOIN chat_members cm ON cm.chat_id = c.id
       WHERE cm.user_id = ?`
    )
    .all(userId);

  const chats = rows.map((c) => {
    const members = db
      .prepare(
        `SELECT u.* FROM users u
         JOIN chat_members cm ON cm.user_id = u.id
         WHERE cm.chat_id = ?`
      )
      .all(c.id)
      .map(sanitizeUser);

    const lastMsg = db
      .prepare(
        `SELECT m.*, u.name as sender_name
         FROM messages m
         JOIN users u ON u.id = m.sender_id
         WHERE m.chat_id = ?
         ORDER BY m.created_at DESC LIMIT 1`
      )
      .get(c.id);

    const peer = !c.is_group ? members.find((m) => m.id !== userId) || members[0] : null;
    const title = c.is_group ? c.name : peer?.name || 'Chat';
    const avatar = c.is_group ? c.avatar : peer?.avatar || '';
    const online = c.is_group ? members.some((m) => m.id !== userId && m.online) : Boolean(peer?.online);

    return {
      id: c.id,
      is_group: Boolean(c.is_group),
      title,
      avatar,
      category: c.category || 'all',
      pinned: Boolean(c.pinned),
      unread_count: c.unread_count || 0,
      muted: Boolean(c.muted),
      is_favorite: Boolean(c.is_favorite),
      online,
      members,
      last_message: lastMsg
        ? {
            ...normalizeMessageRow(lastMsg),
            sender_name: lastMsg.sender_name,
          }
        : null,
      updated_at: lastMsg ? lastMsg.created_at : c.created_at,
    };
  });

  return chats.sort((a, b) => {
    if (a.pinned !== b.pinned) return a.pinned ? -1 : 1;
    return b.updated_at - a.updated_at;
  });
}

app.get('/api/chats', requireAuth, (req, res) => {
  res.json({ chats: buildChatListForUser(req.user.id) });
});

app.post('/api/chats', requireAuth, (req, res) => {
  const { peerId, name, isGroup, memberIds } = req.body || {};

  if (!isGroup && peerId) {
    // Find existing 1:1 chat
    const existing = db
      .prepare(
        `SELECT c.id FROM chats c
         JOIN chat_members m1 ON m1.chat_id = c.id AND m1.user_id = ?
         JOIN chat_members m2 ON m2.chat_id = c.id AND m2.user_id = ?
         WHERE c.is_group = 0`
      )
      .get(req.user.id, peerId);
    if (existing) {
      const chat = buildChatListForUser(req.user.id).find((ch) => ch.id === existing.id);
      return res.json({ chat });
    }
    const info = db.prepare('INSERT INTO chats (name, is_group, category) VALUES (NULL, 0, ?)').run('all');
    const chatId = Number(info.lastInsertRowid);
    db.prepare('INSERT INTO chat_members (chat_id, user_id) VALUES (?, ?)').run(chatId, req.user.id);
    db.prepare('INSERT INTO chat_members (chat_id, user_id) VALUES (?, ?)').run(chatId, peerId);
    const chat = buildChatListForUser(req.user.id).find((ch) => ch.id === chatId);
    return res.status(201).json({ chat });
  }

  if (isGroup && name) {
    const info = db
      .prepare('INSERT INTO chats (name, is_group, avatar, category) VALUES (?, 1, ?, ?)')
      .run(name.trim(), 'https://images.unsplash.com/photo-1522071820081-009f0129c71c?w=160&h=160&fit=crop', 'groups');
    const chatId = Number(info.lastInsertRowid);
    const uniqueMembers = new Set([req.user.id, ...(Array.isArray(memberIds) ? memberIds : [])]);
    const insertM = db.prepare('INSERT OR IGNORE INTO chat_members (chat_id, user_id) VALUES (?, ?)');
    for (const uid of uniqueMembers) insertM.run(chatId, uid);
    const chat = buildChatListForUser(req.user.id).find((ch) => ch.id === chatId);
    return res.status(201).json({ chat });
  }

  res.status(400).json({ error: 'Invalid chat payload' });
});

app.post('/api/chats/:id/pin', requireAuth, (req, res) => {
  const chatId = Number(req.params.id);
  const row = db.prepare('SELECT pinned FROM chat_members WHERE chat_id = ? AND user_id = ?').get(chatId, req.user.id);
  if (!row) return res.status(404).json({ error: 'Chat not found' });
  const next = row.pinned ? 0 : 1;
  db.prepare('UPDATE chat_members SET pinned = ? WHERE chat_id = ? AND user_id = ?').run(next, chatId, req.user.id);
  res.json({ pinned: Boolean(next) });
});

app.post('/api/chats/:id/mute', requireAuth, (req, res) => {
  const chatId = Number(req.params.id);
  const row = db.prepare('SELECT muted FROM chat_members WHERE chat_id = ? AND user_id = ?').get(chatId, req.user.id);
  if (!row) return res.status(404).json({ error: 'Chat not found' });
  const next = row.muted ? 0 : 1;
  db.prepare('UPDATE chat_members SET muted = ? WHERE chat_id = ? AND user_id = ?').run(next, chatId, req.user.id);
  res.json({ muted: Boolean(next) });
});

app.post('/api/chats/:id/favorite', requireAuth, (req, res) => {
  const chatId = Number(req.params.id);
  const row = db.prepare('SELECT is_favorite FROM chat_members WHERE chat_id = ? AND user_id = ?').get(chatId, req.user.id);
  if (!row) return res.status(404).json({ error: 'Chat not found' });
  const next = row.is_favorite ? 0 : 1;
  db.prepare('UPDATE chat_members SET is_favorite = ? WHERE chat_id = ? AND user_id = ?').run(next, chatId, req.user.id);
  res.json({ is_favorite: Boolean(next) });
});

app.post('/api/chats/:id/read', requireAuth, (req, res) => {
  const chatId = Number(req.params.id);
  db.prepare('UPDATE chat_members SET unread_count = 0 WHERE chat_id = ? AND user_id = ?').run(chatId, req.user.id);
  res.json({ ok: true });
});

app.get('/api/chats/:id/messages', requireAuth, (req, res) => {
  const chatId = Number(req.params.id);
  const member = db.prepare('SELECT 1 FROM chat_members WHERE chat_id = ? AND user_id = ?').get(chatId, req.user.id);
  if (!member) return res.status(403).json({ error: 'Forbidden' });

  const rows = db
    .prepare(
      `SELECT m.*, u.name as sender_name, u.avatar as sender_avatar
       FROM messages m
       JOIN users u ON u.id = m.sender_id
       WHERE m.chat_id = ?
       ORDER BY m.created_at ASC`
    )
    .all(chatId);

  const messages = rows.map((m) => normalizeMessageRow(m));

  res.json({ messages });
});

function isE2eeText(text) {
  return typeof text === 'string' && text.includes('"MPC_E2EE_V1"');
}

function normalizeMessageRow(m) {
  if (!m) return null;
  return {
    ...m,
    media_urls: JSON.parse(m.media_urls || '[]'),
    reactions: JSON.parse(m.reactions || '[]'),
    deleted: Boolean(m.deleted),
    forwarded: Boolean(m.forwarded),
    duration: Number(m.duration) || 0,
  };
}

app.post('/api/chats/:id/messages', requireAuth, (req, res) => {
  const chatId = Number(req.params.id);
  const {
    text = '',
    media_urls = [],
    type = 'text',
    duration = 0,
    reply_to_id = null,
    forwarded = false,
  } = req.body || {};
  const member = db.prepare('SELECT 1 FROM chat_members WHERE chat_id = ? AND user_id = ?').get(chatId, req.user.id);
  if (!member) return res.status(403).json({ error: 'Forbidden' });
  const cleanText = typeof text === 'string' ? text.trim() : '';
  if (!cleanText && (!Array.isArray(media_urls) || media_urls.length === 0)) {
    return res.status(400).json({ error: 'Message cannot be empty' });
  }

  // Reply snapshot: for E2EE messages store only a generic label — the real
  // quote is inside the encrypted payload and never reaches the server.
  let replyToText = null;
  let replyToSender = null;
  if (reply_to_id) {
    const orig = db
      .prepare(
        `SELECT m.*, u.name as sender_name FROM messages m
         JOIN users u ON u.id = m.sender_id
         WHERE m.id = ? AND m.chat_id = ?`
      )
      .get(Number(reply_to_id), chatId);
    if (orig) {
      replyToSender = orig.sender_name;
      if (orig.deleted) {
        replyToText = 'This message was deleted';
      } else if (isE2eeText(cleanText) || isE2eeText(orig.text)) {
        replyToText = '🔒 Encrypted reply';
      } else if (orig.text) {
        replyToText = orig.text.slice(0, 120);
      } else if (orig.type === 'voice') {
        replyToText = 'Voice message';
      } else {
        replyToText = 'Photo';
      }
    }
  }

  const now = Date.now();
  const info = db
    .prepare(
      `INSERT INTO messages
       (chat_id, sender_id, text, media_urls, reactions, status, type, duration,
        reply_to_id, reply_to_text, reply_to_sender, forwarded, created_at)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`
    )
    .run(
      chatId,
      req.user.id,
      cleanText,
      JSON.stringify(Array.isArray(media_urls) ? media_urls : []),
      '[]',
      'delivered',
      ['text', 'image', 'voice'].includes(type) ? type : 'text',
      Number(duration) || 0,
      reply_to_id ? Number(reply_to_id) : null,
      replyToText,
      replyToSender,
      forwarded ? 1 : 0,
      now
    );

  // Increment unread for other members
  db.prepare('UPDATE chat_members SET unread_count = unread_count + 1 WHERE chat_id = ? AND user_id != ?').run(chatId, req.user.id);

  const msg = {
    id: Number(info.lastInsertRowid),
    chat_id: chatId,
    sender_id: req.user.id,
    sender_name: req.user.name,
    sender_avatar: req.user.avatar,
    text: cleanText,
    media_urls: Array.isArray(media_urls) ? media_urls : [],
    reactions: [],
    status: 'delivered',
    type: ['text', 'image', 'voice'].includes(type) ? type : 'text',
    duration: Number(duration) || 0,
    reply_to_id: reply_to_id ? Number(reply_to_id) : null,
    reply_to_text: replyToText,
    reply_to_sender: replyToSender,
    edited_at: null,
    deleted: false,
    forwarded: Boolean(forwarded),
    created_at: now,
  };

  io.to(`chat:${chatId}`).emit('message:new', msg);
  io.emit('chat:updated', { chat_id: chatId, last_message: msg });
  res.status(201).json({ message: msg });
});

// Edit own message (text is replaced wholesale — for E2EE this is a fresh
// ciphertext blob produced on the sender's device)
app.patch('/api/messages/:id', requireAuth, (req, res) => {
  const msgId = Number(req.params.id);
  const { text = '' } = req.body || {};
  const row = db.prepare('SELECT * FROM messages WHERE id = ?').get(msgId);
  if (!row) return res.status(404).json({ error: 'Message not found' });
  if (row.sender_id !== req.user.id) return res.status(403).json({ error: 'Forbidden' });
  if (row.deleted) return res.status(400).json({ error: 'Message already deleted' });
  const cleanText = typeof text === 'string' ? text.trim() : '';
  if (!cleanText) return res.status(400).json({ error: 'Message cannot be empty' });

  const now = Date.now();
  db.prepare('UPDATE messages SET text = ?, edited_at = ? WHERE id = ?').run(cleanText, now, msgId);
  const updated = normalizeMessageRow(
    db
      .prepare(
        `SELECT m.*, u.name as sender_name, u.avatar as sender_avatar
         FROM messages m JOIN users u ON u.id = m.sender_id WHERE m.id = ?`
      )
      .get(msgId)
  );
  io.to(`chat:${row.chat_id}`).emit('message:updated', updated);
  io.emit('chat:updated', { chat_id: row.chat_id, last_message: updated });
  res.json({ message: updated });
});

// Delete own message for everyone (soft delete: row stays so reply quotes
// and ordering remain consistent, content is wiped)
app.delete('/api/messages/:id', requireAuth, (req, res) => {
  const msgId = Number(req.params.id);
  const row = db.prepare('SELECT * FROM messages WHERE id = ?').get(msgId);
  if (!row) return res.status(404).json({ error: 'Message not found' });
  if (row.sender_id !== req.user.id) return res.status(403).json({ error: 'Forbidden' });
  db.prepare(
    "UPDATE messages SET deleted = 1, text = '', media_urls = '[]', reactions = '[]', edited_at = NULL WHERE id = ?"
  ).run(msgId);
  io.to(`chat:${row.chat_id}`).emit('message:deleted', { id: msgId, chat_id: row.chat_id });
  io.emit('chat:updated', { chat_id: row.chat_id });
  res.json({ ok: true, id: msgId });
});

app.post('/api/messages/:id/react', requireAuth, (req, res) => {
  const msgId = Number(req.params.id);
  const { emoji } = req.body || {};
  if (!emoji) return res.status(400).json({ error: 'Emoji required' });
  const row = db.prepare('SELECT * FROM messages WHERE id = ?').get(msgId);
  if (!row) return res.status(404).json({ error: 'Message not found' });

  const reactions = JSON.parse(row.reactions || '[]');
  const existing = reactions.find((r) => r.emoji === emoji);
  if (existing) existing.count += 1;
  else reactions.push({ emoji, count: 1 });

  db.prepare('UPDATE messages SET reactions = ? WHERE id = ?').run(JSON.stringify(reactions), msgId);
  io.to(`chat:${row.chat_id}`).emit('message:reaction', { id: msgId, chat_id: row.chat_id, reactions });
  res.json({ id: msgId, reactions });
});

// ---- Stories / Updates ----
app.get('/api/stories', requireAuth, (_req, res) => {
  const rows = db
    .prepare(
      `SELECT s.*, u.name as user_name, u.avatar as user_avatar
       FROM stories s
       JOIN users u ON u.id = s.user_id
       ORDER BY s.seen ASC, s.created_at DESC`
    )
    .all();
  res.json({ stories: rows });
});

app.post('/api/stories', requireAuth, (req, res) => {
  const { media_url, caption = '' } = req.body || {};
  if (!media_url) return res.status(400).json({ error: 'media_url required' });
  const info = db
    .prepare('INSERT INTO stories (user_id, media_url, caption, count, seen, created_at) VALUES (?, ?, ?, 1, 0, ?)')
    .run(req.user.id, media_url, caption, Date.now());
  const story = db
    .prepare('SELECT s.*, u.name as user_name, u.avatar as user_avatar FROM stories s JOIN users u ON u.id = s.user_id WHERE s.id = ?')
    .get(Number(info.lastInsertRowid));
  res.status(201).json({ story });
});

app.post('/api/stories/:id/seen', requireAuth, (req, res) => {
  db.prepare('UPDATE stories SET seen = 1 WHERE id = ?').run(Number(req.params.id));
  res.json({ ok: true });
});

// ---- Calls ----
app.get('/api/calls', requireAuth, (req, res) => {
  const rows = db
    .prepare(
      `SELECT c.*, u.name as peer_name, u.avatar as peer_avatar, u.status as peer_status
       FROM calls c
       JOIN users u ON u.id = c.peer_id
       WHERE c.user_id = ?
       ORDER BY c.created_at DESC`
    )
    .all(req.user.id);
  res.json({ calls: rows });
});

app.post('/api/calls', requireAuth, (req, res) => {
  const { peer_id, type = 'voice' } = req.body || {};
  if (!peer_id) return res.status(400).json({ error: 'peer_id required' });
  const info = db
    .prepare('INSERT INTO calls (user_id, peer_id, type, direction, duration, missed, created_at) VALUES (?, ?, ?, ?, ?, 0, ?)')
    .run(req.user.id, peer_id, type, 'outgoing', '00:12', Date.now());
  const call = db
    .prepare('SELECT c.*, u.name as peer_name, u.avatar as peer_avatar FROM calls c JOIN users u ON u.id = c.peer_id WHERE c.id = ?')
    .get(Number(info.lastInsertRowid));
  res.status(201).json({ call });
});

// ---- Socket.IO ----
io.use((socket, next) => {
  const token = socket.handshake.auth?.token;
  const userId = verifyToken(token);
  if (!userId) return next(new Error('Unauthorized'));
  socket.userId = userId;
  next();
});

io.on('connection', (socket) => {
  const uid = socket.userId;
  if (!onlineUsers.has(uid)) onlineUsers.set(uid, new Set());
  onlineUsers.get(uid).add(socket.id);
  io.emit('presence:update', { userId: uid, online: true });

  // Join all user's chat rooms
  const chats = db.prepare('SELECT chat_id FROM chat_members WHERE user_id = ?').all(uid);
  for (const ch of chats) socket.join(`chat:${ch.chat_id}`);

  socket.on('chat:join', (chatId) => {
    socket.join(`chat:${chatId}`);
  });

  socket.on('typing', ({ chatId, isTyping }) => {
    socket.to(`chat:${chatId}`).emit('typing', { chatId, userId: uid, isTyping });
  });

  socket.on('disconnect', () => {
    const set = onlineUsers.get(uid);
    if (set) {
      set.delete(socket.id);
      if (set.size === 0) {
        onlineUsers.delete(uid);
        io.emit('presence:update', { userId: uid, online: false });
      }
    }
  });
});

const clientDist = path.join(__dirname, '..', 'client', 'dist');
if (fs.existsSync(clientDist)) {
  app.use(express.static(clientDist));
  app.get('*', (req, res, next) => {
    if (req.path.startsWith('/api') || req.path.startsWith('/socket.io')) return next();
    res.sendFile(path.join(clientDist, 'index.html'));
  });
}

const PORT = Number(process.env.PORT || 3001);
server.listen(PORT, '0.0.0.0', () => {
  console.log(`MaxPopChat server listening on http://0.0.0.0:${PORT}`);
});
