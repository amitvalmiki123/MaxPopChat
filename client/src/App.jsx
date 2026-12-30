import React, { useEffect, useMemo, useRef, useState } from 'react';
import { io } from 'socket.io-client';
import {
  Camera,
  CheckCheck,
  ChevronLeft,
  CircleDashed,
  Image as ImageIcon,
  LogOut,
  MessageCircle,
  MoreVertical,
  Phone,
  PhoneIncoming,
  PhoneMissed,
  PhoneOutgoing,
  Pin,
  Plus,
  Search,
  Send,
  Settings,
  Smile,
  User,
  Video,
  Wifi,
  Signal,
  BatteryFull,
  X,
} from 'lucide-react';
import { api, formatClock, formatRelativeTime, getToken, setToken } from './api.js';

const FILTERS = [
  { id: 'all', label: 'All' },
  { id: 'favorites', label: 'Favorites' },
  { id: 'work', label: 'Work' },
  { id: 'groups', label: 'Groups' },
  { id: 'communities', label: 'Communities' },
];

const QUICK_EMOJIS = ['🔥', '❤️', '😂', '👍', '😍'];

function StatusBar() {
  return (
    <div className="status-bar">
      <span>9:41</span>
      <div className="dynamic-island" />
      <div className="status-icons">
        <Signal size={13} strokeWidth={2.4} />
        <Wifi size={13} strokeWidth={2.4} />
        <BatteryFull size={15} strokeWidth={2.2} />
      </div>
    </div>
  );
}

function renderMessageText(text) {
  if (!text) return null;
  const parts = text.split(/(@\w+)/g);
  return parts.map((part, idx) =>
    part.startsWith('@') ? (
      <span key={idx} className="mention">
        {part}
      </span>
    ) : (
      <React.Fragment key={idx}>{part}</React.Fragment>
    )
  );
}

export default function App() {
  const [user, setUser] = useState(null);
  const [authLoading, setAuthLoading] = useState(true);
  const [authMode, setAuthMode] = useState('login');
  const [authForm, setAuthForm] = useState({ name: '', username: '', password: '' });
  const [authError, setAuthError] = useState('');

  const [tab, setTab] = useState('chats'); // chats | calls | updates | profile
  const [chats, setChats] = useState([]);
  const [stories, setStories] = useState([]);
  const [calls, setCalls] = useState([]);
  const [users, setUsers] = useState([]);

  const [activeFilter, setActiveFilter] = useState('all');
  const [showSearch, setShowSearch] = useState(false);
  const [searchQuery, setSearchQuery] = useState('');

  const [activeChatId, setActiveChatId] = useState(null);
  const [messages, setMessages] = useState([]);
  const [composer, setComposer] = useState('');
  const [typingUser, setTypingUser] = useState(null);

  const [activeStory, setActiveStory] = useState(null);
  const [showNewChat, setShowNewChat] = useState(false);
  const [groupName, setGroupName] = useState('');
  const [showNewStory, setShowNewStory] = useState(false);
  const [storyForm, setStoryForm] = useState({ media_url: '', caption: '' });
  const [profileForm, setProfileForm] = useState({ name: '', bio: '', phone: '', status: 'online' });
  const [profileSaved, setProfileSaved] = useState(false);
  const [toast, setToast] = useState('');

  const socketRef = useRef(null);
  const messagesEndRef = useRef(null);
  const typingTimerRef = useRef(null);

  const activeChat = useMemo(
    () => chats.find((c) => c.id === activeChatId) || null,
    [chats, activeChatId]
  );

  const showToast = (msg) => {
    setToast(msg);
    setTimeout(() => setToast(''), 2200);
  };

  // Initial auth check
  useEffect(() => {
    const token = getToken();
    if (!token) {
      setAuthLoading(false);
      return;
    }
    api('/auth/me')
      .then((res) => {
        setUser(res.user);
        setProfileForm({
          name: res.user.name || '',
          bio: res.user.bio || '',
          phone: res.user.phone || '',
          status: res.user.status || 'online',
        });
      })
      .catch(() => {
        setToken(null);
      })
      .finally(() => setAuthLoading(false));
  }, []);

  // Load workspace data when authenticated
  const refreshAll = async () => {
    try {
      const [cRes, sRes, clRes, uRes] = await Promise.all([
        api('/chats'),
        api('/stories'),
        api('/calls'),
        api('/users'),
      ]);
      setChats(cRes.chats || []);
      setStories(sRes.stories || []);
      setCalls(clRes.calls || []);
      setUsers(uRes.users || []);
    } catch {
      // handled gracefully
    }
  };

  useEffect(() => {
    if (!user) return;
    refreshAll();

    const socket = io('/', {
      auth: { token: getToken() },
      transports: ['websocket', 'polling'],
    });
    socketRef.current = socket;

    socket.on('message:new', (msg) => {
      setMessages((prev) => {
        if (msg.chat_id !== activeChatId) return prev;
        if (prev.some((m) => m.id === msg.id)) return prev;
        return [...prev, msg];
      });
      refreshAll();
    });

    socket.on('message:reaction', ({ id, reactions }) => {
      setMessages((prev) => prev.map((m) => (m.id === id ? { ...m, reactions } : m)));
    });

    socket.on('chat:updated', () => {
      refreshAll();
    });

    socket.on('presence:update', ({ userId, online }) => {
      setChats((prev) =>
        prev.map((c) => {
          if (!c.is_group && c.members.some((m) => m.id === userId)) {
            return { ...c, online };
          }
          return c;
        })
      );
    });

    socket.on('typing', ({ chatId, userId, isTyping }) => {
      if (chatId === activeChatId && userId !== user.id) {
        setTypingUser(isTyping ? userId : null);
      }
    });

    return () => {
      socket.disconnect();
      socketRef.current = null;
    };
  }, [user, activeChatId]);

  useEffect(() => {
    messagesEndRef.current?.scrollIntoView({ behavior: 'smooth' });
  }, [messages, typingUser]);

  // Open a chat
  const openChat = async (chatId) => {
    setActiveChatId(chatId);
    setTypingUser(null);
    socketRef.current?.emit('chat:join', chatId);
    try {
      const res = await api(`/chats/${chatId}/messages`);
      setMessages(res.messages || []);
      await api(`/chats/${chatId}/read`, { method: 'POST' });
      setChats((prev) => prev.map((c) => (c.id === chatId ? { ...c, unread_count: 0 } : c)));
    } catch {
      showToast('Could not load messages');
    }
  };

  // Send message
  const handleSend = async (e) => {
    e?.preventDefault();
    const text = composer.trim();
    if (!text || !activeChatId) return;
    setComposer('');
    socketRef.current?.emit('typing', { chatId: activeChatId, isTyping: false });
    try {
      await api(`/chats/${activeChatId}/messages`, {
        method: 'POST',
        body: JSON.stringify({ text }),
      });
    } catch {
      showToast('Failed to send message');
    }
  };

  const handleComposerChange = (val) => {
    setComposer(val);
    if (!activeChatId || !socketRef.current) return;
    socketRef.current.emit('typing', { chatId: activeChatId, isTyping: val.length > 0 });
    clearTimeout(typingTimerRef.current);
    typingTimerRef.current = setTimeout(() => {
      socketRef.current?.emit('typing', { chatId: activeChatId, isTyping: false });
    }, 1500);
  };

  const handleReact = async (msgId, emoji) => {
    try {
      await api(`/messages/${msgId}/react`, {
        method: 'POST',
        body: JSON.stringify({ emoji }),
      });
    } catch {
      // ignore
    }
  };

  const handlePinChat = async (chatId, e) => {
    e.stopPropagation();
    try {
      await api(`/chats/${chatId}/pin`, { method: 'POST' });
      refreshAll();
    } catch {
      // ignore
    }
  };

  const handleStartChat = async (peerId) => {
    try {
      const res = await api('/chats', {
        method: 'POST',
        body: JSON.stringify({ peerId }),
      });
      setShowNewChat(false);
      await refreshAll();
      if (res.chat?.id) openChat(res.chat.id);
    } catch {
      showToast('Could not start chat');
    }
  };

  const handleCreateGroup = async () => {
    if (!groupName.trim()) return;
    try {
      const res = await api('/chats', {
        method: 'POST',
        body: JSON.stringify({ isGroup: true, name: groupName.trim(), memberIds: users.slice(0, 3).map((u) => u.id) }),
      });
      setGroupName('');
      setShowNewChat(false);
      await refreshAll();
      if (res.chat?.id) openChat(res.chat.id);
    } catch {
      showToast('Could not create group');
    }
  };

  const handlePlaceCall = async (peerId, type = 'voice') => {
    try {
      await api('/calls', {
        method: 'POST',
        body: JSON.stringify({ peer_id: peerId, type }),
      });
      showToast(`Started ${type} call`);
      refreshAll();
    } catch {
      showToast('Call failed');
    }
  };

  const handleAddStory = async (e) => {
    e.preventDefault();
    const media_url =
      storyForm.media_url.trim() ||
      'https://images.unsplash.com/photo-1507525428034-b723cf961d3e?w=600&h=900&fit=crop';
    try {
      await api('/stories', {
        method: 'POST',
        body: JSON.stringify({ media_url, caption: storyForm.caption }),
      });
      setStoryForm({ media_url: '', caption: '' });
      setShowNewStory(false);
      showToast('Update posted');
      refreshAll();
    } catch {
      showToast('Could not post update');
    }
  };

  const handleSaveProfile = async (e) => {
    e.preventDefault();
    try {
      const res = await api('/users/me', {
        method: 'PATCH',
        body: JSON.stringify(profileForm),
      });
      setUser(res.user);
      setProfileSaved(true);
      setTimeout(() => setProfileSaved(false), 1800);
    } catch {
      showToast('Failed to update profile');
    }
  };

  const handleAuthSubmit = async (e) => {
    e.preventDefault();
    setAuthError('');
    try {
      const endpoint = authMode === 'login' ? '/auth/login' : '/auth/register';
      const res = await api(endpoint, {
        method: 'POST',
        body: JSON.stringify(authForm),
      });
      setToken(res.token);
      setUser(res.user);
      setProfileForm({
        name: res.user.name || '',
        bio: res.user.bio || '',
        phone: res.user.phone || '',
        status: res.user.status || 'online',
      });
    } catch (err) {
      setAuthError(err.message);
    }
  };

  const handleDemoLogin = async () => {
    setAuthError('');
    try {
      const res = await api('/auth/demo', { method: 'POST' });
      setToken(res.token);
      setUser(res.user);
      setProfileForm({
        name: res.user.name || '',
        bio: res.user.bio || '',
        phone: res.user.phone || '',
        status: res.user.status || 'online',
      });
    } catch (err) {
      setAuthError(err.message);
    }
  };

  const handleLogout = () => {
    setToken(null);
    setUser(null);
    setActiveChatId(null);
    setMessages([]);
    socketRef.current?.disconnect();
  };

  const filteredChats = useMemo(() => {
    return chats.filter((c) => {
      const matchesFilter =
        activeFilter === 'all' ||
        (activeFilter === 'favorites' && (c.is_favorite || c.category === 'favorites')) ||
        (activeFilter === 'groups' && c.is_group) ||
        c.category === activeFilter;
      const q = searchQuery.trim().toLowerCase();
      const matchesQuery =
        !q ||
        c.title.toLowerCase().includes(q) ||
        (c.last_message?.text || '').toLowerCase().includes(q);
      return matchesFilter && matchesQuery;
    });
  }, [chats, activeFilter, searchQuery]);

  const totalUnread = chats.reduce((acc, c) => acc + (c.unread_count || 0), 0);

  // Loading state
  if (authLoading) {
    return (
      <div className="app-stage">
        <div className="phone-frame">
          <div className="screen-bg" style={{ alignItems: 'center', justifyContent: 'center' }}>
            <span style={{ color: 'var(--text-mauve)', fontSize: 14 }}>Loading MaxPopChat…</span>
          </div>
        </div>
      </div>
    );
  }

  // Auth Screen
  if (!user) {
    return (
      <div className="app-stage">
        <div className="phone-frame">
          <div className="screen-bg">
            <StatusBar />
            <div style={{ flex: 1, display: 'flex', flexDirection: 'column', justifyContent: 'center', padding: '0 26px 40px' }}>
              <div style={{ marginBottom: 28 }}>
                <div
                  style={{
                    width: 54,
                    height: 54,
                    borderRadius: 18,
                    background: 'linear-gradient(135deg, #b94b1f 0%, #4e362d 100%)',
                    display: 'flex',
                    alignItems: 'center',
                    justifyContent: 'center',
                    marginBottom: 16,
                    boxShadow: '0 12px 28px rgba(185, 75, 31, 0.35)',
                  }}
                >
                  <MessageCircle size={28} color="#fff" />
                </div>
                <h1 style={{ fontSize: 30, fontWeight: 700, letterSpacing: '-0.03em', marginBottom: 6 }}>
                  MaxPopChat
                </h1>
                <p style={{ fontSize: 13.5, color: 'var(--text-mauve)', lineHeight: 1.45 }}>
                  Clearer conversations, warmer design, real-time messaging.
                </p>
              </div>

              <div className="glass-card" style={{ padding: 18 }}>
                <div style={{ display: 'flex', gap: 8, marginBottom: 16 }}>
                  <button
                    className={`chip ${authMode === 'login' ? 'active' : ''}`}
                    style={{ flex: 1, justifyContent: 'center', textAlign: 'center' }}
                    onClick={() => setAuthMode('login')}
                  >
                    Sign In
                  </button>
                  <button
                    className={`chip ${authMode === 'register' ? 'active' : ''}`}
                    style={{ flex: 1, justifyContent: 'center', textAlign: 'center' }}
                    onClick={() => setAuthMode('register')}
                  >
                    Create Account
                  </button>
                </div>

                <form onSubmit={handleAuthSubmit}>
                  {authMode === 'register' && (
                    <input
                      className="field-input"
                      placeholder="Full name"
                      value={authForm.name}
                      onChange={(e) => setAuthForm({ ...authForm, name: e.target.value })}
                      required
                    />
                  )}
                  <input
                    className="field-input"
                    placeholder="Username (e.g. you)"
                    value={authForm.username}
                    onChange={(e) => setAuthForm({ ...authForm, username: e.target.value })}
                    required
                  />
                  <input
                    className="field-input"
                    type="password"
                    placeholder="Password"
                    value={authForm.password}
                    onChange={(e) => setAuthForm({ ...authForm, password: e.target.value })}
                    required
                  />
                  {authError && (
                    <p style={{ color: '#ff8a80', fontSize: 12, marginBottom: 10 }}>{authError}</p>
                  )}
                  <button type="submit" className="primary-btn" style={{ marginBottom: 10 }}>
                    {authMode === 'login' ? 'Sign In' : 'Create Account'}
                  </button>
                </form>

                <button className="secondary-btn" onClick={handleDemoLogin}>
                  Continue as Demo User
                </button>
              </div>
            </div>
            <div className="home-indicator" />
          </div>
        </div>
      </div>
    );
  }

  return (
    <div className="app-stage">
      <div className="phone-frame">
        {/* Conversation View */}
        {activeChat ? (
          <div className="screen-bg chat-theme">
            <StatusBar />
            <div className="chat-header">
              <button className="back-btn" onClick={() => setActiveChatId(null)} aria-label="Back">
                <ChevronLeft size={22} />
              </button>
              <img src={activeChat.avatar} alt={activeChat.title} className="avatar-img" style={{ width: 38, height: 38 }} />
              <div className="chat-header-meta">
                <div className="chat-header-title">{activeChat.title}</div>
                <div className="chat-header-sub">
                  {activeChat.is_group
                    ? activeChat.members.map((m) => m.name.split(' ')[0]).join(', ')
                    : activeChat.online
                      ? 'Online now'
                      : 'Last seen recently'}
                </div>
              </div>
              <div className="icon-actions" style={{ gap: 4 }}>
                <button
                  className="back-btn"
                  onClick={() => {
                    const peer = activeChat.members.find((m) => m.id !== user.id);
                    if (peer) handlePlaceCall(peer.id, 'video');
                  }}
                >
                  <Video size={18} />
                </button>
                <button
                  className="back-btn"
                  onClick={() => {
                    const peer = activeChat.members.find((m) => m.id !== user.id);
                    if (peer) handlePlaceCall(peer.id, 'voice');
                  }}
                >
                  <Phone size={17} />
                </button>
                <button className="back-btn" onClick={(e) => handlePinChat(activeChat.id, e)} title="Pin chat">
                  <Pin size={16} color={activeChat.pinned ? '#e87a4a' : undefined} />
                </button>
              </div>
            </div>

            <div className="messages-scroll no-scrollbar">
              {messages.map((msg, idx) => {
                const isMine = msg.sender_id === user.id;
                const prev = messages[idx - 1];
                const showTime = !prev || msg.created_at - prev.created_at > 180000;
                const showSender = !isMine && (!prev || prev.sender_id !== msg.sender_id);
                const media = msg.media_urls || [];

                return (
                  <React.Fragment key={msg.id}>
                    {showTime && (
                      <div className={`msg-time-label ${isMine ? 'right' : ''}`}>
                        {formatClock(msg.created_at)}
                      </div>
                    )}
                    <div className={`msg-row ${isMine ? 'mine' : ''}`}>
                      {!isMine &&
                        (showSender ? (
                          <img src={msg.sender_avatar} alt="" className="msg-avatar" />
                        ) : (
                          <div className="msg-avatar-spacer" />
                        ))}
                      <div style={{ maxWidth: '78%' }}>
                        {media.length > 0 && (
                          <div className="media-stack-wrap">
                            {media.slice(0, 3).map((url, i) => (
                              <div key={i} className="media-stack-card">
                                <img src={url} alt="Shared media" />
                                {i === 1 && media.length > 3 && (
                                  <span className="media-more-pill">+{media.length - 3} photos</span>
                                )}
                              </div>
                            ))}
                          </div>
                        )}
                        {msg.text && (
                          <div
                            className={`bubble ${isMine ? 'mine' : 'theirs'}`}
                            style={{ maxWidth: '100%' }}
                            onDoubleClick={() => handleReact(msg.id, '❤️')}
                          >
                            {showSender && activeChat.is_group && (
                              <div className="bubble-sender">{msg.sender_name}</div>
                            )}
                            <div>{renderMessageText(msg.text)}</div>
                          </div>
                        )}
                        {msg.reactions?.length > 0 && (
                          <div className="reactions-row" style={{ justifyContent: isMine ? 'flex-end' : 'flex-start' }}>
                            {msg.reactions.map((r) => (
                              <button
                                key={r.emoji}
                                className="reaction-pill"
                                onClick={() => handleReact(msg.id, r.emoji)}
                              >
                                <span>{r.emoji}</span>
                                <span>{r.count}</span>
                              </button>
                            ))}
                          </div>
                        )}
                      </div>
                    </div>
                  </React.Fragment>
                );
              })}
              {typingUser && (
                <div className="msg-row">
                  <div className="bubble theirs" style={{ fontSize: 12, color: 'var(--text-mauve)' }}>
                    typing…
                  </div>
                </div>
              )}
              <div ref={messagesEndRef} />
            </div>

            <form className="composer-wrap" onSubmit={handleSend}>
              <div className="composer-pill">
                <Smile
                  size={19}
                  color="var(--text-mauve)"
                  style={{ cursor: 'pointer', flexShrink: 0 }}
                  onClick={() => handleComposerChange(composer + QUICK_EMOJIS[0])}
                />
                <input
                  className="composer-input"
                  placeholder="Type here"
                  value={composer}
                  onChange={(e) => handleComposerChange(e.target.value)}
                />
                <Camera size={18} color="var(--text-mauve)" style={{ flexShrink: 0 }} />
              </div>
              <button
                type={composer.trim() ? 'submit' : 'button'}
                className={`composer-send ${composer.trim() ? 'primary' : ''}`}
                onClick={() => {
                  if (!composer.trim()) setShowNewStory(true);
                }}
                aria-label="Send"
              >
                {composer.trim() ? <Send size={18} /> : <Plus size={20} />}
              </button>
            </form>
            <div className="home-indicator" />
          </div>
        ) : (
          /* Main Tabbed Views */
          <div className="screen-bg">
            <StatusBar />

            {/* CHATS TAB */}
            {tab === 'chats' && (
              <>
                <div className="top-header">
                  <h1>Chats</h1>
                  <div className="icon-actions">
                    <button
                      className="circle-btn"
                      onClick={() => setShowSearch((s) => !s)}
                      aria-label="Search"
                    >
                      <Search size={17} />
                    </button>
                    <button
                      className="circle-btn"
                      onClick={() => setShowNewStory(true)}
                      aria-label="Post update"
                    >
                      <Camera size={17} />
                    </button>
                    <button
                      className="circle-btn"
                      onClick={() => setTab('profile')}
                      aria-label="Settings"
                    >
                      <MoreVertical size={17} />
                    </button>
                  </div>
                </div>

                {showSearch && (
                  <div className="search-bar-wrap">
                    <input
                      className="search-input"
                      placeholder="Search conversations…"
                      value={searchQuery}
                      onChange={(e) => setSearchQuery(e.target.value)}
                      autoFocus
                    />
                  </div>
                )}

                {/* Stories row */}
                <div className="stories-row no-scrollbar">
                  <button className="story-item" onClick={() => setShowNewStory(true)}>
                    <div className="story-card add-story">
                      <Plus size={20} />
                    </div>
                    <span className="story-name">You</span>
                  </button>
                  <div className="story-divider" />
                  {stories.map((st) => (
                    <button
                      key={st.id}
                      className="story-item"
                      onClick={async () => {
                        setActiveStory(st);
                        await api(`/stories/${st.id}/seen`, { method: 'POST' });
                        setStories((prev) =>
                          prev.map((x) => (x.id === st.id ? { ...x, seen: 1 } : x))
                        );
                      }}
                    >
                      <div className={`story-card ${st.seen ? 'seen' : ''}`}>
                        <img src={st.media_url} alt={st.user_name} />
                        <span className="story-count">{st.count || 1}</span>
                      </div>
                      <span className="story-name">{st.user_name.split(' ')[0]}</span>
                    </button>
                  ))}
                </div>

                {/* Filter chips */}
                <div className="filter-chips no-scrollbar">
                  {FILTERS.map((f) => (
                    <button
                      key={f.id}
                      className={`chip ${activeFilter === f.id ? 'active' : ''}`}
                      onClick={() => setActiveFilter(f.id)}
                    >
                      {f.label}
                    </button>
                  ))}
                </div>

                {/* Chat list */}
                <div className="chat-list no-scrollbar">
                  {filteredChats.map((chat) => {
                    const last = chat.last_message;
                    const isMine = last?.sender_id === user.id;
                    const previewText = last
                      ? last.media_urls?.length
                        ? 'Photo album'
                        : last.text
                      : 'Start a conversation';
                    return (
                      <button key={chat.id} className="chat-row" onClick={() => openChat(chat.id)}>
                        <div className="avatar-wrap">
                          <img src={chat.avatar} alt={chat.title} className="avatar-img" />
                          {chat.online && !chat.is_group && <span className="online-dot" />}
                        </div>
                        <div className="chat-info">
                          <div className="chat-top">
                            <span className="chat-title">{chat.title}</span>
                            <span className={`chat-time ${chat.unread_count > 0 ? 'unread' : ''}`}>
                              {formatRelativeTime(chat.updated_at)}
                            </span>
                          </div>
                          <div className="chat-bottom">
                            <span className="chat-preview">
                              {isMine && <CheckCheck size={14} color="#63b3ed" />}
                              {last?.media_urls?.length > 0 && <ImageIcon size={13} />}
                              {chat.is_group && last && !isMine && (
                                <span style={{ color: 'var(--text-mauve)' }}>
                                  {last.sender_name?.split(' ')[0]} :
                                </span>
                              )}
                              <span>{previewText}</span>
                            </span>
                            <span className="chat-badges">
                              {chat.pinned && <Pin size={13} color="var(--text-muted)" />}
                              {chat.unread_count > 0 && (
                                <span className="unread-badge">{chat.unread_count}</span>
                              )}
                            </span>
                          </div>
                        </div>
                      </button>
                    );
                  })}
                  {filteredChats.length === 0 && (
                    <p style={{ textAlign: 'center', color: 'var(--text-muted)', fontSize: 13, marginTop: 40 }}>
                      No conversations match this filter.
                    </p>
                  )}
                </div>
              </>
            )}

            {/* CALLS TAB */}
            {tab === 'calls' && (
              <>
                <div className="top-header">
                  <h1>Calls</h1>
                  <button className="circle-btn" onClick={() => setShowNewChat(true)}>
                    <Phone size={17} />
                  </button>
                </div>
                <div className="section-scroll no-scrollbar">
                  {calls.map((c) => (
                    <div key={c.id} className="chat-row" style={{ padding: '10px 4px' }}>
                      <img src={c.peer_avatar} alt={c.peer_name} className="avatar-img" />
                      <div className="chat-info">
                        <div className="chat-title" style={{ color: c.missed ? '#ff8a80' : '#fff' }}>
                          {c.peer_name}
                        </div>
                        <div className="chat-preview" style={{ marginTop: 3 }}>
                          {c.missed ? (
                            <PhoneMissed size={13} color="#ff8a80" />
                          ) : c.direction === 'incoming' ? (
                            <PhoneIncoming size={13} color="#81c784" />
                          ) : (
                            <PhoneOutgoing size={13} color="var(--text-mauve)" />
                          )}
                          <span>
                            {c.missed ? 'Missed' : c.duration} · {formatRelativeTime(c.created_at)}
                          </span>
                        </div>
                      </div>
                      <button
                        className="circle-btn"
                        onClick={() => handlePlaceCall(c.peer_id, c.type)}
                      >
                        {c.type === 'video' ? <Video size={16} /> : <Phone size={16} />}
                      </button>
                    </div>
                  ))}
                </div>
              </>
            )}

            {/* UPDATES TAB */}
            {tab === 'updates' && (
              <>
                <div className="top-header">
                  <h1>Updates</h1>
                  <button className="circle-btn" onClick={() => setShowNewStory(true)}>
                    <Plus size={18} />
                  </button>
                </div>
                <div className="section-scroll no-scrollbar">
                  <div style={{ display: 'grid', gridTemplateColumns: '1fr 1fr', gap: 12 }}>
                    {stories.map((st) => (
                      <div
                        key={st.id}
                        onClick={() => setActiveStory(st)}
                        style={{
                          position: 'relative',
                          height: 200,
                          borderRadius: 20,
                          overflow: 'hidden',
                          cursor: 'pointer',
                          border: '1px solid rgba(255,255,255,0.1)',
                        }}
                      >
                        <img
                          src={st.media_url}
                          alt={st.user_name}
                          style={{ width: '100%', height: '100%', objectFit: 'cover' }}
                        />
                        <div
                          style={{
                            position: 'absolute',
                            inset: 0,
                            background: 'linear-gradient(180deg, transparent 40%, rgba(12,7,6,0.85) 100%)',
                            display: 'flex',
                            flexDirection: 'column',
                            justifyContent: 'flex-end',
                            padding: 12,
                          }}
                        >
                          <div style={{ fontSize: 13, fontWeight: 600 }}>{st.user_name}</div>
                          <div style={{ fontSize: 11, color: 'var(--text-mauve)' }}>{st.caption}</div>
                        </div>
                      </div>
                    ))}
                  </div>
                </div>
              </>
            )}

            {/* PROFILE & SETTINGS TAB */}
            {tab === 'profile' && (
              <>
                <div className="top-header">
                  <h1>Profile</h1>
                  <button className="circle-btn" onClick={handleLogout} title="Sign out">
                    <LogOut size={16} />
                  </button>
                </div>
                <div className="section-scroll no-scrollbar">
                  <div className="glass-card" style={{ display: 'flex', alignItems: 'center', gap: 14 }}>
                    <img
                      src={user.avatar}
                      alt={user.name}
                      style={{ width: 62, height: 62, borderRadius: 999, objectFit: 'cover' }}
                    />
                    <div>
                      <div style={{ fontSize: 18, fontWeight: 600 }}>{user.name}</div>
                      <div style={{ fontSize: 12.5, color: 'var(--text-mauve)' }}>@{user.username}</div>
                      <div style={{ fontSize: 12, color: '#e87a4a', marginTop: 2 }}>
                        ● {profileForm.status}
                      </div>
                    </div>
                  </div>

                  <form className="glass-card" onSubmit={handleSaveProfile}>
                    <div style={{ display: 'flex', alignItems: 'center', gap: 8, marginBottom: 12 }}>
                      <Settings size={16} color="var(--text-mauve)" />
                      <span style={{ fontSize: 14, fontWeight: 600 }}>Account Settings</span>
                    </div>
                    <input
                      className="field-input"
                      placeholder="Display name"
                      value={profileForm.name}
                      onChange={(e) => setProfileForm({ ...profileForm, name: e.target.value })}
                    />
                    <input
                      className="field-input"
                      placeholder="Bio"
                      value={profileForm.bio}
                      onChange={(e) => setProfileForm({ ...profileForm, bio: e.target.value })}
                    />
                    <input
                      className="field-input"
                      placeholder="Phone"
                      value={profileForm.phone}
                      onChange={(e) => setProfileForm({ ...profileForm, phone: e.target.value })}
                    />
                    <select
                      className="field-input"
                      value={profileForm.status}
                      onChange={(e) => setProfileForm({ ...profileForm, status: e.target.value })}
                    >
                      <option value="online">Online</option>
                      <option value="away">Away</option>
                      <option value="offline">Offline</option>
                    </select>
                    <button type="submit" className="primary-btn">
                      {profileSaved ? 'Saved ✓' : 'Save Changes'}
                    </button>
                  </form>

                  <button className="secondary-btn" onClick={handleLogout}>
                    Sign Out
                  </button>
                </div>
              </>
            )}

            {/* Floating Bottom Navigation */}
            <div className="bottom-nav-wrap">
              <div className="bottom-nav-pill">
                <button
                  className={`nav-btn ${tab === 'chats' ? 'active' : ''}`}
                  onClick={() => setTab('chats')}
                >
                  <MessageCircle size={20} fill={tab === 'chats' ? '#fff' : 'none'} />
                  {totalUnread > 0 && <span className="nav-dot" />}
                  <span>Chats</span>
                </button>
                <button
                  className={`nav-btn ${tab === 'calls' ? 'active' : ''}`}
                  onClick={() => setTab('calls')}
                >
                  <Phone size={19} />
                  <span>Call</span>
                </button>
                <button
                  className={`nav-btn ${tab === 'updates' ? 'active' : ''}`}
                  onClick={() => setTab('updates')}
                >
                  <CircleDashed size={20} />
                  <span>Updates</span>
                </button>
                <button
                  className={`nav-btn ${tab === 'profile' ? 'active' : ''}`}
                  onClick={() => setTab('profile')}
                >
                  <User size={20} />
                  <span>Profile</span>
                </button>
              </div>
              <button className="fab-btn" onClick={() => setShowNewChat(true)} aria-label="New chat">
                <Plus size={24} />
              </button>
            </div>
            <div className="home-indicator" />
          </div>
        )}

        {/* New Chat / Group Modal */}
        {showNewChat && (
          <div className="modal-overlay" onClick={() => setShowNewChat(false)}>
            <div className="modal-sheet no-scrollbar" onClick={(e) => e.stopPropagation()}>
              <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', marginBottom: 14 }}>
                <h3 style={{ fontSize: 17, fontWeight: 600 }}>New Chat</h3>
                <button className="circle-btn" style={{ width: 30, height: 30 }} onClick={() => setShowNewChat(false)}>
                  <X size={15} />
                </button>
              </div>
              <div style={{ display: 'flex', gap: 8, marginBottom: 14 }}>
                <input
                  className="field-input"
                  style={{ marginBottom: 0, flex: 1 }}
                  placeholder="Create group name…"
                  value={groupName}
                  onChange={(e) => setGroupName(e.target.value)}
                />
                <button
                  className="primary-btn"
                  style={{ width: 'auto', padding: '0 16px' }}
                  onClick={handleCreateGroup}
                >
                  Create
                </button>
              </div>
              <div style={{ fontSize: 12, color: 'var(--text-muted)', marginBottom: 8 }}>Contacts</div>
              {users.map((u) => (
                <button key={u.id} className="chat-row" onClick={() => handleStartChat(u.id)}>
                  <img src={u.avatar} alt={u.name} className="avatar-img" style={{ width: 40, height: 40 }} />
                  <div className="chat-info">
                    <div className="chat-title">{u.name}</div>
                    <div className="chat-preview">@{u.username}</div>
                  </div>
                </button>
              ))}
            </div>
          </div>
        )}

        {/* Post Update Modal */}
        {showNewStory && (
          <div className="modal-overlay" onClick={() => setShowNewStory(false)}>
            <div className="modal-sheet" onClick={(e) => e.stopPropagation()}>
              <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', marginBottom: 14 }}>
                <h3 style={{ fontSize: 17, fontWeight: 600 }}>Post Update</h3>
                <button className="circle-btn" style={{ width: 30, height: 30 }} onClick={() => setShowNewStory(false)}>
                  <X size={15} />
                </button>
              </div>
              <form onSubmit={handleAddStory}>
                <input
                  className="field-input"
                  placeholder="Image URL (optional — uses preset sunset)"
                  value={storyForm.media_url}
                  onChange={(e) => setStoryForm({ ...storyForm, media_url: e.target.value })}
                />
                <input
                  className="field-input"
                  placeholder="Write a caption…"
                  value={storyForm.caption}
                  onChange={(e) => setStoryForm({ ...storyForm, caption: e.target.value })}
                />
                <button type="submit" className="primary-btn">
                  Share Update
                </button>
              </form>
            </div>
          </div>
        )}

        {/* Story Viewer */}
        {activeStory && (
          <div className="story-viewer" onClick={() => setActiveStory(null)}>
            <img src={activeStory.media_url} alt="" className="bg" />
            <div
              style={{
                position: 'relative',
                zIndex: 2,
                padding: '54px 18px 20px',
                background: 'linear-gradient(180deg, rgba(0,0,0,0.65) 0%, transparent 100%)',
                display: 'flex',
                alignItems: 'center',
                justifyContent: 'space-between',
              }}
            >
              <div style={{ display: 'flex', alignItems: 'center', gap: 10 }}>
                <img src={activeStory.user_avatar} alt="" className="avatar-img" style={{ width: 36, height: 36 }} />
                <div>
                  <div style={{ fontSize: 14, fontWeight: 600 }}>{activeStory.user_name}</div>
                  <div style={{ fontSize: 11, color: 'var(--text-cream)' }}>
                    {formatRelativeTime(activeStory.created_at)}
                  </div>
                </div>
              </div>
              <button className="circle-btn" onClick={() => setActiveStory(null)}>
                <X size={16} />
              </button>
            </div>
            <div
              style={{
                marginTop: 'auto',
                position: 'relative',
                zIndex: 2,
                padding: '30px 20px 44px',
                background: 'linear-gradient(0deg, rgba(0,0,0,0.75) 0%, transparent 100%)',
                fontSize: 15,
              }}
            >
              {activeStory.caption}
            </div>
          </div>
        )}

        {/* Toast */}
        {toast && (
          <div
            style={{
              position: 'absolute',
              top: 56,
              left: '50%',
              transform: 'translateX(-50%)',
              background: 'rgba(12,7,6,0.9)',
              border: '1px solid var(--glass-border)',
              color: '#fff',
              padding: '7px 14px',
              borderRadius: 999,
              fontSize: 12,
              zIndex: 80,
              whiteSpace: 'nowrap',
            }}
          >
            {toast}
          </div>
        )}
      </div>
    </div>
  );
}
